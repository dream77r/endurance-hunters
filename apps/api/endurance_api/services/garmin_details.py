"""Enrich an existing private Garmin activity without keeping the original file."""

import logging
from datetime import datetime
from threading import Event
from typing import Any

import endurance_core
import httpx
from fastapi import FastAPI, HTTPException
from sqlalchemy import text
from sqlalchemy.orm import Session

from endurance_api.core.security import DEMO_IDS
from endurance_api.integrations import garmin_personal
from endurance_api.models.activity import Activity
from endurance_api.routers.integrations import (
    GARMIN_RATE_LIMIT_FALLBACK_SECONDS,
    _garmin_pause_remaining,
    _stored_key,
    record_garmin_pause,
)
from endurance_api.services import ingestion

_RETRY_MINUTES = (5, 30, 120, 720)


def decode_points(data: bytes, start: datetime) -> list[dict[str, Any]]:
    """Check the recording date and retain one non-location sample per timestamp."""
    recording = endurance_core.decode_activity_bytes(data, "fit")
    epoch = recording["session"]["start_unix_sec"]
    if epoch is None or abs(epoch - start.timestamp()) > 60:
        raise ValueError("Unexpected recording start")
    points: dict[int, dict[str, Any]] = {}
    for point in recording["points"]:
        offset = point["timestamp_offset_sec"]
        if offset is not None:
            points[offset] = {**point, "lat": None, "lon": None,
                              "timestamp_offset_sec": offset + epoch - start.timestamp()}
    if not points:
        raise ValueError("No timed samples")
    return list(points.values())


def run_detail_due(app: FastAPI, stop: Event | None = None) -> None:
    """Claim at most one recording per scheduler tick. A crashed lease expires."""
    config = app.state.settings
    if not config.garmin_vault_key or (stop and stop.is_set()):
        return
    with Session(app.state.engine) as db, db.begin():
        row = db.execute(text("""
            SELECT j.link_id, j.owner_id, j.attempts, j.key_version, l.external_id,
                   l.activity_id, a.start_at
            FROM garmin_detail_jobs j
            JOIN garmin_keys k ON k.owner_id=j.owner_id AND k.key_version=j.key_version
            JOIN activity_source_links l ON l.id=j.link_id AND l.owner_id=j.owner_id
            JOIN activities a ON a.id=l.activity_id AND a.owner_id=j.owner_id
            WHERE j.due_at <= now() AND k.auto_sync AND l.source='garmin_personal'
              AND (k.rate_limited_until IS NULL OR k.rate_limited_until <= now())
              AND (:allow_all OR j.owner_id=CAST(:owner AS uuid))
            ORDER BY j.due_at, a.start_at DESC LIMIT 1 FOR UPDATE OF j SKIP LOCKED
        """), dict(allow_all=config.garmin_personal_allow_all,
                   owner=config.garmin_personal_owner)).one_or_none()
        if row is None:
            return
        actor = row.owner_id
        lease = db.scalar(text("""
            UPDATE garmin_detail_jobs SET due_at=clock_timestamp()+interval '5 minutes'
            WHERE link_id=:link RETURNING due_at
        """), dict(link=row.link_id))
    params = dict(owner=actor, version=row.key_version, link=row.link_id, lease=lease)
    current = """
        SELECT 1 FROM garmin_keys k JOIN garmin_detail_jobs j ON j.owner_id=k.owner_id
        WHERE k.owner_id=:owner AND k.key_version=:version AND k.auto_sync
          AND j.key_version=k.key_version AND j.link_id=:link AND j.due_at=:lease
    """

    def pause() -> int | None:
        with Session(app.state.engine) as db:
            if not db.scalar(text(current), params):
                raise garmin_personal.GarminStopped()
            return _garmin_pause_remaining(db, actor)

    def limited(seconds: int | None) -> None:
        with Session(app.state.engine) as db, db.begin():
            if db.scalar(text(current + " FOR UPDATE OF k"), params):
                record_garmin_pause(db, actor, seconds or GARMIN_RATE_LIMIT_FALLBACK_SECONDS)

    if actor in DEMO_IDS or not config.garmin_personal_enabled_for(actor):
        return
    try:
        with Session(app.state.engine) as db:
            key = _stored_key(config, db, actor)
        with httpx.Client(base_url=garmin_personal.ORIGIN, timeout=20,
                          transport=app.state.garmin_transport) as client:
            data = garmin_personal.download_fit(
                client, key, row.external_id, token_cache=app.state.garmin_tokens,
                pause_check=pause, stop_check=stop.is_set if stop else None,
                on_rate_limit=limited,
            )
        points = decode_points(data, row.start_at)
    except (garmin_personal.GarminStopped, garmin_personal.GarminPaused):
        return
    except (httpx.HTTPError, ValueError, HTTPException) as exc:
        if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code == 429:
            return
        delays = _RETRY_MINUTES
        delay = delays[row.attempts] if row.attempts < len(delays) else None
        with Session(app.state.engine) as db, db.begin():
            db.execute(text("""
                UPDATE garmin_detail_jobs SET attempts=attempts+1,
                    due_at=now()+make_interval(mins => CAST(:delay AS integer))
                WHERE link_id=:link AND due_at=:lease AND key_version=:version
            """), {**params, "delay": delay})
        logging.getLogger(__name__).warning("Garmin detail fetch failed (%s)", type(exc).__name__)
        return

    with Session(app.state.engine) as db, db.begin():
        ingestion.lock_owner(db, actor)
        if not db.scalar(text(current + " FOR UPDATE OF k, j"), params):
            return
        activity = db.get(Activity, row.activity_id)
        if activity is None or activity.owner_id != actor or activity.start_at != row.start_at:
            return
        if not db.scalar(text("SELECT 1 FROM activity_samples WHERE activity_id=:id LIMIT 1"),
                         dict(id=activity.id)):
            ingestion.add_samples(db, activity, row.start_at, points)
        db.execute(text("DELETE FROM garmin_detail_jobs WHERE link_id=:link"), params)
