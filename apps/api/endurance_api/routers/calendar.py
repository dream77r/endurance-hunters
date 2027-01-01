"""A training week shared with coaches within the athlete's current grants."""

import base64
import hashlib
import io
import json
import zipfile
from datetime import date, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import AwareDatetime, BaseModel, Field, SecretStr
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from endurance_api.core.db import DB
from endurance_api.core.security import DEMO_IDS, Actor
from endurance_api.integrations.garmin_calendar import titles_by_day
from endurance_api.models.activity import Activity
from endurance_api.models.coaching import CoachAthleteLink
from endurance_api.models.intervals import IntervalsWorkoutDelivery
from endurance_api.models.planning import (
    MacroCycle,
    MesoBlock,
    PlannedWorkout,
    WorkoutMatch,
)
from endurance_api.models.user import User
from endurance_api.routers.planning import Device, ExportFormat, Sport, export_response
from endurance_api.services import (
    availability,
    device_compatibility,
    garmin_connect_workout,
    garmin_delivery,
    ingestion,
    intervals_bridge,
    intervals_connection,
    planning,
    workout_compliance,
    workout_dsl,
)
from endurance_api.services.methodology_catalog import Locale
from endurance_api.services.workout_matching import (
    DISCIPLINES,
    activity_query,
    compatible,
    load_choices,
    match_overrides,
    match_workouts,
    morning_query,
    plan_query,
)

router = APIRouter(prefix="/calendar")


def calendar_role(db: Session, actor: UUID, owner: UUID) -> str:
    if owner == actor:
        return "owner"
    role = db.scalar(
        select(CoachAthleteLink.role)
        .where(
            CoachAthleteLink.athlete_id == owner,
            CoachAthleteLink.coach_id == actor,
        )
        .with_for_update(read=True)
    )
    if role is None:
        raise HTTPException(403, "No calendar access")
    return role


@router.post("/week/export")
def export_week_zip(
    actor: Actor,
    db: DB,
    day: Annotated[date, Query(alias="date")],
    timezone: str = "UTC",
    athlete_id: UUID | None = None,
    plan_id: UUID | None = None,
    fmt: Annotated[ExportFormat, Query(alias="format")] = "fit",
    device: Device = "garmin",
    acknowledge_warnings: bool = True,
    locale: Locale = "ru",
) -> Response:
    """Bundle all planned workouts of the selected week into one ZIP archive."""
    owner = athlete_id or actor
    calendar_role(db, actor, owner)
    try:
        ZoneInfo(timezone)
        monday = day - timedelta(days=day.weekday())
        sunday = monday + timedelta(days=6)
    except (ZoneInfoNotFoundError, ValueError, OverflowError):
        raise HTTPException(422, "Invalid calendar date or time zone") from None

    plans = select(MacroCycle).where(MacroCycle.owner_id == owner)
    if plan_id:
        plan = db.scalar(plans.where(MacroCycle.id == plan_id))
    else:
        plan = db.scalar(
            plans.where(MacroCycle.start_date <= sunday, MacroCycle.end_date >= monday)
            .order_by(MacroCycle.start_date.desc())
        )
    if plan is None:
        raise HTTPException(404, "Plan not found")

    rows = list(
        db.scalars(
            select(PlannedWorkout)
            .where(
                PlannedWorkout.owner_id == owner,
                PlannedWorkout.plan_id == plan.id,
                PlannedWorkout.status == "planned",
                PlannedWorkout.scheduled_date >= monday,
                PlannedWorkout.scheduled_date <= sunday,
            )
            .order_by(PlannedWorkout.scheduled_date, PlannedWorkout.created_at, PlannedWorkout.id)
        )
    )
    if not rows:
        raise HTTPException(404, "No planned workouts in this week")

    buf = io.BytesIO()
    exported = 0
    skipped: list[str] = []
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for idx, row in enumerate(rows, start=1):
            try:
                resp = export_response(
                    db, owner, plan.id, row.id, fmt, device, acknowledge_warnings, locale
                )
            except HTTPException:
                skipped.append(f"{row.scheduled_date.isoformat()} {row.name} ({row.sport})")
                continue
            filename = f"{row.scheduled_date.isoformat()}-{idx:02d}-{row.sport}.{fmt}"
            zf.writestr(filename, bytes(resp.body))
            exported += 1
        if skipped:
            header = (
                "Пропущенные тренировки (несовместимы с выбранным форматом):\n"
                if locale == "ru"
                else "Skipped workouts (incompatible with the selected format):\n"
            )
            zf.writestr("SKIPPED.txt", header + "\n".join(skipped) + "\n")

    if exported == 0:
        raise HTTPException(422, "No workouts in this week can be exported in this format")

    zip_name = f"week-{monday.isoformat()}-{fmt}.zip"
    return Response(
        content=buf.getvalue(),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{zip_name}"',
            "Cache-Control": "no-store",
        },
    )


@router.get("/athletes")
def athletes(actor: Actor, db: DB):
    rows = db.execute(
        select(User.id, User.email, CoachAthleteLink.role)
        .join(CoachAthleteLink, CoachAthleteLink.athlete_id == User.id)
        .where(CoachAthleteLink.coach_id == actor)
        .order_by(User.email, User.id)
    )
    return [{"id": row.id, "label": row.email or str(row.id), "role": row.role} for row in rows]


@router.get("/week")
def week(
    request: Request,
    actor: Actor,
    db: DB,
    day: Annotated[date, Query(alias="date")],
    timezone: str = "UTC",
    athlete_id: UUID | None = None,
    plan_id: UUID | None = None,
    include_compliance: bool = False,
):
    owner = athlete_id or actor
    role = calendar_role(db, actor, owner)
    try:
        zone = ZoneInfo(timezone)
        monday = day - timedelta(days=day.weekday())
        next_monday = monday + timedelta(days=7)
        sunday = next_monday - timedelta(days=1)
    except (ZoneInfoNotFoundError, ValueError, OverflowError):
        raise HTTPException(422, "Invalid calendar date or time zone") from None

    plans = select(MacroCycle).where(MacroCycle.owner_id == owner)
    if plan_id:
        plan = db.scalar(plans.where(MacroCycle.id == plan_id))
        if plan is None:
            raise HTTPException(404, "Unknown plan")
    else:
        plan = db.scalar(
            plans.where(
                MacroCycle.start_date <= day,
                MacroCycle.end_date >= day,
            )
            .order_by(MacroCycle.start_date.desc(), MacroCycle.created_at.desc())
            .limit(1)
        )

    planned: dict[date, list[dict]] = {}
    blocks: list[dict] = []
    sessions: list[PlannedWorkout] = []
    choices: dict[UUID, WorkoutMatch] = {}
    if plan:
        workouts = plan_query(owner, monday, sunday, include_skipped=True)
        if role in DISCIPLINES:
            workouts = workouts.where(PlannedWorkout.sport == role)
        # Match across overlapping seasons, then expose only the requested season.
        workouts = workouts.order_by(PlannedWorkout.scheduled_date, PlannedWorkout.id)
        sessions = list(db.scalars(workouts))
        choices = load_choices(db, owner, sessions)
        for w in sessions:
            if w.plan_id != plan.id:
                continue
            choice = choices.get(w.id)
            editable = role == "owner" and actor not in DEMO_IDS and w.status != "skipped"
            planned.setdefault(w.scheduled_date, []).append(
                {
                    "id": w.id,
                    "name": w.name,
                    "sport": w.sport,
                    "duration_sec": w.duration_sec,
                    "status": w.status,
                    "version": w.updated_at,
                    "dsl": w.workout_dsl,
                    **({"choice": {
                        "revision": choice.revision if choice else None,
                        "mode": choice.mode if choice else "auto",
                        "sport": DISCIPLINES[w.sport],
                    }} if editable and w.sport in DISCIPLINES else {}),
                }
            )
        for b in db.scalars(
            select(MesoBlock)
            .where(
                MesoBlock.owner_id == owner,
                MesoBlock.plan_id == plan.id,
                MesoBlock.start_date < next_monday,
                MesoBlock.end_date >= monday,
            )
            .order_by(MesoBlock.position)
        ):
            blocks.append({"name": b.name, "start": b.start_date, "end": b.end_date})

    query = activity_query(owner, monday, sunday, zone)
    if role != "owner":
        query = query.where(Activity.auto_share_blocked.is_(False))
    if role in DISCIPLINES:
        query = query.where(Activity.sport == DISCIPLINES[role])
    actual: dict[date, list[dict]] = {}
    activities = db.scalars(query.order_by(Activity.start_at, Activity.id)).all()
    overrides = match_overrides(choices)
    matches = match_workouts(sessions, activities, zone, overrides)
    session_by_id = {w.id: w for w in sessions}
    activity_by_id = {a.id: a for a in activities}
    compliance_by_workout: dict[UUID, dict] = {}
    if include_compliance:
        for w_row in planned.get(day, []):
            w_id = w_row["id"]
            a_id = matches.get(w_id)
            if a_id is not None and w_id in session_by_id and a_id in activity_by_id:
                compliance_by_workout[w_id] = workout_compliance.evaluate_session_compliance(
                    db, session_by_id[w_id], activity_by_id[a_id]
                )
    for a in activities:
        if a.start_at is not None:
            actual.setdefault(a.start_at.astimezone(zone).date(), []).append(
                {
                    "id": a.id,
                    "name": a.name,
                    "sport": a.sport,
                    "duration_sec": a.duration_sec,
                    "distance_m": a.distance_m,
                    **({"time": a.start_at.astimezone(zone).strftime("%H:%M")}
                       if role == "owner" else {}),
                }
            )
    settings = request.app.state.settings
    garmin = titles_by_day(
        db, settings.garmin_personal_enabled_for(actor), actor, owner, monday, sunday,
        local=lambda: (
            (day, row["name"]) for day, rows in planned.items()
            for row in rows if row["status"] != "skipped"
        ),
    )
    dates = [monday + timedelta(days=n) for n in range(7)]
    return {
        "plan": {
            "id": plan.id,
            "name": plan.name,
            "start": plan.start_date,
            "end": plan.end_date,
            "experience": plan.experience,
            "goal": plan.goal,
        } if plan else None,
        "role": role,
        "owner": owner,
        "blocks": blocks,
        "days": [
            {
                "date": d,
                "planned": planned.get(d, []),
                "garmin_events": garmin.get(d, []),
                "actual": actual.get(d, []),
                "matches": [
                    {
                        "workout_id": w["id"],
                        "activity_id": matches[w["id"]],
                        **({"manual": True} if w["id"] in overrides else {}),
                        **(
                            {"compliance": compliance_by_workout[w["id"]]}
                            if w["id"] in compliance_by_workout
                            else {}
                        ),
                    }
                    for w in planned.get(d, []) if w["id"] in matches
                ],
            }
            for d in dates
        ],
    }


class Change(BaseModel):
    version: AwareDatetime
    scheduled_date: date | None = Field(default=None, alias="date")
    dsl: str | None = Field(default=None, min_length=1, max_length=4000)
    name: str | None = Field(default=None, min_length=1, max_length=120)
    skip: bool = False


class Undo(BaseModel):
    snapshot_id: UUID


def _editable(db: Session, actor: UUID, owner: UUID, plan: UUID, workout: UUID) -> PlannedWorkout:
    role = calendar_role(db, actor, owner)
    planning.lock_athlete(db, owner)
    row = planning.get_workout(db, owner, plan, workout)
    if row is None:
        raise HTTPException(404, "Unknown session")
    if role not in ("owner", "head", row.sport):
        raise HTTPException(403, "No editing grant for this discipline")
    return row


_BASE = "/{owner}/plans/{plan}/workouts/{workout}"


class MatchChange(BaseModel):
    version: AwareDatetime
    revision: UUID | None
    timezone: str
    mode: Literal["manual", "unlinked", "auto"]
    activity_id: UUID | None = None


@router.put(_BASE + "/match", status_code=204)
def set_match(
    owner: UUID, plan: UUID, workout: UUID, body: MatchChange, actor: Actor, db: DB,
):
    if actor != owner:
        raise HTTPException(403, "Only the athlete can choose an activity")
    row = _editable(db, actor, owner, plan, workout)
    choice = db.get(WorkoutMatch, workout)
    if row.updated_at != body.version or (choice.revision if choice else None) != body.revision:
        raise HTTPException(409, "Stale calendar choice")
    try:
        zone = ZoneInfo(body.timezone)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(422, "Invalid time zone") from None
    if (body.mode == "manual") != (body.activity_id is not None):
        raise HTTPException(422, "Invalid match choice")
    if body.activity_id is not None:
        activity = db.scalar(select(Activity).where(
            Activity.owner_id == owner, Activity.id == body.activity_id
        ).with_for_update())
        if activity is None or not compatible(row, activity, zone):
            raise HTTPException(422, "Incompatible activity")
        occupied = db.scalar(select(WorkoutMatch).where(
            WorkoutMatch.owner_id == owner, WorkoutMatch.activity_id == activity.id,
            WorkoutMatch.workout_id != workout,
        ))
        if occupied:
            # A different viewing zone must not invalidate another manual choice.
            other = db.get(PlannedWorkout, occupied.workout_id)
            if other and compatible(other, activity, ZoneInfo(occupied.timezone)):
                raise HTTPException(409, "Activity already linked")
            occupied.mode, occupied.activity_id, occupied.revision = "auto", None, uuid4()
            db.flush()
    if not choice:
        choice = WorkoutMatch(owner_id=owner, workout_id=workout)
        db.add(choice)
    choice.mode, choice.activity_id = body.mode, body.activity_id
    choice.timezone, choice.revision = body.timezone, uuid4()


def _exportable(
    db: Session, actor: UUID, owner: UUID, plan: UUID, workout: UUID, version: datetime
) -> PlannedWorkout:
    row = _editable(db, actor, owner, plan, workout)
    if row.updated_at != version or row.status != "planned":
        raise HTTPException(409, "Calendar has changed")
    return row


@router.get(_BASE + "/device")
def session_device(
    owner: UUID, plan: UUID, workout: UUID, version: AwareDatetime,
    actor: Actor, db: DB, device: Device = "garmin", locale: Locale = "ru",
):
    row = _exportable(db, actor, owner, plan, workout, version)
    thresholds = planning.thresholds_on(db, owner, row.scheduled_date)
    try:
        parsed = workout_dsl.parse_workout(row.workout_dsl, row.sport, thresholds)
        report = device_compatibility.check_workout(parsed, device)
    except ValueError:
        raise HTTPException(422, "Invalid workout") from None
    return {"compatibility": report.for_locale(locale)}


@router.post(_BASE + "/device/export")
def session_export(
    owner: UUID, plan: UUID, workout: UUID, version: AwareDatetime, actor: Actor, db: DB,
    fmt: Annotated[ExportFormat, Query(alias="format")], device: Device = "garmin",
    acknowledge_warnings: bool = False, locale: Locale = "ru",
) -> Response:
    _exportable(db, actor, owner, plan, workout, version)
    return export_response(db, owner, plan, workout, fmt, device, acknowledge_warnings, locale)


def _resolve_intervals_credential(
    db: Session, request: Request, owner: UUID, supplied: SecretStr | None
) -> intervals_connection.Credential:
    return intervals_connection.resolve(
        db,
        request.app.state.settings,
        owner,
        supplied.get_secret_value() if supplied is not None else None,
    )


def _record_delivery(
    db: Session,
    owner: UUID,
    workout: PlannedWorkout,
    *,
    status: str,
    event_id: int | None = None,
    error_message: str | None = None,
) -> None:
    row = db.get(IntervalsWorkoutDelivery, workout.id)
    if row is None:
        row = IntervalsWorkoutDelivery(
            workout_id=workout.id,
            owner_id=owner,
            event_id=event_id,
            delivered_version=workout.updated_at if status == "sent" else None,
            status=status,
            error_message=(error_message[:255] if error_message else None),
        )
        db.add(row)
    else:
        row.event_id = event_id
        row.delivered_version = workout.updated_at if status == "sent" else row.delivered_version
        row.status = status
        row.error_message = error_message[:255] if error_message else None
    db.flush()


class IntervalsDelivery(BaseModel):
    api_key: SecretStr | None = Field(default=None, max_length=512)


@router.post("/week/intervals")
def deliver_week_to_intervals(
    request: Request,
    actor: Actor,
    db: DB,
    day: Annotated[date, Query(alias="date")],
    timezone: str = "UTC",
    plan_id: UUID | None = None,
    acknowledge_warnings: bool = True,
    locale: Locale = "ru",
    body: IntervalsDelivery | None = None,
) -> dict[str, int]:
    """Push all compatible planned workouts in the selected week to Intervals.icu."""
    try:
        ZoneInfo(timezone)
        monday = day - timedelta(days=day.weekday())
        sunday = monday + timedelta(days=6)
    except (ZoneInfoNotFoundError, ValueError, OverflowError):
        raise HTTPException(422, "Invalid calendar date or time zone") from None

    credential = _resolve_intervals_credential(
        db, request, actor, body.api_key if body is not None else None
    )

    plans = select(MacroCycle).where(MacroCycle.owner_id == actor)
    if plan_id:
        plan = db.scalar(plans.where(MacroCycle.id == plan_id))
    else:
        plan = db.scalar(
            plans.where(MacroCycle.start_date <= sunday, MacroCycle.end_date >= monday)
            .order_by(MacroCycle.start_date.desc())
        )
    if plan is None:
        raise HTTPException(404, "Plan not found")

    rows = list(
        db.scalars(
            select(PlannedWorkout)
            .where(
                PlannedWorkout.owner_id == actor,
                PlannedWorkout.plan_id == plan.id,
                PlannedWorkout.status == "planned",
                PlannedWorkout.scheduled_date >= monday,
                PlannedWorkout.scheduled_date <= sunday,
            )
            .order_by(PlannedWorkout.scheduled_date, PlannedWorkout.created_at, PlannedWorkout.id)
        )
    )
    if not rows:
        raise HTTPException(404, "No planned workouts in this week")

    events: list[dict[str, object]] = []
    by_ref: dict[str, PlannedWorkout] = {}
    skipped = 0
    for row in rows:
        try:
            fit = export_response(
                db, actor, plan.id, row.id, "fit", "garmin", acknowledge_warnings, locale
            )
        except HTTPException:
            skipped += 1
            continue
        ref = intervals_bridge.EVENT_PREFIX + str(row.id)
        by_ref[ref] = row
        events.append(
            {
                "category": "WORKOUT",
                "external_id": ref,
                "name": row.name,
                "start_date_local": row.scheduled_date.isoformat() + "T00:00:00",
                "filename": str(row.id) + ".fit",
                "file_contents_base64": base64.b64encode(bytes(fit.body)).decode("ascii"),
            }
        )

    if not events:
        raise HTTPException(422, "No workouts in this week can be exported as Garmin FIT")

    try:
        with httpx.Client(timeout=25, transport=request.app.state.intervals_transport) as client:
            result = client.post(
                intervals_bridge.INTERVALS_BASE + "/api/v1/athlete/0/events/bulk",
                params={"upsert": "true"},
                **credential.request_kwargs(),
                json=events,
            )
            if result.status_code in (401, 403):
                for row in by_ref.values():
                    _record_delivery(
                        db, actor, row, status="error", error_message="API key rejected"
                    )
                raise HTTPException(403, "Intervals.icu rejected the API key")
            result.raise_for_status()
            receipts = result.json()
            if not isinstance(receipts, list):
                raise ValueError
    except HTTPException:
        raise
    except (httpx.HTTPError, ValueError, TypeError):
        for row in by_ref.values():
            _record_delivery(
                db, actor, row, status="error", error_message="Delivery failed"
            )
        raise HTTPException(502, "Could not confirm delivery to Intervals.icu") from None

    sent = 0
    for receipt in receipts:
        if not isinstance(receipt, dict):
            continue
        ref = receipt.get("external_id")
        event_id = receipt.get("id")
        workout = by_ref.get(str(ref))
        if workout is not None and type(event_id) is int:
            _record_delivery(db, actor, workout, status="sent", event_id=event_id)
            sent += 1
    failed = len(by_ref) - sent
    return {"sent": sent, "skipped": skipped, "failed": failed, "total": len(rows)}


@router.post("/week/garmin")
def deliver_week_to_garmin(
    request: Request,
    actor: Actor,
    db: DB,
    day: Annotated[date, Query(alias="date")],
    timezone: str = "UTC",
    plan_id: UUID | None = None,
    acknowledge_warnings: bool = True,
    locale: Locale = "ru",
) -> dict[str, int]:
    """Push all compatible planned workouts in the selected week directly to Garmin Connect."""
    try:
        ZoneInfo(timezone)
        monday = day - timedelta(days=day.weekday())
        sunday = monday + timedelta(days=6)
    except (ZoneInfoNotFoundError, ValueError, OverflowError):
        raise HTTPException(422, "Invalid calendar date or time zone") from None

    plans = select(MacroCycle).where(MacroCycle.owner_id == actor)
    if plan_id:
        plan = db.scalar(plans.where(MacroCycle.id == plan_id))
    else:
        plan = db.scalar(
            plans.where(MacroCycle.start_date <= sunday, MacroCycle.end_date >= monday)
            .order_by(MacroCycle.start_date.desc())
        )
    if plan is None:
        raise HTTPException(404, "Plan not found")

    rows = list(
        db.scalars(
            select(PlannedWorkout)
            .where(
                PlannedWorkout.owner_id == actor,
                PlannedWorkout.plan_id == plan.id,
                PlannedWorkout.status == "planned",
                PlannedWorkout.scheduled_date >= monday,
                PlannedWorkout.scheduled_date <= sunday,
            )
            .order_by(PlannedWorkout.scheduled_date, PlannedWorkout.created_at, PlannedWorkout.id)
        )
    )
    if not rows:
        raise HTTPException(404, "No planned workouts in this week")

    client = garmin_delivery.load_client(request, db, actor)
    sent = skipped = failed = 0
    for row in rows:
        thresholds = planning.thresholds_on(db, actor, row.scheduled_date)
        try:
            parsed = workout_dsl.parse_workout(row.workout_dsl, row.sport, thresholds)
            report = device_compatibility.check_workout(parsed, "garmin")
            if not report.compatible or (report.warnings and not acknowledge_warnings):
                skipped += 1
                continue
            payload = garmin_connect_workout.build_garmin_workout(row.name, parsed)
        except (workout_dsl.WorkoutDslError, ValueError):
            skipped += 1
            continue
        try:
            garmin_delivery.deliver_workout(
                request, db, actor, row, payload, client=client
            )
            sent += 1
        except HTTPException as exc:
            if exc.status_code in (409, 429):
                raise
            failed += 1
    return {
        "sent": sent,
        "skipped": skipped,
        "failed": failed,
        "total": len(rows),
    }


@router.post(_BASE + "/device/garmin")
def deliver_to_garmin(
    owner: UUID,
    plan: UUID,
    workout: UUID,
    version: AwareDatetime,
    request: Request,
    actor: Actor,
    db: DB,
    acknowledge_warnings: bool = False,
    locale: Locale = "ru",
) -> dict[str, object]:
    if actor != owner:
        raise HTTPException(403, "Only the athlete can send to their device")
    row = _exportable(db, actor, owner, plan, workout, version)
    thresholds = planning.thresholds_on(db, owner, row.scheduled_date)
    try:
        parsed = workout_dsl.parse_workout(row.workout_dsl, row.sport, thresholds)
        report = device_compatibility.check_workout(parsed, "garmin")
    except ValueError:
        raise HTTPException(422, "Invalid workout") from None
    if not report.compatible or (report.warnings and not acknowledge_warnings):
        raise HTTPException(
            409,
            detail={
                "message": (
                    "Device compatibility warning"
                    if report.compatible
                    else "Device incompatible"
                ),
                "requires_acknowledgement": report.compatible,
                "compatibility": report.for_locale(locale),
            },
        )
    try:
        payload = garmin_connect_workout.build_garmin_workout(row.name, parsed)
    except ValueError:
        raise HTTPException(422, "Invalid planning input") from None
    return garmin_delivery.deliver_workout(request, db, owner, row, payload)


@router.post(_BASE + "/device/intervals")
def deliver_to_intervals(
    owner: UUID,
    plan: UUID,
    workout: UUID,
    version: AwareDatetime,
    request: Request,
    actor: Actor,
    db: DB,
    body: IntervalsDelivery | None = None,
    acknowledge_warnings: bool = False,
    locale: Locale = "ru",
) -> dict[str, int]:
    if actor != owner:
        raise HTTPException(403, "Only the athlete can send to their device")
    row = _exportable(db, actor, owner, plan, workout, version)
    credential = _resolve_intervals_credential(
        db, request, owner, body.api_key if body is not None else None
    )
    fit = export_response(db, owner, plan, workout, "fit", "garmin", acknowledge_warnings, locale)
    ref = intervals_bridge.EVENT_PREFIX + str(workout)
    event = {
        "category": "WORKOUT", "external_id": ref, "name": row.name,
        "start_date_local": row.scheduled_date.isoformat() + "T00:00:00",
        "filename": str(workout) + ".fit",
        "file_contents_base64": base64.b64encode(bytes(fit.body)).decode("ascii"),
    }
    try:
        with httpx.Client(timeout=20, transport=request.app.state.intervals_transport) as client:
            result = client.post(
                intervals_bridge.INTERVALS_BASE + "/api/v1/athlete/0/events/bulk",
                params={"upsert": "true"},
                **credential.request_kwargs(),
                json=[event],
            )
            if result.status_code in (401, 403):
                _record_delivery(
                    db, owner, row, status="error", error_message="API key rejected"
                )
                raise HTTPException(403, "Intervals.icu rejected the API key")
            result.raise_for_status()
            receipt, = result.json()
            if receipt["external_id"] != ref or type(receipt["id"]) is not int:
                raise ValueError
            _record_delivery(db, owner, row, status="sent", event_id=receipt["id"])
            return {"event_id": receipt["id"]}
    except HTTPException:
        raise
    except (httpx.HTTPError, ValueError, TypeError, KeyError):
        _record_delivery(db, owner, row, status="error", error_message="Delivery failed")
        raise HTTPException(502, "Could not confirm delivery to Intervals.icu") from None


class SessionMessage(BaseModel):
    id: UUID
    body: str = Field(min_length=1, max_length=2000)


@router.get(_BASE + "/feedback")
def session_feedback(owner: UUID, plan: UUID, workout: UUID, actor: Actor, db: DB):
    _editable(db, actor, owner, plan, workout)
    rows = db.execute(text("""
        SELECT id, body, created_at,
               CASE WHEN sender_id = owner_id THEN 'athlete' ELSE 'coach' END AS role
        FROM plan_workout_feedback
        WHERE plan_id = :plan AND owner_id = :owner AND workout_id = :workout
        ORDER BY created_at, sender_id, id
    """), {"plan": plan, "owner": owner, "workout": workout})
    return {"messages": rows.mappings().all()}


@router.post(_BASE + "/feedback", status_code=204)
def post_session_feedback(
    owner: UUID, plan: UUID, workout: UUID, body: SessionMessage, actor: Actor, db: DB,
) -> Response:
    _editable(db, actor, owner, plan, workout)
    message = body.body.strip()
    if not message:
        raise HTTPException(422, "Empty comment")
    saved = db.scalar(text("""
        INSERT INTO plan_workout_feedback(plan_id, owner_id, workout_id, sender_id, id, body)
        VALUES (:plan, :owner, :workout, :actor, :id, :message)
        ON CONFLICT (workout_id, sender_id, id) DO UPDATE SET body = EXCLUDED.body
        WHERE plan_workout_feedback.body = EXCLUDED.body RETURNING id
    """), {"plan": plan, "owner": owner, "workout": workout, "actor": actor,
           "id": body.id, "message": message})
    if saved is None:
        raise HTTPException(409, "Message already sent with other text")
    return Response(status_code=204)


@router.delete(_BASE)
def remove_session(
    owner: UUID, plan: UUID, workout: UUID, version: AwareDatetime,
    request: Request, actor: Actor, db: DB,
):
    row = _exportable(db, actor, owner, plan, workout, version)
    before = garmin_delivery.capture_plan(request, db, owner, plan)
    result = {"snapshot_id": planning.remove_session(db, row)}
    garmin_delivery.sync_plan_changes(request, db, owner, plan, before)
    return result


@router.post(_BASE + "/undo")
def undo_edit(
    owner: UUID, plan: UUID, workout: UUID, body: Undo,
    request: Request, actor: Actor, db: DB,
):
    role = _entry_role(db, actor, owner, plan)
    last = planning.latest_snapshot(db, owner, plan)
    if last is not None and last.payload.get("removed_workout_id") == str(workout):
        if role not in ("owner", "head", last.payload.get("removed_sport")):
            raise HTTPException(403, "No editing grant for this discipline")
        if planning.get_workout(db, owner, plan, workout) is not None:
            raise HTTPException(409, "Calendar has changed")
    else:
        _editable(db, actor, owner, plan, workout)
        if last is None or last.payload.get("edited_workout_id") != str(workout):
            raise HTTPException(409, "Calendar has changed")
    if last.id != body.snapshot_id:
        raise HTTPException(409, "Calendar has changed")
    before = garmin_delivery.capture_plan(request, db, owner, plan)
    result = planning.undo(db, owner, plan)
    garmin_delivery.sync_plan_changes(request, db, owner, plan, before)
    return result


@router.post(_BASE + "/{mode}")
def edit(
    owner: UUID,
    plan: UUID,
    workout: UUID,
    mode: Literal["preview", "apply"],
    body: Change,
    request: Request,
    actor: Actor,
    db: DB,
):
    row = _editable(db, actor, owner, plan, workout)
    if row.status != "planned" or row.updated_at != body.version:
        raise HTTPException(409, "Calendar has changed")
    if body.skip and (
        body.scheduled_date is not None or body.dsl is not None or body.name is not None
    ):
        raise HTTPException(422, "Choose one change")
    before = (
        garmin_delivery.capture_plan(request, db, owner, plan)
        if mode == "apply" else None
    )
    try:
        result = planning.change_session(
            db,
            row,
            day=body.scheduled_date,
            dsl=body.dsl,
            name=body.name,
            skip=body.skip,
            apply=mode == "apply",
        )
    except planning.GuardrailBlocked:
        raise HTTPException(409, "Change exceeds weekly load guardrail") from None
    except ValueError:
        raise HTTPException(422, "Invalid workout change") from None
    garmin_delivery.sync_plan_changes(request, db, owner, plan, before)
    return result


@router.get("/sessions")
def own_sessions(actor: Actor, db: DB, day: Annotated[date, Query(alias="date")]):
    workouts = db.scalars(
        morning_query(actor, day)
        .order_by(PlannedWorkout.created_at, PlannedWorkout.id)
    )
    return [
        {
            "id": w.id,
            "owner": actor,
            "plan_id": w.plan_id,
            "name": w.name,
            "dsl": w.workout_dsl,
            "sport": w.sport,
            "version": w.updated_at,
        }
        for w in workouts
    ]


class Template(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    sport: Sport
    dsl: str = Field(min_length=1, max_length=4000)


class NewEntry(Template):
    scheduled_date: date = Field(alias="date")


class CopyEntry(BaseModel):
    source: UUID
    version: AwareDatetime
    scheduled_date: date = Field(alias="date")


class ScheduleEntries(BaseModel):
    request_id: UUID
    entries: list[NewEntry | CopyEntry] = Field(min_length=1, max_length=200)


@router.get("/templates")
def my_templates(actor: Actor, db: DB):
    return db.execute(text(
        "SELECT id, name, sport, dsl FROM calendar_templates WHERE owner_id=:actor "
        "ORDER BY name, id"
    ), {"actor": actor}).mappings().all()


@router.post("/templates", status_code=201)
def save_template(body: Template, actor: Actor, db: DB):
    try:
        workout_dsl.parse_workout(body.dsl, body.sport)
    except ValueError as exc:
        raise HTTPException(422, "Invalid template") from exc
    planning.lock_athlete(db, actor)
    params = {**body.model_dump(), "actor": actor}
    existing = db.scalar(text("""
        SELECT id FROM calendar_templates
        WHERE owner_id=:actor AND name=:name AND sport=:sport AND dsl=:dsl
    """), params)
    if existing is None:
        existing = db.scalar(text("""
            INSERT INTO calendar_templates(owner_id, name, sport, dsl)
            VALUES (:actor, :name, :sport, :dsl) RETURNING id
        """), params)
    return {"id": existing, **body.model_dump()}


_ENTRIES = "/{owner}/plans/{plan}/entries"


def _entry_role(db: Session, actor: UUID, owner: UUID, plan: UUID) -> str:
    role = calendar_role(db, actor, owner)
    if role not in ("owner", "head", *DISCIPLINES):
        raise HTTPException(403, "No editing grant")
    planning.lock_athlete(db, owner)
    if planning.get_plan(db, owner, plan) is None:
        raise HTTPException(404, "Unknown plan")
    return role


@router.post(_ENTRIES, status_code=201)
def schedule_entries(
    owner: UUID, plan: UUID, body: ScheduleEntries,
    request: Request, actor: Actor, db: DB,
):
    role = _entry_role(db, actor, owner, plan)
    digest = hashlib.sha256(body.model_dump_json().encode()).hexdigest()
    params = {"owner": owner, "plan": plan, "actor": actor, "request": body.request_id}
    receipt = db.execute(text("""
        SELECT digest, undone, inserted FROM calendar_insertions
        WHERE owner_id=:owner AND plan_id=:plan AND actor_id=:actor AND request_id=:request
    """), params).mappings().first()
    if receipt:
        if receipt["undone"] or receipt["digest"] != digest:
            raise HTTPException(409, "Calendar has changed")
        if role not in ("owner", "head") and any(r["sport"] != role for r in receipt["inserted"]):
            raise HTTPException(403, "No editing grant for this discipline")
        return {"snapshot_id": body.request_id}
    before = garmin_delivery.capture_plan(request, db, owner, plan)
    inserted = []
    for entry in body.entries:
        if isinstance(entry, CopyEntry):
            source = _exportable(db, actor, owner, plan, entry.source, entry.version)
            name, sport, dsl = source.name, source.sport, source.workout_dsl
        else:
            name, sport, dsl = entry.name, entry.sport, entry.dsl
        if role not in ("owner", "head", sport):
            raise HTTPException(403, "No editing grant for this discipline")
        try:
            row = planning.add_workout(
                db, owner, plan, scheduled_date=entry.scheduled_date,
                sport=sport, name=name, workout_dsl_text=dsl,
            )
        except planning.GuardrailBlocked as exc:
            raise HTTPException(409, "Change exceeds weekly load guardrail") from exc
        except ValueError as exc:
            raise HTTPException(422, "Invalid workout or date") from exc
        inserted.append({"id": str(row.id), "sport": sport, "version": row.updated_at.isoformat()})
    db.execute(text("""
        INSERT INTO calendar_insertions(owner_id,plan_id,actor_id,request_id,digest,inserted)
        VALUES (:owner,:plan,:actor,:request,:digest,CAST(:inserted AS jsonb))
    """), {**params, "digest": digest, "inserted": json.dumps(inserted)})
    garmin_delivery.sync_plan_changes(request, db, owner, plan, before)
    return {"snapshot_id": body.request_id}


@router.post(_ENTRIES + "/{request_id}/undo")
def undo_entries(
    owner: UUID, plan: UUID, request_id: UUID,
    request: Request, actor: Actor, db: DB,
):
    _entry_role(db, actor, owner, plan)
    rows = db.execute(text("""
        SELECT actor_id, inserted, undone FROM calendar_insertions
        WHERE owner_id=:owner AND plan_id=:plan AND request_id=:request
        AND (actor_id=:actor OR owner_id=:actor)
    """), {"owner": owner, "plan": plan, "request": request_id, "actor": actor}).mappings().all()
    if len(rows) != 1:
        raise HTTPException(404, "Unknown calendar operation")
    receipt = rows[0]
    before = None
    if not receipt["undone"]:
        before = garmin_delivery.capture_plan(request, db, owner, plan)
        for item in receipt["inserted"]:
            row = planning.get_workout(db, owner, plan, UUID(item["id"]))
            if row is None or row.status != "planned" or row.updated_at != datetime.fromisoformat(
                item["version"]
            ):
                raise HTTPException(409, "Calendar has changed")
            _editable(db, actor, owner, plan, row.id)
            db.delete(row)
        db.execute(text("""
            UPDATE calendar_insertions SET undone=true
            WHERE owner_id=:owner AND plan_id=:plan AND actor_id=:actor AND request_id=:request
        """), {"owner": owner, "plan": plan, "actor": receipt["actor_id"], "request": request_id})
    garmin_delivery.sync_plan_changes(request, db, owner, plan, before)
    return {"restored": len(receipt["inserted"])}


def _current_zone(body: availability.Availability):
    try:
        zone = ZoneInfo(body.timezone)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(422, "Invalid time zone") from None
    if datetime.now(zone).date() != body.day:
        raise HTTPException(409, "stale_date")
    return zone


@router.post("/availability/preview")
def preview_availability(body: availability.Availability, actor: Actor, db: DB):
    zone = _current_zone(body)
    try:
        return availability.preview(db, actor, body, zone)
    except planning.GuardrailBlocked as exc:
        raise HTTPException(409, [v.code for v in exc.violations]) from None
    except workout_dsl.WorkoutDslError:
        raise HTTPException(409, "invalid_workout_dsl") from None


@router.get("/availability/{request_id}")
def availability_result(request_id: UUID, actor: Actor, db: DB):
    row = availability.receipt(db, actor, request_id)
    if row is None:
        raise HTTPException(404, "Unknown availability decision")
    return availability.result(row)


def _lock_availability(db: Session, actor: UUID):
    # Intervals can import activities and then calendar events in one transaction.
    ingestion.lock_owner(db, actor)
    planning.lock_athlete(db, actor)


@router.post("/availability/apply")
def apply_availability(
    body: availability.Confirmation, request: Request, actor: Actor, db: DB
):
    if not body.confirmed:
        raise HTTPException(422, "confirmation_required")
    _lock_availability(db, actor)
    prior = availability.receipt(db, actor, body.request_id)
    if prior:
        if prior.payload["request"] != body.model_dump(mode="json", by_alias=True):
            raise HTTPException(409, "request_id_reused")
        return availability.result(prior)
    zone = _current_zone(body)
    before = garmin_delivery.capture_plan(request, db, actor, body.plan_id)
    try:
        result = availability.apply(db, actor, body, zone)
    except HTTPException as exc:
        if exc.status_code != 404:
            raise
        raise HTTPException(409, "stale_preview") from None
    except (planning.GuardrailBlocked, workout_dsl.WorkoutDslError):
        raise HTTPException(409, "stale_preview") from None
    garmin_delivery.sync_plan_changes(request, db, actor, body.plan_id, before)
    return result


@router.post("/availability/{request_id}/undo")
def undo_availability(
    request_id: UUID, request: Request, actor: Actor, db: DB
):
    _lock_availability(db, actor)
    row = availability.receipt(db, actor, request_id)
    if row is None:
        raise HTTPException(404, "Unknown availability decision")
    if row.payload["undone"]:
        return availability.result(row)
    body = availability.Confirmation.model_validate(row.payload["request"]).selection()
    zone = _current_zone(body)
    before = garmin_delivery.capture_plan(request, db, actor, body.plan_id)
    try:
        result = availability.undo(db, actor, row, body, zone)
    except (planning.GuardrailBlocked, workout_dsl.WorkoutDslError):
        raise HTTPException(409, "calendar_changed") from None
    garmin_delivery.sync_plan_changes(request, db, actor, body.plan_id, before)
    return result
