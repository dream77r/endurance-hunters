"""Athlete-scoped provider bridges."""

from __future__ import annotations

import hmac
import json
import logging
import math
import re
import ssl
import threading
import time
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from typing import Annotated
from urllib.parse import urlsplit
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, ConfigDict, Field, SecretStr
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from endurance_api.core.config import Settings
from endurance_api.core.db import DB
from endurance_api.core.security import DEMO_IDS, Actor
from endurance_api.integrations import (
    garmin_calendar,
    garmin_connect,
    garmin_files,
    garmin_personal,
    open_wearables_adapter,
    open_wearables_sync,
)
from endurance_api.integrations.garmin_reports import HealthReports, retry_after_seconds
from endurance_api.models.activity import Activity
from endurance_api.models.intervals import IntervalsConfig
from endurance_api.models.user import User
from endurance_api.models.wellness import DailyWellnessLog
from endurance_api.routers.activities import ActivityOut, serialize_activity
from endurance_api.services import (
    ai_coach_llm,
    garmin_connect_login,
    garmin_delivery,
    garmin_plan,
    intervals_bridge,
    intervals_connection,
    planning,
)

router = APIRouter(prefix="/integrations")
logger = logging.getLogger(__name__)

GARMIN_ACTIVITY_SYNC_MINUTES = 15
GARMIN_FULL_SYNC_HOURS = 6
GARMIN_RATE_LIMIT_FALLBACK_SECONDS = 60 * 60
_PAUSE_LOCK = threading.Lock()
_LOCAL_PAUSES: dict[UUID, float] = {}


def note_garmin_pause(actor: UUID, seconds: int) -> None:
    if seconds <= 0:
        return
    expiry = time.monotonic() + seconds
    with _PAUSE_LOCK:
        _LOCAL_PAUSES[actor] = max(_LOCAL_PAUSES.get(actor, 0.0), expiry)

def _local_pause_remaining(actor: UUID) -> int:
    with _PAUSE_LOCK:
        expiry = _LOCAL_PAUSES.get(actor, 0.0)
    return max(0, math.ceil(expiry - time.monotonic()))


def record_garmin_pause(db: Session, actor: UUID, seconds: int) -> None:
    """Persist a Garmin rate-limit pause without moving either schedule earlier."""
    if seconds <= 0:
        return
    note_garmin_pause(actor, seconds)
    db.execute(text("""
        UPDATE garmin_keys
        SET rate_limited_until=GREATEST(
                coalesce(rate_limited_until, clock_timestamp()),
                clock_timestamp() + make_interval(secs => :secs)),
            next_sync=GREATEST(
                coalesce(next_sync, clock_timestamp()),
                clock_timestamp() + make_interval(secs => :secs)),
            next_activity_sync=GREATEST(
                coalesce(next_activity_sync, clock_timestamp()),
                clock_timestamp() + make_interval(secs => :secs)),
            activity_synced_through=COALESCE(
                activity_synced_through,
                (clock_timestamp() AT TIME ZONE timezone)::date - 1
            ),
            full_synced_through=COALESCE(
                full_synced_through,
                (clock_timestamp() AT TIME ZONE timezone)::date - 1
            ),
            detailed_day=COALESCE(
                detailed_day,
                (clock_timestamp() AT TIME ZONE timezone)::date - 2
            )
        WHERE owner_id=:id
    """), {"id": actor, "secs": seconds})


def _garmin_pause_remaining(db: Session, actor: UUID) -> int | None:
    remaining = db.scalar(text("""
        SELECT CASE WHEN rate_limited_until > clock_timestamp()
                    THEN CEIL(EXTRACT(EPOCH FROM rate_limited_until - clock_timestamp()))::bigint
                    ELSE NULL END
        FROM garmin_keys WHERE owner_id=:id
    """), {"id": actor})
    remote = int(remaining) if remaining is not None and remaining > 0 else 0
    local = _local_pause_remaining(actor)
    paused = max(remote, local)
    return paused if paused > 0 else None


class IntervalsImport(BaseModel):
    athlete_id: Annotated[str, Field(pattern=r"^[A-Za-z0-9_]{1,64}$")] | None = None
    api_key: SecretStr | None = Field(default=None, max_length=512)
    oldest: date
    newest: date
    include_wellness: bool = False
    include_activities: bool = True
    plan_id: UUID | None = None


class OpenWearablesImportOut(BaseModel):
    created: int
    updated: int
    unchanged: int
    skipped: int


class ImportCounts(BaseModel):
    imported: int
    existing: int
    skipped: int


class WearablesSyncOut(OpenWearablesImportOut):
    workouts: ImportCounts


class IntervalsImportOut(ImportCounts):
    events: ImportCounts | None = None
    activities: list[ActivityOut]
    wellness: OpenWearablesImportOut | None = None


@router.post("/open-wearables/import")
def import_open_wearables(
    actor: Actor, db: DB, body: open_wearables_adapter.ImportPayload
) -> OpenWearablesImportOut:
    try:
        result = open_wearables_adapter.ingest(db, actor, body)
    except ValueError as exc:
        raise HTTPException(422, "Invalid integration input") from exc
    return OpenWearablesImportOut(
        created=result.created,
        updated=result.updated,
        unchanged=result.unchanged,
        skipped=result.skipped,
    )


class WearablesRange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    oldest: date
    newest: date


def _linked_user(request: Request, actor: UUID, db: Session) -> UUID | None:
    settings = request.app.state.settings
    if not settings.wearables_url or not settings.wearables_key:
        return None
    if actor in settings.wearables_users:
        return settings.wearables_users[actor]
    remote = db.scalar(
        text("SELECT remote_id FROM wearables_links WHERE owner_id=:owner AND upstream=:url"),
        {"owner": actor, "url": settings.wearables_url},
    )
    if remote in settings.wearables_users.values():
        return None
    return remote


def _wearables_client(request: Request) -> httpx.Client:
    settings = request.app.state.settings
    return httpx.Client(
        base_url=settings.wearables_url,
        timeout=30,
        follow_redirects=False,
        verify=ssl.create_default_context(cafile=settings.wearables_ca_file or None),
        headers={"X-Open-Wearables-API-Key": settings.wearables_key},
        transport=request.app.state.wearables_transport,
    )


class CloudProvider(BaseModel):
    provider: str = Field(pattern=r"^[a-z0-9_]+$")
    name: str
    ready: bool
    connected: bool


def _provider_catalog(client: httpx.Client, remote: UUID | None) -> list[CloudProvider]:
    providers = client.get("api/v1/oauth/providers", params={"cloud_only": "true"})
    providers.raise_for_status()
    links = []
    if remote is not None:
        connections = client.get(f"api/v1/users/{remote}/connections")
        connections.raise_for_status()
        links = connections.json()
    rows = providers.json()
    if not isinstance(rows, list) or not isinstance(links, list):
        raise ValueError("Invalid provider catalog")
    active = {link["provider"] for link in links if link.get("status") == "active"}
    return [
        CloudProvider(
            provider=row["provider"],
            name=row["name"],
            ready=row["is_enabled"] is True and row["credentials_configured"] is True,
            connected=row["provider"] in active,
        )
        for row in rows
        if row.get("has_cloud_api") is True
    ]


class GarminStatus(CloudProvider):
    personal: bool
    catalog_error: bool = False
    cloud_connected: bool = False
    can_save_key: bool = False
    saved_key: bool = False
    auto_sync: bool = False
    extended: bool = True


class PersonalSyncOut(WearablesSyncOut):
    hrv_unavailable: bool
    hrv_nights: int
    report_count: int
    unavailable: list[str]
    rate_limited: bool
    retry_after: int | None = None


class PersonalRange(WearablesRange):
    api_key: SecretStr | None = Field(default=None, min_length=1, max_length=2048)
    remember_key: bool = False
    extended: bool = False


def _require_garmin_owner(settings: Settings, actor: UUID) -> None:
    if not settings.garmin_personal_enabled_for(actor):
        raise HTTPException(403, "Personal sync is available only to the single-host owner")


def _vault(settings: Settings) -> Fernet:
    try:
        return Fernet(settings.garmin_vault_key)
    except ValueError:
        raise HTTPException(409, "Garmin credential storage is unavailable") from None


def _stored_key(settings: Settings, db: Session, actor: UUID) -> str:
    encrypted = db.scalar(text("SELECT ciphertext FROM garmin_keys WHERE owner_id=:id"),
                          {"id": actor})
    if encrypted is not None:
        try:
            plaintext = _vault(settings).decrypt(bytes(encrypted))
            if plaintext.startswith(actor.bytes):
                return plaintext[16:].decode("ascii")
        except (InvalidToken, UnicodeError):
            pass
    raise HTTPException(409, "Enter the personal key again")


class CalendarSubscription(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: SecretStr = Field(min_length=1, max_length=2048)
    timezone: str = Field(default="UTC", min_length=1, max_length=128)


def _calendar_owner(request: Request, actor: UUID) -> Settings:
    config = request.app.state.settings
    _require_garmin_owner(config, actor)
    if actor in DEMO_IDS:
        raise HTTPException(403, "Personal calendar unavailable in demo")
    return config


class GarminWeightSyncIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    days: int = Field(default=90, ge=1, le=365)
    newest: date | None = None


class GarminWeightSyncOut(OpenWearablesImportOut):
    days: int
    readings: int


def _fetch_personal_weights(
    request: Request,
    settings: Settings,
    actor: UUID,
    db: Session,
    oldest: date,
    newest: date,
) -> list[dict[str, object]]:
    key = _stored_key(settings, db, actor)
    remaining = _garmin_pause_remaining(db, actor)
    if remaining is not None:
        raise HTTPException(
            429,
            "Garmin could not complete the request",
            headers={"Retry-After": str(remaining)},
        )

    def pause_guard() -> int | None:
        return _garmin_pause_remaining(db, actor)

    def on_rate_limit(retry: int | None) -> None:
        delay = GARMIN_RATE_LIMIT_FALLBACK_SECONDS if retry is None else retry
        note_garmin_pause(actor, delay)

    try:
        with httpx.Client(
            base_url=garmin_personal.ORIGIN,
            timeout=20,
            transport=getattr(request.app.state, "garmin_transport", None),
        ) as client:
            return garmin_personal.fetch_weights(
                client,
                key,
                oldest,
                newest,
                token_cache=getattr(request.app.state, "garmin_tokens", None),
                pause_check=pause_guard,
                on_rate_limit=on_rate_limit,
            )
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        if status == 429:
            retry = retry_after_seconds(exc.response)
            delay = GARMIN_RATE_LIMIT_FALLBACK_SECONDS if retry is None else retry
            record_garmin_pause(db, actor, delay)
            raise HTTPException(
                429,
                "Garmin could not complete the request",
                headers={"Retry-After": str(delay)},
            ) from None
        mapped = 403 if status in (401, 403) else 503 if status >= 500 else 502
        raise HTTPException(mapped, "Garmin could not complete the request") from None
    except garmin_personal.GarminPaused as exc:
        raise HTTPException(
            429,
            "Garmin could not complete the request",
            headers={"Retry-After": str(exc.retry_after)},
        ) from None
    except (httpx.HTTPError, ValueError) as exc:
        mapped = 503 if isinstance(exc, httpx.HTTPError) else 502
        raise HTTPException(mapped, "Could not import Garmin data") from None


@router.get("/garmin/weight")
def garmin_weight(request: Request, actor: Actor, db: DB, day: date) -> dict[str, list[float]]:
    if actor in DEMO_IDS:
        raise HTTPException(403, "Garmin Connect is unavailable in demo")
    settings = request.app.state.settings
    try:
        client = garmin_delivery.load_client(request, db, actor)
    except HTTPException as exc:
        if exc.status_code != 409 or not settings.garmin_personal_enabled_for(actor):
            raise
        rows = _fetch_personal_weights(request, settings, actor, db, day, day)
        return {
            "weights": [
                float(val)
                for row in rows
                if isinstance(val := row.get("weight"), int | float)
                and not isinstance(val, bool)
            ]
        }
    try:
        weights = client.daily_weights(day)
    except garmin_connect.GarminConnectError as exc:
        raise garmin_delivery.map_error(exc) from None
    garmin_delivery.save_client_token(db, settings, actor, client)
    return {"weights": weights}


@router.post("/garmin/weight/sync", response_model=GarminWeightSyncOut)
def sync_garmin_weights(
    request: Request, actor: Actor, db: DB, body: GarminWeightSyncIn
) -> GarminWeightSyncOut | JSONResponse:
    if actor in DEMO_IDS:
        raise HTTPException(403, "Garmin Connect is unavailable in demo")
    settings = request.app.state.settings
    newest = body.newest or datetime.now(UTC).date()
    oldest = newest - timedelta(days=body.days - 1)
    personal_available = False
    if settings.garmin_personal_enabled_for(actor):
        try:
            _stored_key(settings, db, actor)
            personal_available = True
        except HTTPException:
            personal_available = False
    direct = garmin_delivery.load_optional_client(request, db, actor)
    rows: list[dict[str, object]] = []
    direct_error: HTTPException | None = None
    if direct is not None:
        try:
            rows = direct.weight_range(oldest, newest)
            garmin_delivery.save_client_token(db, settings, actor, direct)
        except garmin_connect.GarminConnectError as exc:
            direct_error = garmin_delivery.map_error(exc)
            if not personal_available:
                raise direct_error from None
    if not rows and personal_available:
        try:
            rows = _fetch_personal_weights(request, settings, actor, db, oldest, newest)
        except HTTPException as exc:
            if exc.status_code == 429:
                return JSONResponse(
                    {"detail": exc.detail}, status_code=429, headers=exc.headers
                )
            if direct_error is not None:
                raise direct_error from None
            raise
    elif direct is None and not personal_available:
        raise HTTPException(409, "Garmin Connect is not connected")
    payload = garmin_files.wellness_payload(rows, allow_empty=True)
    result = import_open_wearables(actor, db, payload)
    return GarminWeightSyncOut(
        **result.model_dump(),
        days=body.days,
        readings=len(payload.daily_values),
    )


@router.get("/garmin/calendar")
def calendar_status(request: Request, actor: Actor, db: DB) -> garmin_calendar.CalendarStatus:
    _calendar_owner(request, actor)
    return garmin_calendar.status(db, actor)


@router.get("/garmin/calendar/workouts")
def garmin_calendar_workouts(
    request: Request, actor: Actor, db: DB, day: date
) -> dict[str, object]:
    settings = request.app.state.settings
    client = garmin_delivery.load_client(request, db, actor)
    try:
        entries = client.scheduled_workouts(day)
        entries = [
            entry for entry in entries
            if not entry.get("scheduleDate") or entry.get("scheduleDate") == day.isoformat()
        ]
        details: dict[str, dict[str, object]] = {}
        for entry in entries:
            identifier = (
                entry.get("workoutId")
                if isinstance(entry.get("workoutId"), int)
                else entry.get("workoutUuid")
            )
            if not isinstance(identifier, (int, str)):
                continue
            try:
                details[str(identifier)] = client.workout_details(identifier)
            except (
                garmin_connect.GarminConnectAuthError,
                garmin_connect.GarminConnectRateLimit,
            ):
                raise
            except garmin_connect.GarminConnectError:
                continue
    except garmin_connect.GarminConnectError as exc:
        raise garmin_delivery.map_error(exc) from None
    garmin_delivery.save_client_token(db, settings, actor, client)
    return {
        "day": day.isoformat(),
        "workouts": garmin_plan.curate_scheduled(entries, details),
    }


@router.put("/garmin/calendar")
def connect_calendar(request: Request, actor: Actor, db: DB,
                     body: CalendarSubscription) -> garmin_calendar.CalendarStatus:
    config = _calendar_owner(request, actor)
    try:
        url = garmin_calendar.normalize_url(body.url.get_secret_value())
        ZoneInfo(body.timezone)
    except (ValueError, ZoneInfoNotFoundError):
        raise HTTPException(422, "Invalid Garmin calendar link or timezone") from None
    cipher = _vault(config).encrypt(b"calendar:" + actor.bytes + url.encode("ascii"))
    db.execute(text("""
        INSERT INTO garmin_calendars(owner_id, ciphertext, timezone) VALUES (:id, :cipher, :zone)
        ON CONFLICT (owner_id) DO UPDATE SET
            ciphertext=excluded.ciphertext, timezone=excluded.timezone
    """), {"id": actor, "cipher": cipher, "zone": body.timezone})
    garmin_calendar.refresh(db, actor, config.garmin_vault_key,
                           request.app.state.garmin_calendar_transport)
    return garmin_calendar.status(db, actor)


@router.post("/garmin/calendar/refresh")
def refresh_calendar(request: Request, actor: Actor, db: DB) -> garmin_calendar.CalendarStatus:
    config = _calendar_owner(request, actor)
    if not garmin_calendar.refresh(db, actor, config.garmin_vault_key,
                                  request.app.state.garmin_calendar_transport):
        raise HTTPException(409, "Connect a Garmin calendar first")
    return garmin_calendar.status(db, actor)


@router.delete("/garmin/calendar", status_code=204)
def disconnect_calendar(request: Request, actor: Actor, db: DB) -> None:
    _calendar_owner(request, actor)
    db.execute(text("DELETE FROM garmin_calendars WHERE owner_id=:id"), {"id": actor})


class GarminDirectStatus(BaseModel):
    available: bool
    connected: bool
    updated_at: datetime | None = None


class GarminDirectToken(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: SecretStr = Field(min_length=1, max_length=65536)


class GarminDirectLogin(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: str = Field(min_length=3, max_length=320)
    password: SecretStr = Field(min_length=1, max_length=256)


class GarminDirectMfa(BaseModel):
    model_config = ConfigDict(extra="forbid")

    challenge_id: str = Field(min_length=10, max_length=128)
    code: str = Field(min_length=4, max_length=16)


class GarminDirectLoginOut(GarminDirectStatus):
    mfa_required: bool = False
    challenge_id: str | None = None


def _save_direct_token(
    db: Session, settings: Settings, actor: UUID, token: str
) -> datetime:
    cipher = garmin_connect.seal_token(settings.garmin_vault_key, actor, token)
    return db.execute(
        text("""
            INSERT INTO garmin_connect_tokens(owner_id, ciphertext, updated_at)
            VALUES (:id, :cipher, now())
            ON CONFLICT (owner_id) DO UPDATE SET
                ciphertext=excluded.ciphertext, updated_at=now()
            RETURNING updated_at
        """),
        {"id": actor, "cipher": cipher},
    ).scalar_one()


@router.get("/garmin/direct")
def direct_garmin_status(request: Request, actor: Actor, db: DB) -> GarminDirectStatus:
    settings = request.app.state.settings
    row = db.execute(
        text("SELECT updated_at FROM garmin_connect_tokens WHERE owner_id=:id"),
        {"id": actor},
    ).first()
    return GarminDirectStatus(
        available=bool(settings.garmin_vault_key),
        connected=row is not None,
        updated_at=row[0] if row is not None else None,
    )


@router.put("/garmin/direct")
def connect_garmin_direct(
    request: Request, actor: Actor, db: DB, body: GarminDirectToken
) -> GarminDirectStatus:
    if actor in DEMO_IDS:
        raise HTTPException(403, "Garmin Connect is unavailable in demo")
    settings = request.app.state.settings
    if not settings.garmin_vault_key:
        raise HTTPException(409, "Garmin credential storage is unavailable")
    try:
        token = garmin_connect.parse_token(body.token.get_secret_value())
    except ValueError:
        raise HTTPException(422, "Invalid Garmin Connect token") from None
    try:
        with garmin_connect.GarminConnectClient(
            token,
            transport=getattr(request.app.state, "garmin_connect_transport", None),
        ) as client:
            client.validate()
            canonical = client.dumps()
    except garmin_connect.GarminConnectAuthError:
        raise HTTPException(422, "Invalid Garmin Connect token") from None
    except garmin_connect.GarminConnectRateLimit:
        raise HTTPException(429, "Garmin Connect rate limit") from None
    except garmin_connect.GarminConnectError:
        raise HTTPException(502, "Garmin Connect connection failed") from None
    updated_at = _save_direct_token(db, settings, actor, canonical)
    return GarminDirectStatus(available=True, connected=True, updated_at=updated_at)


@router.post("/garmin/direct/login")
def login_garmin_direct(
    request: Request, actor: Actor, db: DB, body: GarminDirectLogin
) -> GarminDirectLoginOut:
    if actor in DEMO_IDS:
        raise HTTPException(403, "Garmin Connect is unavailable in demo")
    settings = request.app.state.settings
    if not settings.garmin_vault_key:
        raise HTTPException(409, "Garmin credential storage is unavailable")
    challenge, token = garmin_connect_login.begin(
        request, actor, body.email.strip(), body.password.get_secret_value()
    )
    if challenge is not None:
        return GarminDirectLoginOut(
            available=True, connected=False, mfa_required=True, challenge_id=challenge
        )
    assert token is not None
    updated_at = _save_direct_token(db, settings, actor, token)
    return GarminDirectLoginOut(available=True, connected=True, updated_at=updated_at)


@router.post("/garmin/direct/mfa")
def mfa_garmin_direct(
    request: Request, actor: Actor, db: DB, body: GarminDirectMfa
) -> GarminDirectStatus:
    if actor in DEMO_IDS:
        raise HTTPException(403, "Garmin Connect is unavailable in demo")
    settings = request.app.state.settings
    if not settings.garmin_vault_key:
        raise HTTPException(409, "Garmin credential storage is unavailable")
    token = garmin_connect_login.finish(
        request, actor, body.challenge_id, body.code.strip()
    )
    updated_at = _save_direct_token(db, settings, actor, token)
    return GarminDirectStatus(available=True, connected=True, updated_at=updated_at)


@router.delete("/garmin/direct", status_code=204)
def disconnect_garmin_direct(actor: Actor, db: DB) -> None:
    if actor in DEMO_IDS:
        raise HTTPException(403, "Garmin Connect is unavailable in demo")
    db.execute(
        text("DELETE FROM garmin_connect_tokens WHERE owner_id=:id"), {"id": actor}
    )


@router.delete("/garmin/key", status_code=204)
def forget_garmin_key(request: Request, actor: Actor, db: DB) -> None:
    _require_garmin_owner(request.app.state.settings, actor)
    db.execute(text("DELETE FROM garmin_keys WHERE owner_id=:id"), {"id": actor})


class GarminSchedule(BaseModel):
    enabled: bool
    timezone: str = Field(default="UTC", max_length=128)


@router.put("/garmin/schedule", status_code=204)
def set_garmin_schedule(request: Request, actor: Actor, db: DB, body: GarminSchedule) -> None:
    _require_garmin_owner(request.app.state.settings, actor)
    try:
        ZoneInfo(body.timezone)
    except (ValueError, ZoneInfoNotFoundError):
        raise HTTPException(422, "Invalid timezone") from None
    saved = db.scalar(text("""
        UPDATE garmin_keys SET auto_sync=:enabled, timezone=:zone,
            next_sync=CASE WHEN :enabled
                THEN GREATEST(
                    coalesce(next_sync, now()),
                    coalesce(rate_limited_until, now()),
                    now() + make_interval(hours => :hours)
                )
                ELSE next_sync END,
            next_activity_sync=CASE WHEN :enabled
                THEN GREATEST(
                    coalesce(next_activity_sync, now()),
                    coalesce(rate_limited_until, now()),
                    now() + make_interval(mins => :activity_minutes)
                )
                ELSE next_activity_sync END,
            activity_synced_through=CASE WHEN :enabled
                THEN COALESCE(activity_synced_through, (now() AT TIME ZONE :zone)::date - 1)
                ELSE activity_synced_through END,
            full_synced_through=CASE WHEN :enabled
                THEN COALESCE(full_synced_through, (now() AT TIME ZONE :zone)::date - 1)
                ELSE full_synced_through END,
            detailed_day=CASE WHEN :enabled
                THEN COALESCE(detailed_day, (now() AT TIME ZONE :zone)::date - 2)
                ELSE detailed_day END
        WHERE owner_id=:id RETURNING owner_id
    """), {
        "id": actor,
        "enabled": body.enabled,
        "zone": body.timezone,
        "hours": GARMIN_FULL_SYNC_HOURS,
        "activity_minutes": GARMIN_ACTIVITY_SYNC_MINUTES,
    })
    if saved is None:
        raise HTTPException(409, "Save a personal key first")
    if body.enabled:
        db.execute(text("""
            INSERT INTO garmin_detail_jobs(link_id, owner_id, key_version)
            SELECT l.id, k.owner_id, k.key_version
            FROM activity_source_links l
            JOIN garmin_keys k ON k.owner_id=l.owner_id
            JOIN activities a ON a.id=l.activity_id AND a.owner_id=l.owner_id
            WHERE k.owner_id=:owner AND k.auto_sync AND l.source='garmin_personal'
              AND a.merged_into_id IS NULL
              AND a.start_at >= now() - interval '90 days'
              AND NOT EXISTS (SELECT 1 FROM activity_samples WHERE activity_id=l.activity_id)
            ON CONFLICT (link_id) DO UPDATE
            SET key_version=excluded.key_version, attempts=0, due_at=now()
            WHERE garmin_detail_jobs.key_version <> excluded.key_version
        """), {"owner": actor})


@router.get("/garmin/reports")
def garmin_reports(request: Request, actor: Actor, db: DB, day: date) -> dict:
    _require_garmin_owner(request.app.state.settings, actor)
    rows = db.execute(text("""
        SELECT kind, payload FROM garmin_health_reports WHERE owner_id=:id AND day=:day
    """), {"id": actor, "day": day})
    return {kind: payload for kind, payload in rows}



@router.post("/garmin/personal", response_model=PersonalSyncOut)
def sync_garmin_personal(
    request: Request, actor: Actor, db: DB, body: PersonalRange
) -> PersonalSyncOut | JSONResponse:
    try:
        return run_garmin_sync(
            request.app.state.settings,
            actor,
            db,
            body,
            request.app.state.garmin_transport,
            token_cache=getattr(request.app.state, "garmin_tokens", None),
        )
    except HTTPException as exc:
        if exc.status_code != 429:
            raise
        # Returning a response (instead of raising) commits a newly recorded pause.
        return JSONResponse(
            {"detail": exc.detail}, status_code=429, headers=exc.headers
        )


def _queue_details(db: Session, actor: UUID, rows: list) -> None:
    identifiers = [
        str(row["activityId"]) for row in rows
        if isinstance(row, dict) and str(row.get("activityId", "")).isdigit()
    ]
    if not identifiers:
        return
    db.flush()
    db.execute(text("""
        INSERT INTO garmin_detail_jobs(link_id, owner_id, key_version)
        SELECT l.id, k.owner_id, k.key_version
        FROM activity_source_links l JOIN garmin_keys k ON k.owner_id=l.owner_id
        WHERE k.owner_id=:owner AND k.auto_sync AND l.source='garmin_personal'
          AND l.external_id=ANY(:ids)
          AND NOT EXISTS (SELECT 1 FROM activity_samples WHERE activity_id=l.activity_id)
        ON CONFLICT (link_id) DO UPDATE
        SET key_version=excluded.key_version, attempts=0, due_at=now()
        WHERE garmin_detail_jobs.key_version <> excluded.key_version
    """), {"owner": actor, "ids": identifiers})


def run_garmin_sync(
    settings: Settings,
    actor: UUID,
    db: Session,
    body: PersonalRange,
    transport: httpx.BaseTransport | None,
    *,
    token_cache: dict[str, tuple[str, float]] | None = None,
    activities_only: bool = False,
    include_activities: bool = True,
    expected_key_version: int | None = None,
    stop_check: Callable[[], bool] | None = None,
) -> PersonalSyncOut:
    _require_garmin_owner(settings, actor)
    if body.extended and body.oldest != body.newest:
        raise HTTPException(422, "Select one day for detailed reports")
    reports = HealthReports() if body.extended else None
    if not 0 <= (body.newest - body.oldest).days < 31:
        raise HTTPException(422, "Select one to 31 days")
    if body.remember_key and not body.api_key:
        raise HTTPException(422, "Enter a key to save")
    vault = _vault(settings) if body.remember_key else None
    stored_key: str | None = None
    if body.api_key is None:
        stored_key = _stored_key(settings, db, actor)
        key = stored_key
    else:
        key = body.api_key.get_secret_value().strip()
        if db is not None:
            try:
                stored_key = _stored_key(settings, db, actor)
            except HTTPException:
                stored_key = None
    if not key.isascii() or not key.isprintable() or not key:
        raise HTTPException(422, "Invalid personal key")
    same_saved_key = stored_key is not None and hmac.compare_digest(key, stored_key)
    use_pause = body.api_key is None or same_saved_key

    def ensure_key_version() -> None:
        if expected_key_version is None:
            return
        current = db.scalar(
            text("SELECT key_version FROM garmin_keys WHERE owner_id=:id"),
            {"id": actor},
        )
        if current != expected_key_version:
            raise HTTPException(409, "Garmin key changed")

    def pause_guard() -> int | None:
        ensure_key_version()
        if not use_pause:
            return None
        return _garmin_pause_remaining(db, actor)

    def on_rate_limit(retry: int | None) -> None:
        if not use_pause:
            return
        delay = GARMIN_RATE_LIMIT_FALLBACK_SECONDS if retry is None else retry
        note_garmin_pause(actor, delay)

    if use_pause:
        remaining = pause_guard()
        if remaining is not None:
            raise HTTPException(
                429,
                "Garmin could not complete the request",
                headers={"Retry-After": str(remaining)},
            )
    try:
        with httpx.Client(
            base_url=garmin_personal.ORIGIN,
            timeout=20,
            transport=transport,
        ) as client:
            rows, activities, hrv_unavailable = garmin_personal.fetch(
                client,
                key,
                body.oldest,
                body.newest,
                reports,
                token_cache=token_cache,
                activities_only=activities_only,
                include_activities=include_activities,
                pause_check=pause_guard,
                stop_check=stop_check,
                on_rate_limit=on_rate_limit,
            )
        ensure_key_version()
        if activities_only:
            workouts = garmin_personal.import_activities(db, actor, activities)
            if use_pause:
                _queue_details(db, actor, activities)
            return PersonalSyncOut(
                created=0,
                updated=0,
                unchanged=0,
                skipped=0,
                report_count=0,
                unavailable=[],
                rate_limited=False,
                retry_after=None,
                workouts=ImportCounts.model_validate(workouts, from_attributes=True),
                hrv_unavailable=False,
                hrv_nights=0,
            )
        payload = garmin_files.wellness_payload(rows, allow_empty=True)
        wellness = import_open_wearables(actor, db, payload)
        workouts = garmin_personal.import_activities(db, actor, activities)
        if reports is not None:
            reports.store(db, actor, body.oldest)
        if vault is not None:
            db.execute(text("""
                INSERT INTO garmin_keys (owner_id, ciphertext, key_version)
                VALUES (:id, :key, 1)
                ON CONFLICT (owner_id) DO UPDATE SET
                    ciphertext=EXCLUDED.ciphertext,
                    key_version=garmin_keys.key_version + 1
            """), {"id": actor, "key": vault.encrypt(actor.bytes + key.encode())})
        if use_pause or vault is not None:
            _queue_details(db, actor, activities)
        if reports is not None and reports.rate_limited and (use_pause or vault is not None):
            delay = (
                GARMIN_RATE_LIMIT_FALLBACK_SECONDS
                if reports.retry_after is None
                else reports.retry_after
            )
            record_garmin_pause(db, actor, delay)
        return PersonalSyncOut(
            report_count=len(reports.data) if reports else 0,
            unavailable=reports.unavailable if reports else [],
            rate_limited=reports.rate_limited if reports else False,
            retry_after=reports.retry_after if reports else None,
            **wellness.model_dump(),
            hrv_unavailable=hrv_unavailable,
            hrv_nights=len({r["calendarDate"] for r in rows
                           if garmin_files.number(r, "lastNightAvg")}),
            workouts=ImportCounts.model_validate(workouts, from_attributes=True),
        )
    except httpx.HTTPStatusError as exc:
        status = exc.response.status_code
        req = exc.request
        logger.warning(
            "Garmin sync HTTP error: status=%d method=%s path=%s extended=%s",
            status,
            req.method if req else "-",
            req.url.path if req else "-",
            body.extended,
        )
        mapped = (
            403 if status in (401, 403)
            else 429 if status == 429
            else 503 if status in (500, 502, 503, 504)
            else 502
        )
        headers = None
        if status == 429:
            retry = retry_after_seconds(exc.response)
            delay = GARMIN_RATE_LIMIT_FALLBACK_SECONDS if retry is None else retry
            headers = {"Retry-After": str(delay)}
            if use_pause and (
                expected_key_version is None
                or db.scalar(
                    text("SELECT key_version FROM garmin_keys WHERE owner_id=:id"),
                    {"id": actor},
                ) == expected_key_version
            ):
                record_garmin_pause(db, actor, delay)
        raise HTTPException(
            mapped,
            "Garmin could not complete the request",
            headers=headers,
        ) from None
    except garmin_personal.GarminPaused as exc:
        raise HTTPException(
            429,
            "Garmin could not complete the request",
            headers={"Retry-After": str(exc.retry_after)},
        ) from None
    except garmin_personal.GarminStopped:
        raise HTTPException(503, "Garmin sync interrupted") from None
    except (httpx.HTTPError, ValueError, AttributeError, TypeError, OverflowError) as exc:
        req = exc.request if isinstance(exc, httpx.HTTPError) else None
        logger.warning(
            "Garmin sync failed: error=%s method=%s path=%s extended=%s",
            type(exc).__name__,
            req.method if req else "-",
            req.url.path if req else "-",
            body.extended,
        )
        mapped = 503 if isinstance(exc, httpx.HTTPError) else 502
        raise HTTPException(mapped, "Could not import Garmin data") from None


@router.get("/garmin/status")
def garmin_status(request: Request, actor: Actor, db: DB) -> GarminStatus:
    personal = request.app.state.settings.garmin_personal_enabled_for(actor)
    record = (db.execute(text("SELECT auto_sync FROM garmin_keys WHERE owner_id=:id"),
                         {"id": actor}).first() if personal else None)
    unavailable = GarminStatus(
        personal=personal, provider="garmin", name="Garmin", ready=False, connected=False,
        can_save_key=personal and bool(request.app.state.settings.garmin_vault_key),
        saved_key=record is not None, auto_sync=bool(record and record.auto_sync),
    )
    settings = request.app.state.settings
    if not settings.wearables_url or not settings.wearables_key:
        return unavailable
    try:
        with _wearables_client(request) as client:
            providers = _provider_catalog(client, _linked_user(request, actor, db))
            unavailable.cloud_connected = any(p.connected for p in providers)
            provider = next((p for p in providers if p.provider == "garmin"), None)
            return (
                unavailable.model_copy(update=provider.model_dump())
                if provider
                else unavailable
            )
    except (httpx.HTTPError, ValueError, KeyError, AttributeError, TypeError):
        return unavailable.model_copy(update={"catalog_error": True})


def _provision(request: Request, client: httpx.Client, actor: UUID, db: Session) -> UUID:
    settings = request.app.state.settings
    tag = (
        "eh-"
        + hmac.digest(settings.secret_key.encode(), b"wearables:" + actor.bytes, "sha256").hex()
    )
    result = client.post("api/v1/users", json={"external_user_id": tag})
    if result.status_code == 409:
        lookup = client.get("api/v1/users", params={"external_user_id": tag})
        lookup.raise_for_status()
        (row,) = lookup.json()["items"]
    else:
        result.raise_for_status()
        row = result.json()
    if row["external_user_id"] != tag:
        raise ValueError("Unexpected user")
    remote = UUID(row["id"])
    if remote in settings.wearables_users.values():
        raise ValueError("Existing operator link")
    db.execute(
        text(
            "INSERT INTO wearables_links (owner_id, upstream, remote_id) "
            "VALUES (:owner,:url,:remote)"
        ),
        {"owner": actor, "url": settings.wearables_url, "remote": remote},
    )
    return remote


@router.get("/garmin/metrics")
def garmin_metrics(actor: Actor, db: DB, day: date) -> dict[str, float]:
    rows = db.execute(
        select(DailyWellnessLog.metric, DailyWellnessLog.value).where(
            DailyWellnessLog.owner_id == actor,
            DailyWellnessLog.provider == "garmin",
            DailyWellnessLog.local_date == day,
        )
    )
    return {metric: value for metric, value in rows}


@router.post("/garmin/wellness-file")
def garmin_wellness(actor: Actor, db: DB, file: UploadFile) -> OpenWearablesImportOut:
    if file.size is None or file.size > 16 * 1024 * 1024:
        raise HTTPException(413, "Select a Garmin daily or sleep JSON file under 16 MiB")
    try:
        payload = garmin_files.wellness_payload(json.load(file.file))
        return import_open_wearables(actor, db, payload)
    except (ValueError, RecursionError, OverflowError):
        raise HTTPException(422, "Unsupported Garmin daily or sleep JSON") from None


def _require_link(request: Request, actor: UUID, db: Session) -> UUID:
    remote = _linked_user(request, actor, db)
    if remote is None:
        raise HTTPException(403, "No linked Open Wearables account")
    return remote


@router.get("/open-wearables/providers")
def cloud_providers(request: Request, actor: Actor, db: DB) -> list[CloudProvider]:
    remote = _require_link(request, actor, db)
    try:
        with _wearables_client(request) as client:
            return _provider_catalog(client, remote)
    except (httpx.HTTPError, ValueError, KeyError, AttributeError, TypeError):
        raise HTTPException(502, "Could not read cloud providers") from None


@router.post("/open-wearables/connect/{provider}")
def connect_cloud(
    request: Request, response: Response, actor: Actor, provider: str, db: DB
) -> dict[str, str]:
    if provider == "garmin":
        planning.lock_athlete(db, actor)
        remote = _linked_user(request, actor, db)
        settings = request.app.state.settings
        if not settings.wearables_key or not settings.wearables_url:
            raise HTTPException(409, "Garmin is not configured")
    else:
        remote = _require_link(request, actor, db)
    try:
        with _wearables_client(request) as client:
            catalog = _provider_catalog(client, remote)
            if not any(p.provider == provider and p.ready for p in catalog):
                raise HTTPException(409, "Provider credentials are not configured")
            if remote is None:
                remote = _provision(request, client, actor, db)
            auth = client.get(
                f"api/v1/oauth/{provider}/authorize",
                params={
                    "user_id": str(remote),
                    "redirect_uri": request.app.state.settings.origin.rstrip("/") + "/settings",
                },
            )
            auth.raise_for_status()
            url = auth.json()["authorization_url"]
            target = urlsplit(url)
            if (
                target.scheme != "https"
                or not target.hostname
                or target.username
                or target.password
            ):
                raise ValueError
        response.headers["Cache-Control"] = "no-store"
        return {"authorization_url": url}
    except (httpx.HTTPError, ValueError, KeyError, TypeError):
        raise HTTPException(502, "Could not start provider authorization") from None


class HistoryAccepted(BaseModel):
    queued: bool
    days: int | None


@router.post("/open-wearables/pull/{provider}", status_code=202)
def pull_cloud_history(
    request: Request,
    actor: Actor,
    provider: str,
    db: DB,
    days: Annotated[int, Query(ge=1, le=3650)] = 7,
) -> HistoryAccepted:
    remote = _require_link(request, actor, db)
    try:
        with _wearables_client(request) as client:
            catalog = _provider_catalog(client, remote)
            if not any(p.provider == provider and p.ready and p.connected for p in catalog):
                raise HTTPException(409, "Provider connection is not active")
            response = client.post(
                f"api/v1/providers/{provider}/users/{remote}/sync/historical", params={"days": days}
            )
            response.raise_for_status()
            result = response.json()
            applied = result.get("days")
            if result.get("success") is not True or (
                applied is not None and (type(applied) is not int or not 1 <= applied <= days)
            ):
                raise ValueError
            return HistoryAccepted(queued=True, days=applied)
    except (httpx.HTTPError, ValueError, KeyError, AttributeError, TypeError):
        raise HTTPException(502, "Could not request history from provider") from None


@router.post("/open-wearables/apple-health", status_code=202)
def queue_apple_health(request: Request, actor: Actor, db: DB, file: UploadFile) -> dict[str, str]:
    remote = _require_link(request, actor, db)
    if not file.filename or not file.filename.lower().endswith(".xml") or not file.size:
        raise HTTPException(422, "Select the Apple Health export XML")
    if file.size > 200 * 1024 * 1024:
        raise HTTPException(413, "Apple Health XML exceeds the direct upload limit")
    try:
        with _wearables_client(request) as client:
            response = client.post(
                f"api/v1/users/{remote}/import/apple/xml/direct",
                files={"file": ("export.xml", file.file, "application/xml")},
                timeout=120,
            )
            response.raise_for_status()
            result = response.json()
            if not isinstance(result, dict) or result.get("status") != "processing":
                raise ValueError
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, "Open Wearables could not queue the import") from None
    return {"status": "processing"}


@router.get("/open-wearables/status")
def wearables_status(request: Request, actor: Actor, db: DB) -> dict[str, bool]:
    return {"linked": _linked_user(request, actor, db) is not None}


@router.post("/open-wearables/sync")
def sync_wearables(
    request: Request, actor: Actor, db: DB, body: WearablesRange
) -> WearablesSyncOut:
    remote = _require_link(request, actor, db)
    if not 0 <= (body.newest - body.oldest).days < 31:
        raise HTTPException(422, "Select one to 31 calendar days")
    try:
        with _wearables_client(request) as client:
            payload = open_wearables_sync.fetch(
                client,
                remote,
                body.oldest.isoformat(),
                body.newest.isoformat(),
            )
            rows = open_wearables_sync.fetch_workouts(
                client,
                remote,
                body.oldest.isoformat(),
                body.newest.isoformat(),
            )
        workouts = open_wearables_sync.ingest_workouts(db, actor, remote, rows)
        wellness = import_open_wearables(actor, db, payload)
        return WearablesSyncOut(
            **wellness.model_dump(),
            workouts=ImportCounts.model_validate(workouts, from_attributes=True),
        )
    except (httpx.HTTPError, ValueError) as exc:
        if isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code == 429:
            raise HTTPException(429, "Open Wearables rate limit") from None
        raise HTTPException(502, "Open Wearables sync failed") from None


@router.post("/intervals/import")
def import_from_intervals(
    request: Request, actor: Actor, db: DB, body: IntervalsImport
) -> IntervalsImportOut:
    if body.oldest > body.newest:
        raise HTTPException(422, "oldest must not be after newest")
    if body.plan_id and planning.get_plan(db, actor, body.plan_id) is None:
        raise HTTPException(404, "Plan not found")
    credential = intervals_connection.resolve(
        db,
        request.app.state.settings,
        actor,
        body.api_key.get_secret_value() if body.api_key else None,
    )
    athlete_id = body.athlete_id or credential.athlete_id or "0"
    transport = request.app.state.intervals_transport
    try:
        with httpx.Client(transport=transport, timeout=15.0, follow_redirects=False) as client:
            items = intervals_bridge.fetch_history(
                client,
                athlete_id,
                credential,
                body.oldest,
                body.newest,
            ) if body.include_activities else []
            wellness_rows = (
                intervals_bridge.fetch_history(
                    client,
                    athlete_id,
                    credential,
                    body.oldest,
                    body.newest,
                    "wellness",
                )
                if body.include_wellness
                else None
            )
            events = (
                intervals_bridge.fetch_history(
                    client,
                    athlete_id,
                    credential,
                    body.oldest,
                    body.newest,
                    "events",
                )
                if body.plan_id
                else None
            )
    except httpx.HTTPError as exc:
        raise HTTPException(502, "Intervals.icu is unavailable") from exc
    except intervals_bridge.IntervalsError as exc:
        raise HTTPException(502, str(exc)) from exc
    result = intervals_bridge.import_activities(db, actor, athlete_id, items)
    activities: list[ActivityOut] = []
    for activity_id in result.activity_ids:
        activity = db.get(Activity, activity_id)
        if activity is not None:
            activities.append(serialize_activity(db, activity))
    wellness = None
    if wellness_rows is not None:
        try:
            imported = intervals_bridge.import_wellness(
                db,
                actor,
                wellness_rows,
                body.oldest,
                body.newest,
            )
        except ValueError:
            raise HTTPException(502, "Invalid Intervals.icu wellness data") from None
        wellness = OpenWearablesImportOut.model_validate(imported, from_attributes=True)
    calendar = None
    if events is not None and body.plan_id is not None:
        calendar = intervals_bridge.import_events(
            db,
            actor,
            athlete_id,
            body.plan_id,
            events,
            body.oldest,
            body.newest,
        )
    return IntervalsImportOut(
        events=ImportCounts.model_validate(calendar, from_attributes=True) if calendar else None,
        wellness=wellness,
        imported=result.imported,
        existing=result.existing,
        skipped=result.skipped,
        activities=activities,
    )


class IntervalsConfigPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    api_key: SecretStr | None = Field(default=None, min_length=8, max_length=512)
    athlete_id: Annotated[str | None, Field(pattern=r"^[A-Za-z0-9_]{1,64}$")] = None


@router.get("/intervals/config")
def get_intervals_config(request: Request, actor: Actor, db: DB):
    return intervals_connection.connection_response(
        db.get(IntervalsConfig, actor), request.app.state.settings
    )


@router.put("/intervals/config")
def save_intervals_config(
    body: IntervalsConfigPayload, request: Request, actor: Actor, db: DB
):
    settings = request.app.state.settings
    row = db.get(IntervalsConfig, actor)
    if body.api_key is None and body.athlete_id is None:
        raise HTTPException(422, "Provide an API key or athlete ID")
    if row is None:
        if body.api_key is None:
            raise HTTPException(422, "Intervals.icu API key is required")
        row = IntervalsConfig(
            owner_id=actor,
            auth_mode="api_key",
            key_hint=None,
            encrypted_api_key=None,
        )
        db.add(row)
    if body.api_key is not None:
        if row.encrypted_oauth_token:
            intervals_connection.revoke_oauth(
                settings, row, request.app.state.intervals_transport
            )
        encrypted, hint = ai_coach_llm.encrypt_api_key(
            settings, body.api_key.get_secret_value()
        )
        row.encrypted_api_key = encrypted
        row.key_hint = hint
        row.encrypted_oauth_token = None
        row.auth_mode = "api_key"
    if body.athlete_id is not None:
        row.athlete_id = body.athlete_id
    db.flush()
    return intervals_connection.connection_response(row, settings)


class IntervalsOAuthStart(BaseModel):
    authorize_url: str


@router.post("/intervals/oauth/start")
def start_intervals_oauth(request: Request, actor: Actor) -> IntervalsOAuthStart:
    settings = request.app.state.settings
    if not intervals_connection.oauth_available(settings):
        raise HTTPException(409, "Intervals.icu OAuth is not configured")
    if len(settings.secret_key.encode()) < 32:
        raise HTTPException(503, "Configure SECRET_KEY")
    state = intervals_connection.issue_state(settings, actor)
    return IntervalsOAuthStart(authorize_url=intervals_connection.authorize_url(settings, state))


def _intervals_oauth_redirect(result: str) -> RedirectResponse:
    return RedirectResponse(f"/settings?intervals={result}#intervals", status_code=303)


@router.get("/intervals/oauth/callback")
def intervals_oauth_callback(
    request: Request,
    db: DB,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
) -> RedirectResponse:
    settings = request.app.state.settings
    if not intervals_connection.oauth_available(settings):
        return _intervals_oauth_redirect("error")
    actor = intervals_connection.decode_state(settings, state) if state else None
    if actor is None or db.get(User, actor) is None:
        return _intervals_oauth_redirect("error")
    if error:
        return _intervals_oauth_redirect("denied")
    if not code or len(code) > 512:
        return _intervals_oauth_redirect("error")
    try:
        with httpx.Client(
            transport=request.app.state.intervals_transport,
            timeout=15.0,
            follow_redirects=False,
        ) as client:
            response = client.post(
                intervals_connection.TOKEN_URL,
                data={
                    "client_id": settings.intervals_client_id,
                    "client_secret": settings.intervals_client_secret,
                    "code": code,
                },
            )
        if response.status_code != httpx.codes.OK:
            return _intervals_oauth_redirect("error")
        payload = response.json()
    except (httpx.HTTPError, ValueError):
        return _intervals_oauth_redirect("error")
    if not isinstance(payload, dict):
        return _intervals_oauth_redirect("error")
    token = payload.get("access_token")
    athlete = payload.get("athlete")
    raw_athlete_id = athlete.get("id") if isinstance(athlete, dict) else None
    if isinstance(raw_athlete_id, int) and not isinstance(raw_athlete_id, bool):
        raw_athlete_id = str(raw_athlete_id)
    if (
        not isinstance(token, str)
        or not 8 <= len(token) <= 4096
        or not isinstance(raw_athlete_id, str)
        or re.fullmatch(r"[A-Za-z0-9_]{1,64}", raw_athlete_id) is None
    ):
        return _intervals_oauth_redirect("error")
    conflict = db.scalar(
        select(IntervalsConfig.owner_id).where(
            IntervalsConfig.athlete_id == raw_athlete_id,
            IntervalsConfig.owner_id != actor,
        )
    )
    if conflict is not None:
        return _intervals_oauth_redirect("conflict")
    row = db.get(IntervalsConfig, actor)
    if row is None:
        row = IntervalsConfig(owner_id=actor)
        db.add(row)
    row.encrypted_oauth_token = intervals_connection.encrypt_token(settings, token)
    row.auth_mode = "oauth"
    row.athlete_id = raw_athlete_id
    row.encrypted_api_key = None
    row.key_hint = None
    db.flush()
    return _intervals_oauth_redirect("connected")


@router.delete("/intervals/config", status_code=204)
def delete_intervals_config(request: Request, actor: Actor, db: DB):
    row = db.get(IntervalsConfig, actor)
    if row is not None:
        intervals_connection.revoke_oauth(
            request.app.state.settings, row, request.app.state.intervals_transport
        )
        db.delete(row)
        db.flush()
    return Response(status_code=204)
