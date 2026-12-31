"""Deliver local planned workouts directly to Garmin Connect."""

from __future__ import annotations

import contextlib
import logging
from datetime import date
from typing import Any
from uuid import UUID

import httpx
from fastapi import HTTPException, Request
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from endurance_api.core.config import Settings
from endurance_api.integrations import garmin_connect
from endurance_api.models.planning import PlannedWorkout
from endurance_api.services import device_compatibility, planning, workout_dsl
from endurance_api.services.garmin_connect_workout import build_garmin_workout

logger = logging.getLogger(__name__)


def map_error(exc: garmin_connect.GarminConnectError) -> HTTPException:
    if isinstance(exc, garmin_connect.GarminConnectAuthError):
        return HTTPException(409, "Reconnect Garmin Connect")
    if isinstance(exc, garmin_connect.GarminConnectRateLimit):
        return HTTPException(429, "Garmin Connect rate limit")
    return HTTPException(502, "Garmin Connect delivery failed")


def load_client(
    request: Request, db: Session, owner: UUID
) -> garmin_connect.GarminConnectClient:
    settings: Settings = request.app.state.settings
    if not settings.garmin_vault_key:
        raise HTTPException(409, "Garmin credential storage is unavailable")
    cipher = db.scalar(
        text("SELECT ciphertext FROM garmin_connect_tokens WHERE owner_id=:id"),
        {"id": owner},
    )
    if cipher is None:
        raise HTTPException(409, "Garmin Connect is not connected")
    try:
        token = garmin_connect.open_token(
            settings.garmin_vault_key, owner, bytes(cipher)
        )
    except Exception:
        raise HTTPException(409, "Reconnect Garmin Connect") from None
    return garmin_connect.GarminConnectClient(
        token,
        transport=getattr(request.app.state, "garmin_connect_transport", None),
    )


def save_client_token(
    db: Session,
    settings: Settings,
    owner: UUID,
    client: garmin_connect.GarminConnectClient,
) -> None:
    _store_token(db, settings, owner, client)


def _store_token(
    db: Session,
    settings: Settings,
    owner: UUID,
    client: garmin_connect.GarminConnectClient,
) -> None:
    sealed = garmin_connect.seal_token(
        settings.garmin_vault_key, owner, client.dumps()
    )
    db.execute(
        text("""
            UPDATE garmin_connect_tokens
            SET ciphertext=:cipher, updated_at=now()
            WHERE owner_id=:id
        """),
        {"id": owner, "cipher": sealed},
    )


def _store_token_separately(
    db: Session,
    settings: Settings,
    owner: UUID,
    client: garmin_connect.GarminConnectClient,
) -> None:
    try:
        sealed = garmin_connect.seal_token(
            settings.garmin_vault_key, owner, client.dumps()
        )
        with Session(db.get_bind()) as fresh, fresh.begin():
            fresh.execute(
                text("""
                    UPDATE garmin_connect_tokens
                    SET ciphertext=:cipher, updated_at=now()
                    WHERE owner_id=:id
                """),
                {"id": owner, "cipher": sealed},
            )
    except Exception:
        pass


def _delivery_row(
    db: Session, owner: UUID, workout: PlannedWorkout
) -> Any:
    return db.execute(
        text("""
            SELECT garmin_workout_id, scheduled_workout_id, scheduled_date,
                   delivered_version, status
            FROM garmin_connect_deliveries
            WHERE workout_id=:workout AND owner_id=:owner
            FOR UPDATE
        """),
        {"workout": workout.id, "owner": owner},
    ).mappings().first()


def _record(
    db: Session,
    owner: UUID,
    workout: PlannedWorkout,
    *,
    status: str,
    garmin_workout_id: int | None,
    scheduled_workout_id: int | None,
    scheduled_date: date | None,
    delivered_version: Any,
    error_message: str | None = None,
) -> None:
    db.execute(
        text("""
            INSERT INTO garmin_connect_deliveries(
                workout_id, owner_id, garmin_workout_id, scheduled_workout_id,
                scheduled_date, delivered_version, status, error_message, updated_at
            ) VALUES (
                :workout, :owner, :gid, :sid, :day, :version, :status, :error, now()
            )
            ON CONFLICT (workout_id) DO UPDATE SET
                owner_id=EXCLUDED.owner_id,
                garmin_workout_id=EXCLUDED.garmin_workout_id,
                scheduled_workout_id=EXCLUDED.scheduled_workout_id,
                scheduled_date=EXCLUDED.scheduled_date,
                delivered_version=EXCLUDED.delivered_version,
                status=EXCLUDED.status,
                error_message=EXCLUDED.error_message,
                updated_at=now()
        """),
        {
            "workout": workout.id,
            "owner": owner,
            "gid": garmin_workout_id,
            "sid": scheduled_workout_id,
            "day": scheduled_date,
            "version": delivered_version,
            "status": status,
            "error": error_message[:255] if error_message else None,
        },
    )


def _cleanup_old(
    client: garmin_connect.GarminConnectClient, old: Any
) -> bool:
    old_workout_id = old.get("garmin_workout_id")
    if old_workout_id is None:
        return True
    old_id = int(old_workout_id)
    scheduled_ids: list[int] = []
    if old.get("scheduled_workout_id") is not None:
        scheduled_ids.append(int(old["scheduled_workout_id"]))
    old_day = old.get("scheduled_date")
    cleaned = True
    if isinstance(old_day, date):
        try:
            for scheduled_id in client.scheduled_workout_ids(old_day, old_id):
                if scheduled_id not in scheduled_ids:
                    scheduled_ids.append(scheduled_id)
        except Exception as exc:
            cleaned = False
            logger.warning(
                "Garmin schedule lookup failed during cleanup: %s",
                type(exc).__name__,
            )
    for scheduled_id in scheduled_ids:
        try:
            client.unschedule_workout(scheduled_id)
        except Exception as exc:
            cleaned = False
            logger.warning(
                "Garmin unschedule failed during cleanup: %s", type(exc).__name__
            )
    try:
        client.delete_workout(old_id)
    except Exception as exc:
        cleaned = False
        logger.warning(
            "Garmin workout deletion failed during cleanup: %s", type(exc).__name__
        )
    return cleaned


def deliver_workout(
    request: Request,
    db: Session,
    owner: UUID,
    workout: PlannedWorkout,
    payload: dict[str, Any],
    *,
    client: garmin_connect.GarminConnectClient | None = None,
) -> dict[str, Any]:
    """Upload and schedule one workout; repeat calls with unchanged data are no-ops."""
    settings: Settings = request.app.state.settings
    client = client or load_client(request, db, owner)
    old = _delivery_row(db, owner, workout)
    if (
        old is not None
        and old["status"] == "sent"
        and old["garmin_workout_id"] is not None
        and old["delivered_version"] == workout.updated_at
        and old["scheduled_date"] == workout.scheduled_date
    ):
        return {
            "workout_id": int(old["garmin_workout_id"]),
            "scheduled_date": workout.scheduled_date.isoformat(),
            "idempotent": True,
        }

    new_id: int | None = None
    scheduled_id: int | None = None
    try:
        uploaded = client.upload_workout(payload)
        new_id = int(uploaded["workoutId"])
        scheduled = client.schedule_workout(new_id, workout.scheduled_date)
        raw_scheduled = scheduled.get("workoutScheduleId")
        if type(raw_scheduled) is not int:
            raw_scheduled = scheduled.get("scheduledWorkoutId")
        if type(raw_scheduled) is int:
            scheduled_id = raw_scheduled
    except (garmin_connect.GarminConnectError, httpx.HTTPError) as exc:
        if new_id is not None:
            with contextlib.suppress(Exception):
                client.delete_workout(new_id)
        _store_token_separately(db, settings, owner, client)
        error_message = (
            str(exc) if isinstance(exc, garmin_connect.GarminConnectError)
            else type(exc).__name__
        )
        _record(
            db,
            owner,
            workout,
            status="error",
            garmin_workout_id=old.get("garmin_workout_id") if old else None,
            scheduled_workout_id=old.get("scheduled_workout_id") if old else None,
            scheduled_date=(
                old.get("scheduled_date") if old else workout.scheduled_date
            ),
            delivered_version=old.get("delivered_version") if old else None,
            error_message=error_message,
        )
        if isinstance(exc, httpx.HTTPError):
            raise HTTPException(502, "Garmin Connect delivery failed") from None
        raise map_error(exc) from None

    if (
        old is not None
        and old.get("garmin_workout_id") is not None
        and int(old["garmin_workout_id"]) != new_id
    ):
        _cleanup_old(client, old)

    _record(
        db,
        owner,
        workout,
        status="sent",
        garmin_workout_id=new_id,
        scheduled_workout_id=scheduled_id,
        scheduled_date=workout.scheduled_date,
        delivered_version=workout.updated_at,
    )
    _store_token(db, settings, owner, client)
    return {
        "workout_id": new_id,
        "scheduled_date": workout.scheduled_date.isoformat(),
        "idempotent": False,
    }


def _workout_state(workout: PlannedWorkout) -> dict[str, Any]:
    return {
        "updated_at": workout.updated_at,
        "status": workout.status,
        "scheduled_date": workout.scheduled_date,
        "sport": workout.sport,
        "name": workout.name,
        "workout_dsl": workout.workout_dsl,
        "duration_sec": workout.duration_sec,
        "distance_m": workout.distance_m,
        "target_hr_bpm": workout.target_hr_bpm,
        "target_power_watts": workout.target_power_watts,
        "target_pace_sec_km": workout.target_pace_sec_km,
    }


def capture_plan(
    request: Request, db: Session, owner: UUID, plan_id: UUID
) -> dict[str, Any] | None:
    """Snapshot a plan before a mutation when direct Garmin delivery is configured."""
    settings: Settings = request.app.state.settings
    if not settings.garmin_vault_key:
        return None
    connected = db.scalar(
        text("SELECT 1 FROM garmin_connect_tokens WHERE owner_id=:id"),
        {"id": owner},
    )
    if connected is None:
        return None
    workouts = db.scalars(
        select(PlannedWorkout).where(
            PlannedWorkout.owner_id == owner,
            PlannedWorkout.plan_id == plan_id,
        )
    )
    state = {workout.id: _workout_state(workout) for workout in workouts}
    receipts: dict[UUID, dict[str, Any]] = {}
    rows = db.execute(
        text("""
            SELECT workout_id, garmin_workout_id, scheduled_workout_id,
                   scheduled_date, delivered_version, status, error_message
            FROM garmin_connect_deliveries
            WHERE owner_id=:owner
        """),
        {"owner": owner},
    ).mappings()
    for row in rows:
        workout_id = row["workout_id"]
        if not isinstance(workout_id, UUID):
            workout_id = UUID(str(workout_id))
        if workout_id in state:
            receipts[workout_id] = dict(row)
    return {"state": state, "receipts": receipts}


def load_optional_client(
    request: Request, db: Session, owner: UUID
) -> garmin_connect.GarminConnectClient | None:
    return _optional_client(request, db, owner)


def _optional_client(
    request: Request, db: Session, owner: UUID
) -> garmin_connect.GarminConnectClient | None:
    settings: Settings = request.app.state.settings
    if not settings.garmin_vault_key:
        return None
    cipher = db.scalar(
        text("SELECT ciphertext FROM garmin_connect_tokens WHERE owner_id=:id"),
        {"id": owner},
    )
    if cipher is None:
        return None
    try:
        token = garmin_connect.open_token(
            settings.garmin_vault_key, owner, bytes(cipher)
        )
    except Exception:
        logger.warning("Automatic Garmin delivery skipped: token could not be opened")
        return None
    return garmin_connect.GarminConnectClient(
        token,
        transport=getattr(request.app.state, "garmin_connect_transport", None),
    )


def _automatic_payload(
    db: Session, owner: UUID, workout: PlannedWorkout
) -> dict[str, Any] | None:
    thresholds = planning.thresholds_on(db, owner, workout.scheduled_date)
    try:
        parsed = workout_dsl.parse_workout(
            workout.workout_dsl, workout.sport, thresholds
        )
        report = device_compatibility.check_workout(parsed, "garmin")
        if not report.compatible or report.warnings:
            return None
        return build_garmin_workout(workout.name, parsed)
    except (workout_dsl.WorkoutDslError, ValueError):
        return None


def _automatic_cleanup(
    client: garmin_connect.GarminConnectClient,
    db: Session,
    owner: UUID,
    workout_id: UUID,
    receipt: dict[str, Any],
) -> bool:
    if _cleanup_old(client, receipt):
        db.execute(
            text("""
                DELETE FROM garmin_connect_deliveries
                WHERE workout_id=:workout AND owner_id=:owner
            """),
            {"workout": workout_id, "owner": owner},
        )
        return True
    db.execute(
        text("""
            UPDATE garmin_connect_deliveries
            SET status='error', error_message='Garmin cleanup failed', updated_at=now()
            WHERE workout_id=:workout AND owner_id=:owner
        """),
        {"workout": workout_id, "owner": owner},
    )
    return False


def sync_plan_changes(
    request: Request,
    db: Session,
    owner: UUID,
    plan_id: UUID,
    before: dict[str, Any] | None,
) -> dict[str, int]:
    """Push added or changed planned workouts to Garmin and remove cancelled ones."""
    counts = {"sent": 0, "skipped": 0, "failed": 0, "removed": 0}
    if before is None:
        return counts
    client = _optional_client(request, db, owner)
    if client is None:
        return counts
    token_before = client.dumps()
    workouts = list(
        db.scalars(
            select(PlannedWorkout).where(
                PlannedWorkout.owner_id == owner,
                PlannedWorkout.plan_id == plan_id,
            )
        )
    )
    current = {workout.id: workout for workout in workouts}
    for workout_id, old_state in before["state"].items():
        now = current.get(workout_id)
        if now is not None and now.status == "planned":
            continue
        receipt = before["receipts"].get(workout_id)
        if receipt is None:
            continue
        if old_state["status"] != "planned" and receipt.get("status") != "error":
            continue
        if _automatic_cleanup(client, db, owner, workout_id, receipt):
            counts["removed"] += 1
    for workout in workouts:
        if workout.status != "planned":
            continue
        old_state = before["state"].get(workout.id)
        receipt = before["receipts"].get(workout.id)
        changed = old_state is None or old_state != _workout_state(workout)
        if not changed:
            if receipt is None:
                continue
            if (
                receipt.get("status") == "sent"
                and receipt.get("delivered_version") == workout.updated_at
                and receipt.get("scheduled_date") == workout.scheduled_date
            ):
                continue
        payload = _automatic_payload(db, owner, workout)
        if payload is None:
            if (
                old_state is not None
                and old_state["status"] == "planned"
                and receipt is not None
                and _automatic_cleanup(client, db, owner, workout.id, receipt)
            ):
                counts["removed"] += 1
            counts["skipped"] += 1
            continue
        try:
            deliver_workout(request, db, owner, workout, payload, client=client)
            counts["sent"] += 1
        except HTTPException as exc:
            counts["failed"] += 1
            logger.warning(
                "Automatic Garmin delivery failed with HTTP %d", exc.status_code
            )
            break
        except Exception as exc:
            counts["failed"] += 1
            logger.warning(
                "Automatic Garmin delivery failed: %s", type(exc).__name__
            )
            break
    if client.dumps() != token_before:
        _store_token(db, request.app.state.settings, owner, client)
    return counts
