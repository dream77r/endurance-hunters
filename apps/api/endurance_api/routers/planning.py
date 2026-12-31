"""HTTP routes for planning, threshold versions, device previews and methodology.

Public catalog routes carry no personal data.  Every planning route requires a
bearer session, filters by ``owner_id`` and answers ``404`` for a foreign plan.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Annotated, Any, Literal
from urllib.parse import quote
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.services import (
    device_compatibility,
    garmin_delivery,
    guardrails,
    methodology_catalog,
    season_presets,
    workout_dsl,
)
from endurance_api.services import planning as service
from endurance_api.services.methodology_catalog import (
    Experience,
    Goal,
    IntensityDistribution,
    Locale,
    SeasonStructure,
    WorkoutFocus,
)

router = APIRouter()

Sport = Literal["running", "cycling", "swimming", "strength"]
ExportFormat = Literal["fit", "zwo", "erg", "mrc", "ics"]
Device = Literal["garmin", "wahoo", "coros", "suunto", "apple_watch"]
Metric = Literal[
    "ftp_watts",
    "threshold_hr_bpm",
    "max_hr_bpm",
    "running_threshold_hr_bpm",
    "running_max_hr_bpm",
    "cycling_threshold_hr_bpm",
    "cycling_max_hr_bpm",
    "swimming_threshold_hr_bpm",
    "swimming_max_hr_bpm",
    "css_mps",
    "threshold_pace_sec_km",
    "running_cp_watts",
    "cycling_cp_watts",
    "tte_sec",
    "weight_kg",
]

class PlanIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    goal: Goal
    experience: Experience
    season_structure: SeasonStructure
    intensity_distribution: IntensityDistribution
    workout_focus: WorkoutFocus
    start_date: date
    end_date: date


class PlanPatchIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    experience: Experience


class PresetPlanIn(BaseModel):
    preset_slug: str = Field(min_length=1, max_length=64)
    start_date: date
    name: str | None = Field(default=None, min_length=1, max_length=120)


class WorkoutIn(BaseModel):
    scheduled_date: date
    sport: Sport
    name: str = Field(min_length=1, max_length=120)
    workout_dsl: str = Field(min_length=1, max_length=4000)
    override: bool = False
    override_reason: str | None = Field(default=None, max_length=280)


class ShiftIn(BaseModel):
    weeks: int = Field(ge=1, le=12)
    override: bool = False
    override_reason: str | None = Field(default=None, max_length=280)


class ThresholdIn(BaseModel):
    metric: Metric
    value: float = Field(gt=0, le=100000)
    effective_from: date
    recalculate_future: bool = True
    source: Literal["manual", "confirmed_estimate"] | None = None
    basis: str | None = Field(default=None, max_length=200)
    upsert: bool = False


class DevicePreviewIn(BaseModel):
    sport: Sport
    workout_dsl: str = Field(min_length=1, max_length=4000)
    device: Device
    threshold_date: date | None = None


class GuardrailCheckIn(BaseModel):
    experience: Experience
    season_structure: SeasonStructure
    intensity_distribution: IntensityDistribution
    previous_week_minutes: float | None = Field(default=None, ge=0, le=100000)
    current_week_minutes: float | None = Field(default=None, ge=0, le=100000)
    override: bool = False
    override_reason: str | None = Field(default=None, max_length=280)


def _guardrail_response(
    violations: list[guardrails.Violation], locale: Locale
) -> dict[str, object]:
    return {
        "message": "Guardrail blocked",
        "violations": [violation.for_locale(locale) for violation in violations],
    }


def _blocked(
    violations: list[guardrails.Violation], locale: Locale
) -> HTTPException:
    return HTTPException(status_code=409, detail=_guardrail_response(violations, locale))


def _plan_or_404(db: Session, owner: UUID, plan_id: UUID):
    plan = service.get_plan(db, owner, plan_id)
    if plan is None:
        raise HTTPException(404, "Plan not found")
    return plan


# --- Public methodology catalogue -------------------------------------------


@router.get("/methodology")
def methodology(locale: Locale = "ru") -> dict[str, object]:
    """Three independent axes, science cards, collections, and workout templates."""
    return {
        "locale": locale,
        "axes": methodology_catalog.axis_catalog(locale),
        "science": methodology_catalog.science_catalog(locale),
        "collections": methodology_catalog.collection_catalog(locale),
        "templates": methodology_catalog.template_catalog(locale),
    }


@router.get("/methodology/templates")
def methodology_templates(
    locale: Locale = "ru", sport: Sport | None = None
) -> dict[str, object]:
    """Curated bilingual workout templates optionally filtered by sport."""
    return {
        "locale": locale,
        "templates": methodology_catalog.template_catalog(locale, sport=sport),
    }


@router.get("/methodology/presets")
def methodology_presets(locale: Locale = "ru") -> dict[str, object]:
    """Curated bilingual ready-made season plan presets."""
    return {"locale": locale, "presets": season_presets.preset_catalog(locale)}


@router.get("/methodology/navigator")
def methodology_navigator(
    experience: Experience, goal: Goal, locale: Locale = "ru"
) -> dict[str, object]:
    return methodology_catalog.navigator(experience, goal, locale)


@router.get("/methodology/availability")
def methodology_availability(
    experience: Experience = "beginner_lt_1y",
) -> dict[str, object]:
    return {
        "experience": experience,
        "availability": methodology_catalog.availability(experience),
    }


# --- Guardrail preview ------------------------------------------------------


@router.post("/plans/guardrails/check")
def check_guardrails(
    body: GuardrailCheckIn, actor: Actor, locale: Locale = "ru"
) -> dict[str, object]:
    violations = guardrails.authoring_violations(
        body.experience, body.season_structure, body.intensity_distribution
    )
    weekly = guardrails.weekly_load_violation(
        body.previous_week_minutes,
        body.current_week_minutes,
        override=body.override,
        override_reason=body.override_reason,
    )
    if weekly is not None:
        violations.append(weekly)
    return {
        "allowed": not violations,
        "violations": [violation.for_locale(locale) for violation in violations],
    }


# --- Plans ------------------------------------------------------------------


@router.post("/plans", status_code=201)
def create_plan(body: PlanIn, actor: Actor, db: DB, locale: Locale = "ru") -> dict[str, object]:
    try:
        plan = service.create_plan(
            db,
            actor,
            name=body.name,
            goal=body.goal,
            experience=body.experience,
            season_structure=body.season_structure,
            intensity_distribution=body.intensity_distribution,
            workout_focus=body.workout_focus,
            start_date=body.start_date,
            end_date=body.end_date,
        )
    except service.GuardrailBlocked as exc:
        raise _blocked(exc.violations, locale) from exc
    except ValueError as exc:
        raise HTTPException(422, "Invalid planning input") from exc
    return service.plan_dict(plan)


@router.post("/plans/from-preset", status_code=201)
def create_plan_from_preset(
    body: PresetPlanIn, request: Request, actor: Actor, db: DB, locale: Locale = "ru"
) -> dict[str, object]:
    preset = season_presets.get_preset(body.preset_slug)
    if preset is None:
        raise HTTPException(404, "Season preset not found")
    iso_monday = body.start_date - timedelta(days=body.start_date.weekday())
    end_date = iso_monday + timedelta(days=preset.weeks * 7 - 1)
    plan_name = (body.name or preset.title.for_locale(locale)).strip()
    try:
        plan = service.create_plan(
            db,
            actor,
            name=plan_name,
            goal=preset.goal,
            experience=preset.experience,
            season_structure=preset.season_structure,
            intensity_distribution=preset.intensity_distribution,
            workout_focus=preset.workout_focus,
            start_date=body.start_date,
            end_date=end_date,
        )
        specs = [
            spec
            for spec in season_presets.build_preset_workouts(preset, iso_monday, locale)
            if spec.scheduled_date >= body.start_date
        ]
        before = garmin_delivery.capture_plan(request, db, actor, plan.id)
        for spec in specs:
            service.add_workout(
                db,
                actor,
                plan.id,
                scheduled_date=spec.scheduled_date,
                sport=spec.sport,
                name=spec.name,
                workout_dsl_text=spec.workout_dsl,
                override=True,
                override_reason="Curated season preset progression",
            )
    except service.GuardrailBlocked as exc:
        raise _blocked(exc.violations, locale) from exc
    except (workout_dsl.WorkoutDslError, ValueError) as exc:
        raise HTTPException(422, "Invalid planning input") from exc
    garmin_delivery.sync_plan_changes(request, db, actor, plan.id, before)
    return {"plan": service.plan_dict(plan), "workouts_created": len(specs)}


@router.get("/plans")
def read_plans(actor: Actor, db: DB) -> dict[str, object]:
    return {"plans": [service.plan_dict(plan) for plan in service.list_plans(db, actor)]}


@router.get("/plans/{plan_id}")
def read_plan(plan_id: UUID, actor: Actor, db: DB) -> dict[str, object]:
    return service.plan_dict(_plan_or_404(db, actor, plan_id))


@router.patch("/plans/{plan_id}")
def update_plan(
    plan_id: UUID, body: PlanPatchIn, actor: Actor, db: DB, locale: Locale = "ru"
) -> dict[str, object]:
    try:
        plan = service.update_plan(db, actor, plan_id, experience=body.experience)
    except LookupError as exc:
        raise HTTPException(404, "Plan not found") from exc
    except service.GuardrailBlocked as exc:
        raise _blocked(exc.violations, locale) from exc
    return service.plan_dict(plan)


@router.post("/plans/{plan_id}/workouts", status_code=201)
def create_workout(
    plan_id: UUID, body: WorkoutIn, request: Request, actor: Actor, db: DB,
    locale: Locale = "ru",
) -> dict[str, object]:
    service.lock_athlete(db, actor)
    before = garmin_delivery.capture_plan(request, db, actor, plan_id)
    try:
        workout = service.add_workout(
            db,
            actor,
            plan_id,
            scheduled_date=body.scheduled_date,
            sport=body.sport,
            name=body.name,
            workout_dsl_text=body.workout_dsl,
            override=body.override,
            override_reason=body.override_reason,
        )
    except LookupError as exc:
        raise HTTPException(404, "Plan not found") from exc
    except service.GuardrailBlocked as exc:
        raise _blocked(exc.violations, locale) from exc
    except workout_dsl.WorkoutDslError as exc:
        raise HTTPException(422, "Invalid planning input") from exc
    except ValueError as exc:
        raise HTTPException(422, "Invalid planning input") from exc
    garmin_delivery.sync_plan_changes(request, db, actor, plan_id, before)
    return service.workout_dict(workout)


@router.get("/plans/{plan_id}/workouts")
def read_workouts(plan_id: UUID, actor: Actor, db: DB) -> dict[str, object]:
    _plan_or_404(db, actor, plan_id)
    return {
        "workouts": [
            service.workout_dict(workout)
            for workout in service.list_workouts(db, actor, plan_id)
        ]
    }


@router.post("/plans/{plan_id}/preview-shift")
def preview_shift(plan_id: UUID, body: ShiftIn, actor: Actor, db: DB) -> dict[str, object]:
    try:
        return service.preview_shift(db, actor, plan_id, body.weeks)
    except LookupError as exc:
        raise HTTPException(404, "Plan not found") from exc


@router.post("/plans/{plan_id}/apply-shift")
def apply_shift(
    plan_id: UUID,
    body: ShiftIn,
    request: Request,
    actor: Actor,
    db: DB,
    locale: Locale = "ru",
) -> dict[str, object]:
    service.lock_athlete(db, actor)
    before = garmin_delivery.capture_plan(request, db, actor, plan_id)
    try:
        result = service.apply_shift(
            db,
            actor,
            plan_id,
            body.weeks,
            override=body.override,
            override_reason=body.override_reason,
        )
    except LookupError as exc:
        raise HTTPException(404, "Plan not found") from exc
    except service.GuardrailBlocked as exc:
        raise _blocked(exc.violations, locale) from exc
    garmin_delivery.sync_plan_changes(request, db, actor, plan_id, before)
    return result


@router.post("/plans/{plan_id}/undo")
def undo_plan(plan_id: UUID, request: Request, actor: Actor, db: DB) -> dict[str, object]:
    service.lock_athlete(db, actor)
    before = garmin_delivery.capture_plan(request, db, actor, plan_id)
    try:
        result = service.undo(db, actor, plan_id)
    except LookupError as exc:
        raise HTTPException(404, "Plan not found") from exc
    except service.SnapshotMissing as exc:
        raise HTTPException(404, "No snapshot to undo") from exc
    garmin_delivery.sync_plan_changes(request, db, actor, plan_id, before)
    return result


# --- Threshold versions -----------------------------------------------------


@router.post("/thresholds", status_code=201)
def create_threshold(
    body: ThresholdIn, request: Request, actor: Actor, db: DB
) -> dict[str, object]:
    service.lock_athlete(db, actor)
    before: dict[UUID, dict[str, Any]] = {}
    for plan in service.list_plans(db, actor):
        snapshot = garmin_delivery.capture_plan(request, db, actor, plan.id)
        if snapshot is not None:
            before[plan.id] = snapshot
    try:
        row, recalculated = service.create_threshold(
            db,
            actor,
            metric=body.metric,
            value=body.value,
            effective_from=body.effective_from,
            recalculate_future=body.recalculate_future,
            source=body.source,
            basis=body.basis,
            upsert=body.upsert,
        )
    except service.ThresholdConflict as exc:
        raise HTTPException(409, "Threshold version already exists") from exc
    for plan_id, snapshot in before.items():
        garmin_delivery.sync_plan_changes(request, db, actor, plan_id, snapshot)
    payload = service.threshold_dict(row)
    payload["recalculated_workouts"] = recalculated
    return payload


@router.get("/thresholds")
def read_thresholds(actor: Actor, db: DB) -> dict[str, object]:
    return {
        "thresholds": [
            service.threshold_dict(row) for row in service.list_thresholds(db, actor)
        ]
    }


# --- Device preview and export ---------------------------------------------


@router.post("/workouts/preview-device")
def preview_device(
    body: DevicePreviewIn, actor: Actor, db: DB, locale: Locale = "ru"
) -> dict[str, object]:
    thresholds = (
        workout_dsl.Thresholds()
        if body.threshold_date is None
        else service.thresholds_on(db, actor, body.threshold_date)
    )
    try:
        parsed = workout_dsl.parse_workout(
            body.workout_dsl, body.sport, thresholds
        )
        report = device_compatibility.check_workout(parsed, body.device)
    except workout_dsl.WorkoutDslError as exc:
        raise HTTPException(422, "Invalid planning input") from exc
    except device_compatibility.UnknownDeviceError as exc:
        raise HTTPException(422, "Invalid planning input") from exc
    return {
        "device": body.device,
        "compatibility": report.for_locale(locale),
        "plan": service.parsed_summary(parsed),
    }


def _content_disposition(filename: str) -> str:
    """RFC 5987 header: ASCII fallback plus UTF-8 ``filename*`` for Cyrillic names."""
    ascii_name = filename.encode("ascii", "ignore").decode() or "workout"
    ascii_name = ascii_name.replace('"', "_").replace("\\", "_")
    return (
        f'attachment; filename="{ascii_name}"; '
        f"filename*=UTF-8''{quote(filename, safe='')}"
    )


@router.post("/plans/{plan_id}/workouts/{workout_id}/export")
def export_workout(
    plan_id: UUID,
    workout_id: UUID,
    actor: Actor,
    db: DB,
    fmt: Annotated[ExportFormat, Query(alias="format")],
    device: Device = "garmin",
    acknowledge_warnings: bool = False,
    locale: Locale = "ru",
) -> Response:
    return export_response(
        db, actor, plan_id, workout_id, fmt, device, acknowledge_warnings, locale
    )


def export_response(
    db: Session, owner: UUID, plan_id: UUID, workout_id: UUID, fmt: ExportFormat,
    device: Device, acknowledge_warnings: bool, locale: Locale,
) -> Response:
    try:
        data, media_type, filename = service.export_workout(
            db,
            owner,
            plan_id,
            workout_id,
            fmt=fmt,
            device=device,
            acknowledge_warnings=acknowledge_warnings,
        )
    except LookupError as exc:
        raise HTTPException(404, "Workout not found") from exc
    except service.ExportBlocked as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "message": (
                    "Device compatibility warning"
                    if exc.requires_ack
                    else "Device incompatible"
                ),
                "requires_acknowledgement": exc.requires_ack,
                "compatibility": exc.report.for_locale(locale),
            },
        ) from exc
    except (workout_dsl.WorkoutDslError, ValueError) as exc:
        raise HTTPException(422, "Invalid planning input") from exc
    return Response(
        content=data,
        media_type=media_type,
        headers={"Content-Disposition": _content_disposition(filename)},
    )
