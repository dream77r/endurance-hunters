"""Time alternatives. IDs identify calendar slots, source IDs their content."""

import hashlib
import json
from dataclasses import asdict
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal, cast
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.models.planning import PlannedWorkout, PlanRevisionSnapshot
from endurance_api.services import guardrails, planning, workout_dsl
from endurance_api.services import methodology_catalog as catalog
from endurance_api.services.workout_matching import (
    activity_query,
    load_choices,
    match_overrides,
    match_workouts,
    plan_query,
)

Minutes = Annotated[int, Field(strict=True, ge=0, le=1440)]


class Availability(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plan_id: UUID
    day: date = Field(alias="date")
    timezone: str = Field(min_length=1, max_length=128)
    today_id: UUID
    tomorrow_id: UUID | None = None
    available_minutes: Minutes
    tomorrow_minutes: Minutes | None = None


def _intense(w: PlannedWorkout) -> bool | None:
    """Only explicit zones establish intensity. Never infer it from the title."""
    steps = list(workout_dsl.parse_workout(w.workout_dsl, w.sport).steps)
    easy = False
    unknown = False
    while steps:
        step = steps.pop()
        if step.kind == "repeat":
            steps.extend(step.steps)
        elif step.kind != "rest":
            target = step.target
            zones = {target.zone, target.hr_zone}
            if zones & {"Z4", "Z5"}:
                return True
            if zones & {"Z1", "Z2"} and "+" not in step.label:
                easy = True
            else:
                unknown = True
    return False if easy and not unknown else None


def _summary(rows: list[PlannedWorkout]):
    flags = [_intense(w) for w in rows]
    return {
        "minutes": sum(w.duration_sec for w in rows if w.duration_sec is not None) / 60,
        "intense": None if None in flags else flags.count(True),
    }


def _slot(w: PlannedWorkout | None):
    if w is None:
        return None
    return dict(
        id=w.id,
        name=w.name,
        sport=w.sport,
        duration_sec=w.duration_sec,
        status=w.status,
        intense=_intense(w),
    )


def _choose(body: Availability, first: PlannedWorkout, second: PlannedWorkout | None):
    available = body.available_minutes * 60
    duration = first.duration_sec
    if duration is None or duration <= 0:
        raise HTTPException(409, "unknown_duration")
    if duration <= available:
        return "keep", "fits_today", [first, second]
    if second is None or second.sport != first.sport or _intense(second) is not False:
        return "skip", "no_selected_easy_pair", [None, second]
    fits_today = second.duration_sec is not None and 0 < second.duration_sec <= available
    if body.tomorrow_minutes is not None and duration <= body.tomorrow_minutes * 60:
        if fits_today:
            return "swap", "fits_both_days", [second, first]
        return "move", "fits_tomorrow_only", [None, first]
    if fits_today:
        return "replace", "only_easy_fits_today", [second, second]
    return "skip", "insufficient_time", [None, second]


def _context(db: Session, owner: UUID, body: Availability, zone: ZoneInfo):
    plan = planning.get_plan(db, owner, body.plan_id)
    if plan is None:
        raise HTTPException(404, "Unknown plan")
    today = body.day
    tomorrow = today + timedelta(days=1)
    monday = planning._week_start(today)
    week = timedelta(weeks=1)
    if tomorrow >= monday + week:
        raise HTTPException(409, "outside_week")
    if not plan.start_date <= today <= tomorrow <= plan.end_date:
        raise HTTPException(409, "outside_season")

    query = plan_query(
        owner, monday - week, monday + 2 * week - timedelta(days=1), include_skipped=True
    )
    rows = list(db.scalars(query.order_by(PlannedWorkout.id)))
    pair_days = [w for w in rows if today <= w.scheduled_date <= tomorrow]
    choices = load_choices(db, owner, pair_days)
    facts = sorted(db.scalars(activity_query(owner, today, tomorrow, zone)), key=lambda a: a.id)
    thresholds = {day: planning.thresholds_on(db, owner, day) for day in (today, tomorrow)}
    inputs = [
        owner,
        body.model_dump(mode="json"),
        planning.plan_dict(plan),
        [planning.workout_dict(w) for w in rows],
        [(a.id, a.start_at, a.sport, a.duration_sec) for a in facts],
        [(k, c.revision, c.mode, c.activity_id, c.timezone) for k, c in sorted(choices.items())],
        [asdict(t) for t in thresholds.values()],
        guardrails.WEEKLY_LOAD_JUMP_LIMIT,
    ]
    return plan, rows, choices, facts, thresholds, _digest(inputs)


def _digest(inputs: list[Any]) -> str:
    return hashlib.sha256(json.dumps(inputs, default=str, sort_keys=True).encode()).hexdigest()


def preview(db: Session, owner: UUID, body: Availability, zone: ZoneInfo):
    proposal, _ = _calculate(db, owner, body, zone)
    return proposal


def _calculate(db: Session, owner: UUID, body: Availability, zone: ZoneInfo):
    plan, rows, choices, facts, thresholds, state = _context(db, owner, body, zone)
    today = body.day
    tomorrow = today + timedelta(days=1)
    monday = planning._week_start(today)
    week = timedelta(weeks=1)
    pair_days = [w for w in rows if today <= w.scheduled_date <= tomorrow]
    overrides = match_overrides(choices)
    matches = match_workouts(pair_days, facts, zone, overrides)

    def select_slot(key: UUID, day: date):
        for w in pair_days:
            if w.id != key or w.plan_id != plan.id or w.scheduled_date != day:
                continue
            choice = choices.get(key)
            if w.status != "planned" or key in matches or (choice and choice.mode == "manual"):
                raise HTTPException(409, "session_unavailable")
            if w.intervals_event_ref is not None or w.load_override_reason is not None:
                raise HTTPException(409, "session_locked")
            return w
        raise HTTPException(404, "Unknown session")

    first = select_slot(body.today_id, today)
    second = select_slot(body.tomorrow_id, tomorrow) if body.tomorrow_id else None
    planned = [w for w in rows if w.status == "planned"]
    if any(w.duration_sec is None or w.duration_sec <= 0 for w in planned):
        raise HTTPException(409, "unknown_duration")
    current = [w for w in planned if monday <= w.scheduled_date < monday + week]
    action, reason, sources = _choose(body, first, second)
    replaced: list[PlannedWorkout] = []
    drafts: list[PlannedWorkout] = []
    days = []
    for day, slot, source in zip((today, tomorrow), (first, second), sources, strict=True):
        before = after = _slot(slot)
        if slot is not None and source is not slot:
            replaced.append(slot)
            if source is None:
                after = dict(before or {}, status="skipped")
            else:
                parsed = workout_dsl.parse_workout(
                    source.workout_dsl, source.sport, thresholds[day]
                )
                if parsed.duration_sec is None or parsed.duration_sec != source.duration_sec:
                    raise HTTPException(409, "duration_changed")
                draft = PlannedWorkout(
                    id=slot.id,
                    owner_id=owner,
                    plan_id=plan.id,
                    scheduled_date=day,
                    name=source.name,
                    sport=source.sport,
                    workout_dsl=source.workout_dsl,
                    status="planned",
                )
                planning._apply_parsed(draft, parsed)
                drafts.append(draft)
                after = _slot(draft)
        days.append(
            dict(
                date=day,
                before=before,
                after=after,
                version=slot.updated_at if slot else None,
                source_id=source.id if source else None,
            )
        )

    if replaced:
        violations = guardrails.authoring_violations(
            cast(catalog.Experience, plan.experience),
            cast(catalog.SeasonStructure, plan.season_structure),
            cast(catalog.IntensityDistribution, plan.intensity_distribution),
        )
        if violations:
            raise planning.GuardrailBlocked(violations)
        planning.validate_week_changes(planned, replaced, drafts)
    before_week = _summary(current)
    after_week = _summary([w for w in current if w not in replaced] + drafts)
    delta = after_week["minutes"] - before_week["minutes"]
    if delta > 0:
        raise HTTPException(409, "load_increase")

    after_pair = [w for w in pair_days if w not in replaced] + drafts
    if matches != match_workouts(after_pair, facts, zone, overrides):
        raise HTTPException(409, "match_changed")
    by_id = {w.id: w for w in drafts}
    changes = [(w, by_id.get(w.id)) for w in replaced]
    revision = _digest([state, action, days])
    proposal = dict(
        action=action,
        reason=reason,
        days=days,
        revision=revision,
        week=dict(start=monday, before=before_week, after=after_week, delta_minutes=delta),
    )
    return proposal, changes


class Confirmation(Availability):
    request_id: UUID
    confirmed: bool = Field(strict=True)
    revision: str = Field(pattern="^[0-9a-f]{64}$")
    action: Literal["keep", "swap", "replace", "move", "skip"]

    def selection(self):
        return Availability.model_validate(
            self.model_dump(by_alias=True, include=set(Availability.model_fields))
        )


def receipt(db: Session, owner: UUID, request_id: UUID):
    return db.scalar(
        select(PlanRevisionSnapshot).where(
            PlanRevisionSnapshot.owner_id == owner,
            PlanRevisionSnapshot.operation == "manual",
            PlanRevisionSnapshot.payload["availability_active"].as_boolean().is_not(None),
            PlanRevisionSnapshot.payload["request_id"].as_string() == str(request_id),
        )
    )


def result(row: PlanRevisionSnapshot):
    return {key: row.payload[key] for key in ("request_id", "preview", "undone")}


def _write(row: PlannedWorkout, values: dict[str, Any]):
    for field in (
        "name",
        "workout_dsl",
        "status",
        "duration_sec",
        "distance_m",
        "target_hr_bpm",
        "target_power_watts",
        "target_pace_sec_km",
    ):
        setattr(row, field, values[field])
    row.scheduled_date = date.fromisoformat(values["scheduled_date"])
    row.updated_at = datetime.now(UTC)


def apply(db: Session, owner: UUID, request: Confirmation, zone: ZoneInfo):
    body = request.selection()
    proposal, changes = _calculate(db, owner, body, zone)
    if proposal["revision"] != request.revision or proposal["action"] != request.action:
        raise HTTPException(409, "stale_preview")
    before = [planning._workout_payload(row) for row, _ in changes]
    for row, draft in changes:
        if draft is None:
            row.status = "skipped"
            row.updated_at = datetime.now(UTC)
        else:
            _write(row, planning._workout_payload(draft))
    db.flush()
    operation = PlanRevisionSnapshot(
        owner_id=owner,
        plan_id=body.plan_id,
        operation="manual",
        payload={
            "request_id": str(request.request_id),
            "availability_active": bool(changes),
            "request": request.model_dump(mode="json", by_alias=True),
            "preview": jsonable_encoder(proposal),
            "before": before,
            "state": _context(db, owner, body, zone)[-1],
            "undone": False,
        },
    )
    db.add(operation)
    db.flush()
    return result(operation)


def undo(
    db: Session, owner: UUID, operation: PlanRevisionSnapshot, body: Availability, zone: ZoneInfo
):
    payload = cast(dict[str, Any], operation.payload)
    if payload["availability_active"]:
        _, rows, _, _, _, state = _context(db, owner, body, zone)
        if state != payload["state"]:
            raise HTTPException(409, "calendar_changed")
        by_id = {str(w.id): w for w in rows if w.plan_id == body.plan_id}
        restored = []
        for item in payload["before"]:
            row = by_id[item["id"]]
            _write(row, item)
            restored.append(row)
        planning.validate_week_changes(
            [w for w in rows if w.status == "planned"], restored, restored
        )
        # The inverse must still yield exactly the same valid choice and matching.
        if preview(db, owner, body, zone)["action"] != payload["preview"]["action"]:
            raise HTTPException(409, "calendar_changed")
    operation.payload = dict(payload, undone=True, availability_active=False)
    db.flush()
    return result(operation)
