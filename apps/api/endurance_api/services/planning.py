"""Planning service: cycles, workouts, threshold versions, shifts and undo.

Every mutation serializes on ``pg_advisory_xact_lock`` keyed by the athlete
before any row lock, so two plan changes can never deadlock each other.  All
read queries carry ``owner_id``; a foreign plan is indistinguishable from a
missing one.
"""

from __future__ import annotations

from dataclasses import asdict
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal, cast
from uuid import UUID

import endurance_core
from fastapi import HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from endurance_api.models.planning import (
    MacroCycle,
    PlannedWorkout,
    PlanRevisionSnapshot,
    ThresholdVersion,
)
from endurance_api.models.user import User
from endurance_api.services import device_compatibility, guardrails, workout_dsl
from endurance_api.services.methodology_catalog import (
    Experience,
    Goal,
    IntensityDistribution,
    SeasonStructure,
    WorkoutFocus,
)

ExportFormat = Literal["fit", "zwo", "erg", "mrc", "ics"]
_MEDIA_TYPES = {
    "fit": "application/vnd.ant.fit",
    "zwo": "application/xml",
    "erg": "text/plain; charset=utf-8",
    "mrc": "text/plain; charset=utf-8",
    "ics": "text/calendar; charset=utf-8",
}
_SPORT_TO_CORE = {
    "running": "running",
    "cycling": "cycling",
    "swimming": "swimming",
}


class GuardrailBlocked(Exception):
    def __init__(self, violations: list[guardrails.Violation]):
        super().__init__("guardrail blocked")
        self.violations = violations


class ThresholdConflict(Exception):
    """The same metric already has a version with this effective date."""


class SnapshotMissing(Exception):
    """No undo snapshot exists for this plan."""


class ExportBlocked(Exception):
    def __init__(
        self, report: device_compatibility.CompatibilityReport, requires_ack: bool
    ):
        super().__init__("device compatibility")
        self.report = report
        self.requires_ack = requires_ack


def lock_athlete(db: Session, owner_id: UUID) -> None:
    """Serialize all plan/threshold mutations of one athlete before row locks."""
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"planning:{owner_id}"},
    )


def get_plan(db: Session, owner_id: UUID, plan_id: UUID) -> MacroCycle | None:
    return db.scalar(
        select(MacroCycle).where(
            MacroCycle.id == plan_id, MacroCycle.owner_id == owner_id
        )
    )


def list_plans(db: Session, owner_id: UUID) -> list[MacroCycle]:
    return list(
        db.scalars(
            select(MacroCycle)
            .where(MacroCycle.owner_id == owner_id)
            .order_by(MacroCycle.start_date, MacroCycle.id)
        ).all()
    )


def create_plan(
    db: Session,
    owner_id: UUID,
    *,
    name: str,
    goal: Goal,
    experience: Experience,
    season_structure: SeasonStructure,
    intensity_distribution: IntensityDistribution,
    workout_focus: WorkoutFocus,
    start_date: date,
    end_date: date,
) -> MacroCycle:
    violations = guardrails.authoring_violations(
        experience, season_structure, intensity_distribution
    )
    if violations:
        raise GuardrailBlocked(violations)
    if end_date < start_date:
        raise ValueError("end before start")
    lock_athlete(db, owner_id)
    plan = MacroCycle(
        owner_id=owner_id,
        name=name,
        goal=goal,
        experience=experience,
        season_structure=season_structure,
        intensity_distribution=intensity_distribution,
        workout_focus=workout_focus,
        start_date=start_date,
        end_date=end_date,
    )
    db.add(plan)
    db.flush()
    return plan


def update_plan(
    db: Session,
    owner_id: UUID,
    plan_id: UUID,
    *,
    experience: Experience,
) -> MacroCycle:
    """Update a season plan's experience level in place, preserving id and dates."""
    lock_athlete(db, owner_id)
    plan = get_plan(db, owner_id, plan_id)
    if plan is None:
        raise LookupError("Plan not found")
    violations = guardrails.authoring_violations(
        experience,
        cast(SeasonStructure, plan.season_structure),
        cast(IntensityDistribution, plan.intensity_distribution),
    )
    if violations:
        raise GuardrailBlocked(violations)
    if plan.experience != experience:
        plan.experience = experience
        plan.updated_at = datetime.now(UTC)
        db.flush()
    return plan


def _threshold_rows(
    db: Session, owner_id: UUID, on_date: date
) -> dict[str, ThresholdVersion]:
    rows = db.scalars(
        select(ThresholdVersion)
        .where(
            ThresholdVersion.owner_id == owner_id,
            ThresholdVersion.effective_from <= on_date,
        )
        .order_by(ThresholdVersion.metric, ThresholdVersion.effective_from.desc())
    ).all()
    chosen: dict[str, ThresholdVersion] = {}
    for row in rows:
        chosen.setdefault(row.metric, row)
    return chosen


def thresholds_on(
    db: Session, owner_id: UUID, on_date: date
) -> workout_dsl.Thresholds:
    rows = _threshold_rows(db, owner_id, on_date)
    raw_prefs = db.scalar(
        select(User.target_preferences).where(User.id == owner_id)
    )

    def _val(key: str) -> float | None:
        return None if key not in rows else rows[key].value

    return workout_dsl.Thresholds(
        running_cp_watts=_val("running_cp_watts"),
        cycling_cp_watts=_val("cycling_cp_watts"),
        ftp_watts=_val("ftp_watts"),
        threshold_hr_bpm=_val("threshold_hr_bpm"),
        max_hr_bpm=_val("max_hr_bpm"),
        running_threshold_hr_bpm=_val("running_threshold_hr_bpm"),
        running_max_hr_bpm=_val("running_max_hr_bpm"),
        cycling_threshold_hr_bpm=_val("cycling_threshold_hr_bpm"),
        cycling_max_hr_bpm=_val("cycling_max_hr_bpm"),
        swimming_threshold_hr_bpm=_val("swimming_threshold_hr_bpm"),
        swimming_max_hr_bpm=_val("swimming_max_hr_bpm"),
        css_mps=_val("css_mps"),
        threshold_pace_sec_km=_val("threshold_pace_sec_km"),
        tte_sec=_val("tte_sec"),
        weight_kg=_val("weight_kg"),
        target_preferences=workout_dsl.normalize_target_preferences(raw_prefs),
    )


def recalculate_planned_workouts(db: Session, owner_id: UUID) -> int:
    """Recompute targets for all uncompleted planned workouts of one owner."""
    workouts = db.scalars(
        select(PlannedWorkout).where(
            PlannedWorkout.owner_id == owner_id,
            PlannedWorkout.status == "planned",
        )
    ).all()
    recalculated = 0
    for workout in workouts:
        if _recalculate_workout(db, owner_id, workout):
            recalculated += 1
    return recalculated


def _planned_seconds(
    db: Session, owner_id: UUID, start: date, end: date, exclude_id: UUID | None = None,
) -> float | None:
    query = select(
        func.sum(PlannedWorkout.duration_sec), func.count(PlannedWorkout.duration_sec),
    ).where(
        PlannedWorkout.owner_id == owner_id,
        PlannedWorkout.status == "planned",
        PlannedWorkout.scheduled_date >= start,
        PlannedWorkout.scheduled_date < end,
    )
    if exclude_id is not None:
        query = query.where(PlannedWorkout.id != exclude_id)
    total, count = db.execute(query).one()
    return None if not count or total is None else float(total)


def _minutes(seconds: float | None) -> float | None:
    return None if seconds is None else seconds / 60.0


def _apply_parsed(workout: PlannedWorkout, parsed: workout_dsl.ParsedWorkout) -> None:
    workout.duration_sec = None if parsed.duration_sec is None else float(parsed.duration_sec)
    workout.distance_m = parsed.distance_m
    workout.target_power_watts = parsed.primary.power_watts
    workout.target_pace_sec_km = parsed.primary.pace_sec_km
    workout.target_hr_bpm = parsed.primary.hr_bpm
    workout.updated_at = datetime.now(UTC)


def _recalculate_workout(db: Session, owner_id: UUID, workout: PlannedWorkout) -> bool:
    """Resolve this workout's targets from the thresholds valid on its own date."""
    thresholds = thresholds_on(db, owner_id, workout.scheduled_date)
    try:
        parsed = workout_dsl.parse_workout(
            workout.workout_dsl, workout.sport, thresholds
        )
    except workout_dsl.WorkoutDslError:
        return False
    _apply_parsed(workout, parsed)
    return True


def _mutable_workouts(workouts: list[PlannedWorkout]) -> list[PlannedWorkout]:
    """A shift never rewrites completed history."""
    return [workout for workout in workouts if workout.status == "planned"]


_WEEK = timedelta(days=7)


def _week_start(day: date) -> date:
    return day - timedelta(days=day.weekday())


def _week_minutes(
    workouts: list[PlannedWorkout], delta: timedelta = timedelta(0)
) -> dict[date, float]:
    totals: dict[date, float] = {}
    for workout in workouts:
        if workout.duration_sec is None:
            continue
        week = _week_start(workout.scheduled_date + delta)
        totals[week] = totals.get(week, 0.0) + workout.duration_sec / 60.0
    return totals


def validate_week_changes(
    existing: list[PlannedWorkout],
    replaced: list[PlannedWorkout],
    drafts: list[PlannedWorkout],
    *,
    override: bool = False,
    override_reason: str | None = None,
) -> list[str]:
    """Check the final owner-wide planned weeks and their successors together."""
    removed = {w.id for w in replaced}
    touched = {_week_start(w.scheduled_date) for w in replaced + drafts}
    after_weeks = _week_minutes([w for w in existing if w.id not in removed] + drafts)
    warnings: list[str] = []
    for wk in sorted(touched | {week + _WEEK for week in touched}):
        prev = after_weeks.get(wk - _WEEK)
        curr = after_weeks.get(wk)
        violation = guardrails.weekly_load_violation(
            prev, curr, override=override, override_reason=override_reason
        )
        if violation is not None:
            raise GuardrailBlocked([violation])
        raw_violation = guardrails.weekly_load_violation(prev, curr) if override else None
        if raw_violation is not None and raw_violation.code not in warnings:
            warnings.append(raw_violation.code)

    return warnings


def _shifted_minutes(
    db: Session, owner_id: UUID, workout: PlannedWorkout, delta: timedelta
) -> float | None:
    thresholds = thresholds_on(db, owner_id, workout.scheduled_date + delta)
    try:
        parsed = workout_dsl.parse_workout(
            workout.workout_dsl, workout.sport, thresholds
        )
    except workout_dsl.WorkoutDslError:
        return None if workout.duration_sec is None else workout.duration_sec / 60.0
    return None if parsed.duration_sec is None else parsed.duration_sec / 60.0


def shift_load_violation(
    db: Session,
    owner_id: UUID,
    workouts: list[PlannedWorkout],
    weeks: int,
    *,
    override: bool,
    override_reason: str | None,
) -> guardrails.Violation | None:
    """Block a shift that pushes a week's owner-wide load >12% above its pre-shift baseline."""
    if weeks == 0 or not workouts:
        return None
    delta = timedelta(weeks=weeks)
    before = _week_minutes(
        list(
            db.scalars(
                select(PlannedWorkout).where(
                    PlannedWorkout.owner_id == owner_id,
                    PlannedWorkout.status == "planned",
                )
            ).all()
        )
    )
    after = dict(before)
    touched: set[date] = set()
    for workout in workouts:
        old_week = _week_start(workout.scheduled_date)
        new_week = _week_start(workout.scheduled_date + delta)
        if workout.duration_sec is not None:
            remaining = after.get(old_week, 0.0) - workout.duration_sec / 60.0
            if remaining > 0:
                after[old_week] = remaining
            else:
                after.pop(old_week, None)
        new_minutes = _shifted_minutes(db, owner_id, workout, delta)
        if new_minutes is not None:
            after[new_week] = after.get(new_week, 0.0) + new_minutes
            touched.add(new_week)
    for week in sorted(touched):
        violation = guardrails.weekly_load_violation(
            before.get(week - _WEEK),
            after.get(week),
            override=override,
            override_reason=override_reason,
        )
        if violation is not None:
            return violation
    return None


def prepare_workout(
    db: Session,
    owner_id: UUID,
    plan_id: UUID,
    *,
    scheduled_date: date,
    sport: str,
    name: str,
    workout_dsl_text: str,
    override: bool = False,
    override_reason: str | None = None,
    replacing_id: UUID | None = None,
) -> tuple[PlannedWorkout, list[str]]:
    """Resolve and validate a transient workout without adding it to the session."""
    lock_athlete(db, owner_id)
    plan = get_plan(db, owner_id, plan_id)
    if plan is None:
        raise LookupError("plan not found")
    if not (plan.start_date <= scheduled_date <= plan.end_date):
        raise ValueError("workout outside plan")
    thresholds = thresholds_on(db, owner_id, scheduled_date)
    parsed = workout_dsl.parse_workout(workout_dsl_text, sport, thresholds)

    week_start = scheduled_date - timedelta(days=scheduled_date.weekday())
    week_end = week_start + timedelta(days=7)
    previous_start = week_start - timedelta(days=7)
    previous = _minutes(_planned_seconds(db, owner_id, previous_start, week_start, replacing_id))
    current = _minutes(_planned_seconds(db, owner_id, week_start, week_end, replacing_id))
    added = None if parsed.duration_sec is None else parsed.duration_sec / 60.0
    # No rows in the current week means zero existing load, not "unknown plan";
    # the new workout itself is known.  Only the previous week may lack a baseline.
    current_total = None if added is None else (current or 0.0) + added
    violation = guardrails.weekly_load_violation(
        previous,
        current_total,
        override=override,
        override_reason=override_reason,
    )
    if violation is not None:
        raise GuardrailBlocked([violation])

    workout = PlannedWorkout(
        owner_id=owner_id,
        plan_id=plan_id,
        scheduled_date=scheduled_date,
        sport=parsed.sport,
        name=name,
        workout_dsl=workout_dsl_text,
        status="planned",
        load_override_reason=override_reason if override else None,
    )
    _apply_parsed(workout, parsed)
    warning = guardrails.weekly_load_violation(previous, current_total) if override else None
    return workout, [warning.code] if warning else []


def change_session(
    db: Session, workout: PlannedWorkout, *, day: date | None, dsl: str | None,
    name: str | None = None, skip: bool, apply: bool,
) -> dict[str, object]:
    before = _workout_payload(workout)
    after = dict(before)
    if skip:
        after["status"] = "skipped"
    else:
        resolved_name = workout.name if name is None else name.strip()
        if not resolved_name:
            raise ValueError("Empty workout name")
        draft, _ = prepare_workout(
            db, workout.owner_id, workout.plan_id,
            scheduled_date=day or workout.scheduled_date, sport=workout.sport,
            name=resolved_name, workout_dsl_text=dsl if dsl is not None else workout.workout_dsl,
            replacing_id=workout.id,
        )
        after.update(
            scheduled_date=draft.scheduled_date.isoformat(), name=draft.name,
            workout_dsl=draft.workout_dsl,
            duration_sec=draft.duration_sec, distance_m=draft.distance_m,
            target_hr_bpm=draft.target_hr_bpm, target_power_watts=draft.target_power_watts,
            target_pace_sec_km=draft.target_pace_sec_km, load_override_reason=None,
        )
    if before == after:
        raise ValueError("No change")
    public_fields = ("scheduled_date", "name", "workout_dsl", "duration_sec", "status")
    result: dict[str, object] = {
        "before": {k: before[k] for k in public_fields},
        "after": {k: after[k] for k in public_fields},
    }
    if apply:
        snapshot = PlanRevisionSnapshot(
            owner_id=workout.owner_id, plan_id=workout.plan_id, operation="manual",
            payload={"workouts": [before], "edited_workout_id": str(workout.id)},
        )
        db.add(snapshot)
        for field in ("status", "name", "workout_dsl", "duration_sec", "distance_m",
                      "target_hr_bpm", "target_power_watts", "target_pace_sec_km",
                      "load_override_reason"):
            setattr(workout, field, after[field])
        workout.scheduled_date = date.fromisoformat(after["scheduled_date"])
        workout.updated_at = datetime.now(UTC)
        db.flush()
        result["snapshot_id"] = str(snapshot.id)
    return result


def add_workout(
    db: Session,
    owner_id: UUID,
    plan_id: UUID,
    *,
    scheduled_date: date,
    sport: str,
    name: str,
    workout_dsl_text: str,
    override: bool = False,
    override_reason: str | None = None,
) -> PlannedWorkout:
    workout, _ = prepare_workout(
        db, owner_id, plan_id, scheduled_date=scheduled_date, sport=sport, name=name,
        workout_dsl_text=workout_dsl_text, override=override, override_reason=override_reason,
    )
    db.add(workout)
    db.flush()
    return workout


def list_workouts(
    db: Session, owner_id: UUID, plan_id: UUID
) -> list[PlannedWorkout]:
    return list(
        db.scalars(
            select(PlannedWorkout)
            .where(
                PlannedWorkout.owner_id == owner_id,
                PlannedWorkout.plan_id == plan_id,
            )
            .order_by(PlannedWorkout.scheduled_date, PlannedWorkout.id)
        ).all()
    )


def get_workout(
    db: Session, owner_id: UUID, plan_id: UUID, workout_id: UUID
) -> PlannedWorkout | None:
    return db.scalar(
        select(PlannedWorkout).where(
            PlannedWorkout.id == workout_id,
            PlannedWorkout.plan_id == plan_id,
            PlannedWorkout.owner_id == owner_id,
        )
    )


def _preview_changes(
    workouts: list[PlannedWorkout], weeks: int
) -> list[dict[str, str]]:
    delta = timedelta(weeks=weeks)
    return [
        {
            "workout_id": str(workout.id),
            "name": workout.name,
            "from_date": workout.scheduled_date.isoformat(),
            "to_date": (workout.scheduled_date + delta).isoformat(),
        }
        for workout in workouts
    ]


def preview_shift(
    db: Session, owner_id: UUID, plan_id: UUID, weeks: int
) -> dict[str, object]:
    lock_athlete(db, owner_id)
    plan = get_plan(db, owner_id, plan_id)
    if plan is None:
        raise LookupError("plan not found")
    workouts = _mutable_workouts(list_workouts(db, owner_id, plan_id))
    return {
        "plan_id": str(plan.id),
        "weeks": weeks,
        "changes": _preview_changes(workouts, weeks),
        "count": len(workouts),
    }


def _workout_payload(workout: PlannedWorkout) -> dict[str, Any]:
    return {
        "id": str(workout.id),
        "meso_block_id": (
            None if workout.meso_block_id is None else str(workout.meso_block_id)
        ),
        "scheduled_date": workout.scheduled_date.isoformat(),
        "sport": workout.sport,
        "name": workout.name,
        "workout_dsl": workout.workout_dsl,
        "intervals_event_ref": workout.intervals_event_ref,
        "duration_sec": workout.duration_sec,
        "distance_m": workout.distance_m,
        "target_power_watts": workout.target_power_watts,
        "target_pace_sec_km": workout.target_pace_sec_km,
        "target_hr_bpm": workout.target_hr_bpm,
        "status": workout.status,
        "load_override_reason": workout.load_override_reason,
    }


def remove_session(db: Session, workout: PlannedWorkout) -> UUID:
    snapshot = PlanRevisionSnapshot(
        owner_id=workout.owner_id, plan_id=workout.plan_id, operation="manual",
        payload={"workouts": [_workout_payload(workout)], "removed_workout_id": str(workout.id),
                 "removed_sport": workout.sport},
    )
    db.add(snapshot)
    db.delete(workout)
    db.flush()
    return snapshot.id


def apply_shift(
    db: Session,
    owner_id: UUID,
    plan_id: UUID,
    weeks: int,
    *,
    snapshot_operation: Literal["apply_shift", "ai_proposal_shift"] = "apply_shift",
    override: bool = False,
    override_reason: str | None = None,
) -> dict[str, object]:
    lock_athlete(db, owner_id)
    plan = get_plan(db, owner_id, plan_id)
    if plan is None:
        raise LookupError("plan not found")
    workouts = _mutable_workouts(list_workouts(db, owner_id, plan_id))
    violation = shift_load_violation(
        db,
        owner_id,
        workouts,
        weeks,
        override=override,
        override_reason=override_reason,
    )
    if violation is not None:
        raise GuardrailBlocked([violation])
    changes = _preview_changes(workouts, weeks)
    snapshot = PlanRevisionSnapshot(
        owner_id=owner_id,
        plan_id=plan_id,
        operation=snapshot_operation,
        payload={"workouts": [_workout_payload(workout) for workout in workouts]},
    )
    db.add(snapshot)
    db.flush()
    delta = timedelta(weeks=weeks)
    reason = None if not override or override_reason is None else override_reason.strip() or None
    for workout in workouts:
        workout.scheduled_date = workout.scheduled_date + delta
        if reason is not None:
            workout.load_override_reason = reason
        workout.updated_at = datetime.now(UTC)
        _recalculate_workout(db, owner_id, workout)
    db.flush()
    return {
        "plan_id": str(plan.id),
        "weeks": weeks,
        "applied": len(workouts),
        "snapshot_id": str(snapshot.id),
        "changes": changes,
    }


def _restore_workouts(
    db: Session, owner_id: UUID, plan_id: UUID, payload: dict[str, Any]
) -> int:
    """Re-apply a snapshot by id; workouts created after it stay untouched."""
    items = payload.get("workouts", [])
    if not isinstance(items, list):
        raise ValueError("invalid snapshot")
    existing = {
        workout.id: workout for workout in list_workouts(db, owner_id, plan_id)
    }
    restored = 0
    for item in items:
        if not isinstance(item, dict):
            raise ValueError("invalid snapshot")
        workout_id = UUID(item["id"])
        workout = existing.get(workout_id)
        if workout is not None and workout.status == "completed":
            # Undo never rewrites a completed record or its resolved targets.
            continue
        if workout is None:
            workout = PlannedWorkout(
                id=workout_id, owner_id=owner_id, plan_id=plan_id
            )
            db.add(workout)
        workout.meso_block_id = (
            None
            if item.get("meso_block_id") is None
            else UUID(item["meso_block_id"])
        )
        workout.scheduled_date = date.fromisoformat(item["scheduled_date"])
        workout.sport = item["sport"]
        workout.name = item["name"]
        workout.intervals_event_ref = item.get("intervals_event_ref")
        workout.workout_dsl = item["workout_dsl"]
        workout.duration_sec = item.get("duration_sec")
        workout.distance_m = item.get("distance_m")
        workout.target_power_watts = item.get("target_power_watts")
        workout.target_pace_sec_km = item.get("target_pace_sec_km")
        workout.target_hr_bpm = item.get("target_hr_bpm")
        workout.status = item["status"]
        workout.load_override_reason = item.get("load_override_reason")
        # Thresholds added after this snapshot must still apply to its dates.
        _recalculate_workout(db, owner_id, workout)
        restored += 1
    return restored


def latest_snapshot(db: Session, owner_id: UUID, plan_id: UUID):
    return db.scalar(
        select(PlanRevisionSnapshot)
        .where(
            PlanRevisionSnapshot.owner_id == owner_id,
            PlanRevisionSnapshot.plan_id == plan_id,
            # Keep receipts after undo and no-op confirmations out of the undo stack.
            PlanRevisionSnapshot.payload["availability_active"].as_boolean().is_not(False),
        )
        .order_by(
            PlanRevisionSnapshot.created_at.desc(), PlanRevisionSnapshot.id.desc()
        )
        .limit(1)
        .with_for_update()
    )


def undo(db: Session, owner_id: UUID, plan_id: UUID) -> dict[str, object]:
    lock_athlete(db, owner_id)
    plan = get_plan(db, owner_id, plan_id)
    if plan is None:
        raise LookupError("plan not found")
    snapshot = latest_snapshot(db, owner_id, plan_id)
    if snapshot and snapshot.payload.get("availability_active"):
        raise HTTPException(409, "use_availability_undo")
    if snapshot is None:
        raise SnapshotMissing()
    payload = cast(dict[str, Any], snapshot.payload)
    restored = _restore_workouts(db, owner_id, plan_id, payload)
    # A snapshot for an insertion owns only that row. Preserve later additions
    # and completed history just as we do when reverting a shift.
    added_ids: list[str] = []
    if added_id := payload.get("added_workout_id"):
        added_ids.append(str(added_id))
    if isinstance(batch_ids := payload.get("added_workout_ids"), list):
        added_ids.extend(str(item) for item in batch_ids)
    for item_id in added_ids:
        added = get_workout(db, owner_id, plan_id, UUID(item_id))
        if added is not None and added.status == "planned":
            db.delete(added)
            restored += 1
    db.delete(snapshot)
    db.flush()
    return {"plan_id": str(plan.id), "restored": restored}


def create_threshold(
    db: Session,
    owner_id: UUID,
    *,
    metric: str,
    value: float,
    effective_from: date,
    recalculate_future: bool = True,
    source: str | None = None,
    basis: str | None = None,
    upsert: bool = False,
) -> tuple[ThresholdVersion, int]:
    lock_athlete(db, owner_id)
    existing = db.scalar(
        select(ThresholdVersion).where(
            ThresholdVersion.owner_id == owner_id,
            ThresholdVersion.metric == metric,
            ThresholdVersion.effective_from == effective_from,
        )
    )
    if existing is not None:
        if not upsert:
            raise ThresholdConflict()
        existing.value = value
        existing.source = source
        existing.basis = basis
        row = existing
    else:
        row = ThresholdVersion(
            owner_id=owner_id,
            metric=metric,
            value=value,
            effective_from=effective_from,
            source=source,
            basis=basis,
        )
        db.add(row)
    db.flush()
    recalculated = 0
    if recalculate_future:
        query = select(PlannedWorkout).where(
            PlannedWorkout.owner_id == owner_id,
            PlannedWorkout.scheduled_date >= effective_from,
            PlannedWorkout.status == "planned",
        )
        # Recalculation advances updated_at, which triggers a new Garmin delivery.
        if metric in ("threshold_pace_sec_km", "css_mps"):
            next_date = db.scalar(
                select(func.min(ThresholdVersion.effective_from)).where(
                    ThresholdVersion.owner_id == owner_id,
                    ThresholdVersion.metric == metric,
                    ThresholdVersion.effective_from > effective_from,
                )
            )
            if next_date is not None:
                query = query.where(PlannedWorkout.scheduled_date < next_date)
            if metric == "threshold_pace_sec_km":
                query = query.where(PlannedWorkout.sport == "running")
            else:
                # An explicit CSS target is also valid outside swim workouts.
                query = query.where(
                    (PlannedWorkout.sport == "swimming")
                    | PlannedWorkout.workout_dsl.ilike("%css%")
                )
        for workout in db.scalars(query).all():
            if _recalculate_workout(db, owner_id, workout):
                recalculated += 1
    return row, recalculated


def list_thresholds(db: Session, owner_id: UUID) -> list[ThresholdVersion]:
    return list(
        db.scalars(
            select(ThresholdVersion)
            .where(ThresholdVersion.owner_id == owner_id)
            .order_by(
                ThresholdVersion.metric,
                ThresholdVersion.effective_from,
                ThresholdVersion.id,
            )
        ).all()
    )


def export_workout(
    db: Session,
    owner_id: UUID,
    plan_id: UUID,
    workout_id: UUID,
    *,
    fmt: ExportFormat,
    device: str,
    acknowledge_warnings: bool = False,
) -> tuple[bytes, str, str]:
    workout = get_workout(db, owner_id, plan_id, workout_id)
    if workout is None:
        raise LookupError("workout not found")
    thresholds = thresholds_on(db, owner_id, workout.scheduled_date)
    parsed = workout_dsl.parse_workout(workout.workout_dsl, workout.sport, thresholds)
    report = device_compatibility.check_workout(parsed, device)
    if not report.compatible:
        raise ExportBlocked(report, requires_ack=False)
    if report.warnings and not acknowledge_warnings:
        raise ExportBlocked(report, requires_ack=True)

    filename = f"{workout.scheduled_date.isoformat()}-{workout.name}.{fmt}".replace(
        " ", "_"
    )
    if fmt == "fit":
        sport = _SPORT_TO_CORE.get(parsed.sport)
        if sport is None:
            raise workout_dsl.WorkoutDslError("strength workouts have no FIT export")
        data = endurance_core.encode_fit_workout(
            workout.name,
            cast(Any, sport),
            cast(Any, workout_dsl.to_core_steps(parsed.steps)),
            created_unix_sec=int(datetime.now(UTC).timestamp()),
        )
        return data, _MEDIA_TYPES[fmt], filename
    if fmt == "ics":
        if parsed.duration_sec is None:
            raise workout_dsl.WorkoutDslError("duration is required for calendar export")
        start = datetime.combine(workout.scheduled_date, time.min, tzinfo=UTC)
        data = endurance_core.export_ics(
            f"{workout.id}@endurance-hunters",
            workout.name,
            int(start.timestamp()),
            parsed.duration_sec,
            int(datetime.now(UTC).timestamp()),
        ).encode()
        return data, _MEDIA_TYPES[fmt], filename
    if fmt == "erg":
        # ERG stores absolute watts. Only resolved steps may use this scale.
        scale = thresholds.ftp_watts or 1.0
        power = workout_dsl.power_steps(parsed, scale, require_watts=True)
        return (endurance_core.export_erg(workout.name, cast(Any, power), scale).encode(),
                _MEDIA_TYPES[fmt], filename)
    power = cast(Any, workout_dsl.power_steps(parsed, thresholds.ftp_watts))
    if fmt == "zwo":
        text_payload = endurance_core.export_zwo(workout.name, power)
    else:
        text_payload = endurance_core.export_mrc(workout.name, power)
    return text_payload.encode(), _MEDIA_TYPES[fmt], filename


def workout_dict(workout: PlannedWorkout) -> dict[str, object]:
    payload = _workout_payload(workout)
    payload["plan_id"] = str(workout.plan_id)
    payload["created_at"] = workout.created_at.isoformat()
    payload["updated_at"] = workout.updated_at.isoformat()
    return payload


def plan_dict(plan: MacroCycle) -> dict[str, object]:
    return {
        "id": str(plan.id),
        "name": plan.name,
        "goal": plan.goal,
        "experience": plan.experience,
        "season_structure": plan.season_structure,
        "intensity_distribution": plan.intensity_distribution,
        "workout_focus": plan.workout_focus,
        "start_date": plan.start_date.isoformat(),
        "end_date": plan.end_date.isoformat(),
        "created_at": plan.created_at.isoformat(),
        "updated_at": plan.updated_at.isoformat(),
    }


def threshold_dict(row: ThresholdVersion) -> dict[str, object]:
    return {
        "id": str(row.id),
        "metric": row.metric,
        "value": row.value,
        "effective_from": row.effective_from.isoformat(),
        "source": row.source,
        "basis": row.basis,
        "created_at": row.created_at.isoformat(),
    }


def parsed_summary(parsed: workout_dsl.ParsedWorkout) -> dict[str, object]:
    """Expose resolved targets for previews without leaking personal data."""
    return {
        "duration_sec": parsed.duration_sec,
        "distance_m": parsed.distance_m,
        "primary": asdict(parsed.primary),
        "steps": [
            {
                "kind": step.kind,
                "seconds": step.seconds,
                "meters": step.meters,
                "count": step.count,
                "target": asdict(step.target),
            }
            for step in parsed.steps
        ],
    }
