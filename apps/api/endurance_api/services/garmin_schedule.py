"""Refresh opted-in Garmin data. PostgreSQL claims schedules and persists sync cursors."""

import logging
from datetime import date, datetime, timedelta
from threading import Event
from zoneinfo import ZoneInfo

from fastapi import FastAPI, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from endurance_api.core.config import Settings
from endurance_api.core.security import DEMO_IDS
from endurance_api.integrations import garmin_calendar
from endurance_api.routers.integrations import (
    GARMIN_ACTIVITY_SYNC_MINUTES,
    GARMIN_FULL_SYNC_HOURS,
    GARMIN_RATE_LIMIT_FALLBACK_SECONDS,
    PersonalRange,
    record_garmin_pause,
    run_garmin_sync,
)

BATCH_LIMIT = 20
MAX_CHUNK_DAYS = 20
MAX_DETAILED_CATCHUP_DAYS = 7


def _retry_seconds(exc: HTTPException) -> int | None:
    raw = (exc.headers or {}).get("Retry-After")
    if raw is None:
        return None
    try:
        seconds = int(raw)
    except (TypeError, ValueError):
        return None
    return seconds if seconds >= 0 else None


def _handle_sync_error(
    db: Session, actor: object, exc: HTTPException, expected_key_version: int
) -> None:
    logging.getLogger(__name__).warning(
        "Scheduled Garmin sync returned HTTP %d", exc.status_code
    )
    current = db.scalar(
        text("SELECT key_version FROM garmin_keys WHERE owner_id=:id"), {"id": actor}
    )
    if current != expected_key_version:
        return
    if exc.status_code in (403, 409):
        db.execute(
            text("UPDATE garmin_keys SET auto_sync=false WHERE owner_id=:id"),
            {"id": actor},
        )
    elif exc.status_code == 429:
        retry = _retry_seconds(exc)
        delay = GARMIN_RATE_LIMIT_FALLBACK_SECONDS if retry is None else retry
        record_garmin_pause(db, actor, delay)  # type: ignore[arg-type]


def _apply_rate_limit_result(
    db: Session, actor: object, retry_after: int | None, expected_key_version: int
) -> None:
    current = db.scalar(
        text("SELECT key_version FROM garmin_keys WHERE owner_id=:id"), {"id": actor}
    )
    if current != expected_key_version:
        return
    delay = (
        GARMIN_RATE_LIMIT_FALLBACK_SECONDS
        if retry_after is None
        else retry_after
    )
    record_garmin_pause(db, actor, delay)  # type: ignore[arg-type]


def _owner_filter(config: Settings, params: dict[str, object]) -> str:
    if config.garmin_personal_allow_all:
        return ""
    params["owner"] = config.garmin_personal_owner
    return "AND owner_id=:owner"


def _sync_range(today: date, yesterday: date, cursor: date | None) -> tuple[date, date]:
    start = min(yesterday, cursor) if cursor is not None else yesterday
    end = min(today, start + timedelta(days=MAX_CHUNK_DAYS - 1))
    return start, end


def _detailed_days(yesterday: date, detailed_day: object) -> list[date]:
    if not isinstance(detailed_day, date):
        return [yesterday]
    if detailed_day >= yesterday:
        return []
    start = detailed_day + timedelta(days=1)
    days = []
    while start <= yesterday and len(days) < MAX_DETAILED_CATCHUP_DAYS:
        days.append(start)
        start += timedelta(days=1)
    return days


def _config_ready(config: Settings) -> bool:
    return bool(config.garmin_vault_key) and (
        config.garmin_personal_owner is not None or config.garmin_personal_allow_all
    )


def refresh_calendar_due(
    app: FastAPI, config: Settings, stop: Event | None = None
) -> None:
    scope = None if config.garmin_personal_allow_all else config.garmin_personal_owner
    if config.garmin_personal_allow_all or (scope is not None and scope not in DEMO_IDS):
        with Session(app.state.engine) as db, db.begin():
            garmin_calendar.refresh_due(
                db,
                config.garmin_vault_key,
                getattr(app.state, "garmin_calendar_transport", None),
                scope,
                should_stop=(lambda: stop.is_set()) if stop is not None else None,
            )


def run_due(app: FastAPI) -> None:
    """Run all due work once; used by tests and one-shot schedulers."""
    config = app.state.settings
    if not _config_ready(config):
        return
    refresh_calendar_due(app, config)
    run_activity_due(app)
    run_full_due(app)


def run_activity_due(app: FastAPI, stop: Event | None = None) -> None:
    config = app.state.settings
    if not _config_ready(config):
        return
    for _ in range(BATCH_LIMIT):
        if stop is not None and stop.is_set():
            return
        if not _run_activity_once(app, config, stop):
            return


def run_full_due(app: FastAPI, stop: Event | None = None) -> None:
    config = app.state.settings
    if not _config_ready(config):
        return
    for _ in range(BATCH_LIMIT):
        if stop is not None and stop.is_set():
            return
        if not _run_full_once(app, config, stop):
            return


def run_calendar_and_full_due(app: FastAPI, stop: Event | None = None) -> None:
    config = app.state.settings
    if not _config_ready(config) or (stop is not None and stop.is_set()):
        return
    refresh_calendar_due(app, config, stop)
    run_full_due(app, stop)


def _run_activity_once(app: FastAPI, config: Settings, stop: Event | None) -> bool:
    if stop is not None and stop.is_set():
        return False
    params: dict[str, object] = {}
    owner_filter = _owner_filter(config, params)
    with Session(app.state.engine) as db, db.begin():
        row = db.execute(text(f"""
            SELECT owner_id, timezone, activity_synced_through, key_version
            FROM garmin_keys
            WHERE auto_sync
              AND (next_activity_sync IS NULL OR next_activity_sync <= now())
              AND (rate_limited_until IS NULL OR rate_limited_until <= now())
              {owner_filter}
            ORDER BY coalesce(next_activity_sync, now()) ASC
            LIMIT 1
            FOR UPDATE SKIP LOCKED
        """), params).mappings().first()
        if row is None:
            return False
        actor = row["owner_id"]
        zone = ZoneInfo(row["timezone"])
        today = datetime.now(zone).date()
        yesterday = today - timedelta(days=1)
        before_yesterday = yesterday - timedelta(days=1)
        db.execute(text("""
            UPDATE garmin_keys
            SET next_activity_sync=clock_timestamp() + make_interval(mins => :minutes),
                activity_synced_through=COALESCE(activity_synced_through, :yesterday),
                full_synced_through=COALESCE(full_synced_through, :yesterday),
                detailed_day=COALESCE(detailed_day, :before_yesterday)
            WHERE owner_id=:id
        """), {
            "id": actor,
            "minutes": GARMIN_ACTIVITY_SYNC_MINUTES,
            "yesterday": yesterday,
            "before_yesterday": before_yesterday,
        })
    if stop is not None and stop.is_set():
        return True
    cursor = row["activity_synced_through"] or yesterday
    oldest = min(yesterday, cursor)
    stop_check = (lambda: stop.is_set()) if stop is not None else None
    try:
        with Session(app.state.engine) as db, db.begin():
            with db.begin_nested():
                run_garmin_sync(
                    config,
                    actor,
                    db,
                    PersonalRange(oldest=oldest, newest=today),
                    app.state.garmin_transport,
                    token_cache=getattr(app.state, "garmin_tokens", None),
                    activities_only=True,
                    expected_key_version=row["key_version"],
                    stop_check=stop_check,
                )
            db.execute(text("""
                UPDATE garmin_keys
                SET activity_synced_through=GREATEST(
                    COALESCE(activity_synced_through, :newest), :newest
                )
                WHERE owner_id=:id AND key_version=:version
            """), {"id": actor, "newest": today, "version": row["key_version"]})
    except HTTPException as exc:
        with Session(app.state.engine) as db, db.begin():
            _handle_sync_error(db, actor, exc, row["key_version"])
    return True


def _run_full_once(app: FastAPI, config: Settings, stop: Event | None) -> bool:
    if stop is not None and stop.is_set():
        return False
    params: dict[str, object] = {}
    owner_filter = _owner_filter(config, params)
    with Session(app.state.engine) as db, db.begin():
        row = db.execute(text(f"""
            SELECT owner_id, timezone, detailed_day,
                   activity_synced_through, full_synced_through, key_version
            FROM garmin_keys
            WHERE auto_sync
              AND (next_sync IS NULL OR next_sync <= now())
              AND (rate_limited_until IS NULL OR rate_limited_until <= now())
              {owner_filter}
            ORDER BY coalesce(next_sync, now()) ASC
            LIMIT 1
            FOR UPDATE SKIP LOCKED
        """), params).mappings().first()
        if row is None:
            return False
        actor = row["owner_id"]
        zone = ZoneInfo(row["timezone"])
        today = datetime.now(zone).date()
        yesterday = today - timedelta(days=1)
        before_yesterday = yesterday - timedelta(days=1)
        db.execute(text("""
            UPDATE garmin_keys
            SET next_sync=clock_timestamp() + make_interval(hours => :hours),
                activity_synced_through=COALESCE(activity_synced_through, :yesterday),
                full_synced_through=COALESCE(full_synced_through, :yesterday),
                detailed_day=COALESCE(detailed_day, :before_yesterday)
            WHERE owner_id=:id
        """), {
            "id": actor,
            "hours": GARMIN_FULL_SYNC_HOURS,
            "yesterday": yesterday,
            "before_yesterday": before_yesterday,
        })
    if stop is not None and stop.is_set():
        return True
    stop_check = (lambda: stop.is_set()) if stop is not None else None
    full_cursor = row["full_synced_through"] or yesterday
    activity_cursor = row["activity_synced_through"] or yesterday
    detailed_cursor = row["detailed_day"] or before_yesterday
    full_start, _ = _sync_range(today, yesterday, full_cursor)
    activity_start, _ = _sync_range(today, yesterday, activity_cursor)
    oldest = min(full_start, activity_start)
    newest = min(today, oldest + timedelta(days=MAX_CHUNK_DAYS - 1))
    version = row["key_version"]
    try:
        with Session(app.state.engine) as db, db.begin():
            with db.begin_nested():
                run_garmin_sync(
                    config,
                    actor,
                    db,
                    PersonalRange(oldest=oldest, newest=newest),
                    app.state.garmin_transport,
                    token_cache=getattr(app.state, "garmin_tokens", None),
                    expected_key_version=version,
                    stop_check=stop_check,
                )
            db.execute(text("""
                UPDATE garmin_keys
                SET activity_synced_through=GREATEST(
                        COALESCE(activity_synced_through, :newest), :newest
                    ),
                    full_synced_through=GREATEST(
                        COALESCE(full_synced_through, :newest), :newest
                    ),
                    next_activity_sync=GREATEST(
                        COALESCE(next_activity_sync, clock_timestamp()),
                        clock_timestamp() + make_interval(mins => :minutes)
                    )
                WHERE owner_id=:id AND key_version=:version
            """), {
                "id": actor,
                "newest": newest,
                "minutes": GARMIN_ACTIVITY_SYNC_MINUTES,
                "version": version,
            })
    except HTTPException as exc:
        with Session(app.state.engine) as db, db.begin():
            _handle_sync_error(db, actor, exc, version)
        return True
    if stop is not None and stop.is_set():
        return True
    for day in _detailed_days(yesterday, detailed_cursor):
        if stop is not None and stop.is_set():
            break
        try:
            with Session(app.state.engine) as db, db.begin():
                with db.begin_nested():
                    result = run_garmin_sync(
                        config,
                        actor,
                        db,
                        PersonalRange(oldest=day, newest=day, extended=True),
                        app.state.garmin_transport,
                        token_cache=getattr(app.state, "garmin_tokens", None),
                        include_activities=False,
                        expected_key_version=version,
                        stop_check=stop_check,
                    )
                if result.rate_limited:
                    _apply_rate_limit_result(db, actor, result.retry_after, version)
                    break
                db.execute(text("""
                    UPDATE garmin_keys SET detailed_day=:day
                    WHERE owner_id=:id AND key_version=:version
                """), {"day": day, "id": actor, "version": version})
        except HTTPException as exc:
            with Session(app.state.engine) as db, db.begin():
                _handle_sync_error(db, actor, exc, version)
            break
    return True
