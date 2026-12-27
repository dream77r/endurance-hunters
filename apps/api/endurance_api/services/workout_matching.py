"""Plan and activity links, computed without changing workout status."""

from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from datetime import date, datetime, time
from math import inf
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity
from endurance_api.models.planning import PlannedWorkout, WorkoutMatch

DISCIPLINES = {"running": "run", "cycling": "bike", "swimming": "swim", "strength": "strength"}


def match_workouts(
    workouts: Iterable[PlannedWorkout], activities: Iterable[Activity], zone: ZoneInfo,
    overrides: Mapping[UUID, UUID | None] | None = None,
) -> dict[UUID, UUID]:
    """Map workout IDs across seasons to visible activity IDs, once per side.

    Reserve valid manual pairs and exclude unlinked workouts.
    Greedily take completed sessions first, then the closest known duration
    within each owner, local date and sport. IDs settle ties independently of SQL order.
    """
    groups: dict[tuple[UUID, date, str], list[Activity]] = defaultdict(list)
    for a in activities:
        if a.merged_into_id is None and a.start_at is not None:
            groups[a.owner_id, a.start_at.astimezone(zone).date(), a.sport].append(a)

    candidates = []
    matches: dict[UUID, UUID] = {}
    used: set[UUID] = set()
    for w in workouts:
        if w.status == "skipped" or w.sport not in DISCIPLINES:
            continue
        key = (w.owner_id, w.scheduled_date, DISCIPLINES[w.sport])
        for a in groups.get(key, []):
            if overrides and w.id in overrides:
                if a.id == overrides[w.id] and a.id not in used:
                    matches[w.id] = a.id
                    used.add(a.id)
                continue
            distance = inf
            if w.duration_sec is not None and a.duration_sec is not None:
                distance = abs(w.duration_sec - a.duration_sec)
            candidates.append((w.status != "completed", distance, w.id, a.id))

    for _, _, workout_id, activity_id in sorted(candidates):
        if workout_id not in matches and activity_id not in used:
            matches[workout_id] = activity_id
            used.add(activity_id)
    return matches


def compatible(w: PlannedWorkout, a: Activity, zone: ZoneInfo) -> bool:
    """Use the same eligibility rules for a single proposed manual pair."""
    return bool(match_workouts([w], [a], zone))


def plan_query(owner: UUID, start: date, end: date, *, include_skipped: bool = False):
    """Adherence denominator across all seasons, inclusive local dates."""
    query = select(PlannedWorkout).where(
        PlannedWorkout.owner_id == owner,
        PlannedWorkout.scheduled_date.between(start, end),
    )
    return query if include_skipped else query.where(PlannedWorkout.status != "skipped")


def morning_query(owner: UUID, day: date):
    """Today's selectable workouts across all seasons."""
    return select(PlannedWorkout).where(
        PlannedWorkout.owner_id == owner,
        PlannedWorkout.scheduled_date == day,
        PlannedWorkout.status == "planned",
    )


def activity_query(owner: UUID, start: date, end: date, zone: ZoneInfo):
    """Canonical facts within inclusive local dates, before audience filters."""
    return select(Activity).where(
        Activity.owner_id == owner,
        Activity.merged_into_id.is_(None),
        Activity.start_at.between(
            datetime.combine(start, time.min, zone),
            # A rollback at midnight can repeat the last hour of the end date.
            datetime.combine(end, time.max, zone).replace(fold=1),
        ),
    )


def load_choices(
    db: Session, owner: UUID, workouts: Iterable[PlannedWorkout],
) -> dict[UUID, WorkoutMatch]:
    ids = [w.id for w in workouts]
    if not ids:
        return {}
    rows = db.scalars(select(WorkoutMatch).where(
        WorkoutMatch.owner_id == owner, WorkoutMatch.workout_id.in_(ids)
    ))
    return {c.workout_id: c for c in rows}


def match_overrides(choices: Mapping[UUID, WorkoutMatch]) -> dict[UUID, UUID | None]:
    return {k: c.activity_id for k, c in choices.items() if c.mode != "auto"}


def completed_ids(
    workouts: Sequence[PlannedWorkout], activities: Iterable[Activity], zone: ZoneInfo,
    choices: Mapping[UUID, WorkoutMatch] | None = None, *, require_activity: bool = False,
) -> set[UUID]:
    """Credit each session once. Competitions require an eligible pair even for completed."""
    matched = match_workouts(workouts, activities, zone, match_overrides(choices or {}))
    credited = set(matched)
    if not require_activity:
        credited.update(w.id for w in workouts if w.status == "completed")
    return credited
