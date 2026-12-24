"""Preview, persist and decide plan changes under the existing athlete lock."""

from datetime import UTC, date, datetime
from typing import Annotated, Any, Literal, cast
from uuid import UUID

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, TypeAdapter
from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.models.api_tokens import ApiToken, PlanProposal
from endurance_api.models.planning import PlannedWorkout, PlanRevisionSnapshot
from endurance_api.services import guardrails, planning, workout_dsl
from endurance_api.services import methodology_catalog as catalog

Sport = Literal["running", "cycling", "swimming", "strength"]


class Change(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plan_id: UUID
    summary: str | None = Field(default=None, min_length=1, max_length=280)
    season_structure: catalog.SeasonStructure | None = Field(
        default=None,
        description="Method used by the proposed change; does not replace the plan axis.",
    )
    intensity_distribution: catalog.IntensityDistribution | None = Field(
        default=None, description="Intensity method used by the proposed change."
    )
    override: bool = False
    override_reason: str | None = Field(default=None, max_length=280)


class Shift(Change):
    operation: Literal["shift_plan"]
    weeks: int = Field(ge=1, le=12)


class AddWorkout(Change):
    operation: Literal["add_workout"]
    scheduled_date: date
    sport: Sport
    name: str = Field(min_length=1, max_length=120)
    workout_dsl: str = Field(
        min_length=1,
        max_length=4000,
        description=(
            "Workout DSL. Use '45m Z2' for a zone target or '45m 150-170W' "
            "to keep an explicit power range exactly as requested."
        ),
    )


class EditWorkout(Change):
    operation: Literal["edit_workout"]
    workout_id: UUID
    scheduled_date: date | None = None
    sport: Sport | None = None
    name: str | None = Field(default=None, min_length=1, max_length=120)
    workout_dsl: str | None = Field(
        default=None,
        min_length=1,
        max_length=4000,
        description=(
            "Workout DSL. Use '45m Z2' for a zone target or '45m 150-170W' "
            "to keep an explicit power range exactly as requested."
        ),
    )
    status: Literal["planned", "skipped"] | None = None


class WeekWorkoutItem(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scheduled_date: date
    sport: Sport
    name: str = Field(min_length=1, max_length=120)
    workout_dsl: str = Field(
        min_length=1,
        max_length=4000,
        description=(
            "Workout DSL. Use '45m Z2' for a zone target or '45m 150-170W' "
            "to keep an explicit power range exactly as requested."
        ),
    )


class PlanWeek(Change):
    operation: Literal["plan_week"]
    items: list[WeekWorkoutItem] = Field(min_length=1, max_length=14)
    replace_dates: list[date] = Field(default_factory=list, max_length=14)


ProposalVariant = Shift | AddWorkout | EditWorkout | PlanWeek
ProposalInput = Annotated[ProposalVariant, Field(discriminator="operation")]
PROPOSAL = TypeAdapter[ProposalVariant](ProposalInput)


def _workout_preview(workout: PlannedWorkout) -> dict[str, Any]:
    return {
        "workout_id": str(workout.id) if workout.id else None,
        "scheduled_date": workout.scheduled_date.isoformat(),
        "name": workout.name,
        "sport": workout.sport,
        "workout_dsl": workout.workout_dsl,
        "duration_sec": workout.duration_sec,
        "distance_m": workout.distance_m,
        "target_power_watts": workout.target_power_watts,
        "target_pace_sec_km": workout.target_pace_sec_km,
        "target_hr_bpm": workout.target_hr_bpm,
        "status": workout.status,
    }


def _preview_plan_week(
    db: Session, owner: UUID, plan_id: UUID, change: PlanWeek
) -> tuple[dict[str, Any], list[str], list[PlannedWorkout], list[PlannedWorkout]]:
    plan = planning.get_plan(db, owner, plan_id)
    if plan is None:
        raise HTTPException(404, "Plan not found")

    replace_set = set(change.replace_dates)
    existing_all = list(
        db.scalars(
            select(PlannedWorkout)
            .where(PlannedWorkout.owner_id == owner, PlannedWorkout.status == "planned")
            .order_by(PlannedWorkout.scheduled_date, PlannedWorkout.id)
        ).all()
    )
    replaced = [
        w
        for w in existing_all
        if w.plan_id == plan.id and w.scheduled_date in replace_set
    ]

    drafts: list[PlannedWorkout] = []
    for item in change.items:
        if not (plan.start_date <= item.scheduled_date <= plan.end_date):
            raise ValueError("workout outside plan")
        thresholds = planning.thresholds_on(db, owner, item.scheduled_date)
        parsed = workout_dsl.parse_workout(item.workout_dsl, item.sport, thresholds)
        draft = PlannedWorkout(
            owner_id=owner,
            plan_id=plan.id,
            scheduled_date=item.scheduled_date,
            sport=parsed.sport,
            name=item.name,
            workout_dsl=item.workout_dsl,
            status="planned",
            load_override_reason=change.override_reason if change.override else None,
        )
        planning._apply_parsed(draft, parsed)
        drafts.append(draft)

    warnings = planning.validate_week_changes(
        existing_all, replaced, drafts,
        override=change.override, override_reason=change.override_reason,
    )

    total_duration_sec = sum(d.duration_sec or 0.0 for d in drafts)
    preview = {
        "before_items": [_workout_preview(w) for w in replaced],
        "after_items": [_workout_preview(d) for d in drafts],
        "replaced_count": len(replaced),
        "added_count": len(drafts),
        "total_duration_sec": total_duration_sec,
    }
    return preview, warnings, replaced, drafts


def _preview_edit_workout(
    db: Session, owner: UUID, plan_id: UUID, change: EditWorkout
) -> tuple[dict[str, Any], list[str], PlannedWorkout, PlannedWorkout | None]:
    workout = planning.get_workout(db, owner, plan_id, change.workout_id)
    if workout is None:
        raise HTTPException(404, "Workout not found")
    if workout.status == "completed":
        raise HTTPException(409, "Completed workouts cannot be edited")

    before = _workout_preview(workout)
    target_status = change.status or workout.status
    if target_status == "skipped":
        after = {
            **before,
            "scheduled_date": (change.scheduled_date or workout.scheduled_date).isoformat(),
            "name": change.name or workout.name,
            "status": "skipped",
        }
        return {"before": before, "after": after}, [], workout, None

    draft, warnings = planning.prepare_workout(
        db,
        owner,
        plan_id,
        scheduled_date=change.scheduled_date or workout.scheduled_date,
        sport=change.sport or workout.sport,
        name=change.name or workout.name,
        workout_dsl_text=(
            change.workout_dsl if change.workout_dsl is not None else workout.workout_dsl
        ),
        override=change.override,
        override_reason=change.override_reason,
        replacing_id=workout.id,
    )
    after = {**_workout_preview(draft), "workout_id": str(workout.id)}
    return {"before": before, "after": after}, warnings, workout, draft


def _preview(db: Session, owner: UUID, change: ProposalVariant):
    planning.lock_athlete(db, owner)
    plan = planning.get_plan(db, owner, change.plan_id)
    if plan is None:
        raise HTTPException(404, "Plan not found")
    experience = cast(catalog.Experience, plan.experience)
    season = cast(catalog.SeasonStructure, plan.season_structure)
    intensity = cast(catalog.IntensityDistribution, plan.intensity_distribution)
    violations = guardrails.authoring_violations(experience, season, intensity)
    if not violations and (change.season_structure or change.intensity_distribution):
        violations = guardrails.authoring_violations(
            experience,
            change.season_structure or season,
            change.intensity_distribution or intensity,
        )
    if violations:
        raise planning.GuardrailBlocked(violations)
    warnings: list[str] = []
    if isinstance(change, Shift):
        workouts = [w for w in planning.list_workouts(db, owner, plan.id) if w.status == "planned"]
        violation = planning.shift_load_violation(
            db, owner, workouts, change.weeks, override=False, override_reason=None
        )
        if violation:
            if not change.override or not (change.override_reason or "").strip():
                raise planning.GuardrailBlocked([violation])
            warnings.append(violation.code)
        preview = planning.preview_shift(db, owner, plan.id, change.weeks)
        return preview, warnings
    if isinstance(change, EditWorkout):
        preview, warnings, _, _ = _preview_edit_workout(db, owner, plan.id, change)
        return preview, warnings
    if isinstance(change, PlanWeek):
        preview, warnings, _, _ = _preview_plan_week(db, owner, plan.id, change)
        return preview, warnings
    workout, warnings = planning.prepare_workout(
        db,
        owner,
        plan.id,
        scheduled_date=change.scheduled_date,
        sport=change.sport,
        name=change.name,
        workout_dsl_text=change.workout_dsl,
        override=change.override,
        override_reason=change.override_reason,
    )
    return {
        "before": None,
        "after": {
            "scheduled_date": change.scheduled_date.isoformat(),
            "name": workout.name,
            "sport": workout.sport,
            "workout_dsl": workout.workout_dsl,
            "duration_sec": workout.duration_sec,
            "distance_m": workout.distance_m,
            "target_power_watts": workout.target_power_watts,
            "target_pace_sec_km": workout.target_pace_sec_km,
            "target_hr_bpm": workout.target_hr_bpm,
        },
    }, warnings


def public_proposal(row: PlanProposal) -> dict[str, Any]:
    return {
        k: getattr(row, k)
        for k in (
            "id",
            "plan_id",
            "operation",
            "summary",
            "status",
            "diff_payload",
            "guardrail_warnings",
            "applied_snapshot_id",
            "created_at",
            "decided_at",
        )
    }


def _require_coach_role(
    db: Session, owner: UUID, change: ProposalVariant, role: str
) -> None:
    """Mirror calendar editing grants for a coach's scoped token."""
    if role in ("owner", "head"):
        return
    if role not in ("running", "cycling", "swimming", "strength"):
        raise HTTPException(403, "No editing grant")
    if isinstance(change, Shift):
        raise HTTPException(403, "No editing grant for this discipline")
    if isinstance(change, AddWorkout):
        if change.sport != role:
            raise HTTPException(403, "No editing grant for this discipline")
        return
    if isinstance(change, EditWorkout):
        if change.sport is not None and change.sport != role:
            raise HTTPException(403, "No editing grant for this discipline")
        workout = planning.get_workout(db, owner, change.plan_id, change.workout_id)
        if workout is not None and workout.sport != role:
            raise HTTPException(403, "No editing grant for this discipline")
        return
    if any(item.sport != role for item in change.items):
        raise HTTPException(403, "No editing grant for this discipline")
    if change.replace_dates:
        replaced = db.scalars(
            select(PlannedWorkout).where(
                PlannedWorkout.owner_id == owner,
                PlannedWorkout.plan_id == change.plan_id,
                PlannedWorkout.status == "planned",
                PlannedWorkout.scheduled_date.in_(change.replace_dates),
            )
        ).all()
        if any(workout.sport != role for workout in replaced):
            raise HTTPException(403, "No editing grant for this discipline")


def propose(
    db: Session,
    token: ApiToken,
    change: ProposalVariant,
    *,
    target_athlete_id: UUID | None = None,
    role: str = "owner",
):
    owner = target_athlete_id or token.owner_id
    if role != "owner":
        _require_coach_role(db, owner, change, role)
    preview, warnings = _preview(db, owner, change)
    row = PlanProposal(
        owner_id=owner,
        token_id=token.id,
        plan_id=change.plan_id,
        operation=change.operation,
        status="pending",
        summary=change.summary or change.operation,
        diff_payload={"request": change.model_dump(mode="json"), "preview": preview},
        guardrail_warnings=warnings,
    )
    db.add(row)
    db.flush()
    return public_proposal(row)


def propose_for_owner(db: Session, owner: UUID, change: ProposalVariant):
    """Create a pending plan proposal directly for an authenticated owner (e.g. built-in coach)."""
    preview, warnings = _preview(db, owner, change)
    row = PlanProposal(
        owner_id=owner,
        token_id=None,
        plan_id=change.plan_id,
        operation=change.operation,
        status="pending",
        summary=change.summary or change.operation,
        diff_payload={"request": change.model_dump(mode="json"), "preview": preview},
        guardrail_warnings=warnings,
    )
    db.add(row)
    db.flush()
    return public_proposal(row)


def decide(
    db: Session,
    owner: UUID,
    proposal_id: UUID,
    *,
    apply: bool,
    selected_dates: list[date] | None = None,
):
    planning.lock_athlete(db, owner)
    row = db.scalar(
        select(PlanProposal)
        .where(PlanProposal.id == proposal_id, PlanProposal.owner_id == owner)
        .with_for_update()
    )
    if row is None:
        raise HTTPException(404, "Proposal not found")
    if row.status != "pending":
        raise HTTPException(409, "Proposal already decided")
    if apply:
        change = PROPOSAL.validate_python(row.diff_payload["request"])
        partial_dates: set[date] | None = None
        if selected_dates is not None and isinstance(change, PlanWeek):
            partial_dates = set(selected_dates)
            if not partial_dates:
                raise HTTPException(422, "Select at least one day to apply")
            filtered_items = [
                item for item in change.items if item.scheduled_date in partial_dates
            ]
            if not filtered_items:
                raise HTTPException(422, "No workouts match the selected dates")
            filtered_replace = [d for d in change.replace_dates if d in partial_dates]
            effective_change = change.model_copy(
                update={"items": filtered_items, "replace_dates": filtered_replace}
            )
        else:
            effective_change = change
            preview, warnings = _preview(db, owner, change)
            if preview != row.diff_payload["preview"] or warnings != row.guardrail_warnings:
                raise HTTPException(409, "Plan changed. Request a new preview.")
        if isinstance(effective_change, Shift):
            result = planning.apply_shift(
                db,
                owner,
                row.plan_id,
                effective_change.weeks,
                snapshot_operation="ai_proposal_shift",
                override=effective_change.override,
                override_reason=effective_change.override_reason,
            )
            row.applied_snapshot_id = UUID(str(result["snapshot_id"]))
        elif isinstance(effective_change, EditWorkout):
            _, _, workout, draft = _preview_edit_workout(
                db, owner, row.plan_id, effective_change
            )
            snapshot = PlanRevisionSnapshot(
                owner_id=owner,
                plan_id=row.plan_id,
                operation="ai_proposal_edit_workout",
                payload={
                    "workouts": [planning._workout_payload(workout)],
                    "edited_workout_id": str(workout.id),
                },
            )
            db.add(snapshot)
            if draft is None:
                workout.status = "skipped"
                if effective_change.scheduled_date:
                    workout.scheduled_date = effective_change.scheduled_date
                if effective_change.name:
                    workout.name = effective_change.name
            else:
                workout.scheduled_date = draft.scheduled_date
                workout.sport = draft.sport
                workout.name = draft.name
                workout.workout_dsl = draft.workout_dsl
                workout.duration_sec = draft.duration_sec
                workout.distance_m = draft.distance_m
                workout.target_power_watts = draft.target_power_watts
                workout.target_pace_sec_km = draft.target_pace_sec_km
                workout.target_hr_bpm = draft.target_hr_bpm
                workout.status = "planned"
                workout.load_override_reason = draft.load_override_reason
            workout.updated_at = datetime.now(UTC)
            db.flush()
            row.applied_snapshot_id = snapshot.id
        elif isinstance(effective_change, PlanWeek):
            _, _, replaced, drafts = _preview_plan_week(
                db, owner, row.plan_id, effective_change
            )
            before_payloads = [planning._workout_payload(w) for w in replaced]
            for old in replaced:
                db.delete(old)
            added_ids: list[str] = []
            for draft in drafts:
                db.add(draft)
                db.flush()
                added_ids.append(str(draft.id))
            snapshot = PlanRevisionSnapshot(
                owner_id=owner,
                plan_id=row.plan_id,
                operation="ai_proposal_plan_week",
                payload={"workouts": before_payloads, "added_workout_ids": added_ids},
            )
            db.add(snapshot)
            db.flush()
            row.applied_snapshot_id = snapshot.id
        else:
            workout = planning.add_workout(
                db,
                owner,
                row.plan_id,
                scheduled_date=effective_change.scheduled_date,
                sport=effective_change.sport,
                name=effective_change.name,
                workout_dsl_text=effective_change.workout_dsl,
                override=effective_change.override,
                override_reason=effective_change.override_reason,
            )
            snapshot = PlanRevisionSnapshot(
                owner_id=owner,
                plan_id=row.plan_id,
                operation="ai_proposal_add_workout",
                payload={"added_workout_id": str(workout.id)},
            )
            db.add(snapshot)
            db.flush()
            row.applied_snapshot_id = snapshot.id
    row.status = "applied" if apply else "rejected"
    row.decided_at = datetime.now(UTC)
    db.flush()
    return public_proposal(row)
