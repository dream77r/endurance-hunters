"""Achievement engine: competition, milestone and healthy-discipline awards.

Awards are idempotent per ``(athlete, key, local date)``.  The "green week"
award needs a completed share of at least 90% of planned workouts, no weekly
actual load above the plan by more than 12% and no failed recovery check-in
(fatigue 5 of 5) inside that local week.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity
from endurance_api.models.planning import PlannedWorkout, WorkoutMatch
from endurance_api.models.social import Challenge, ChallengeEntry, UserAchievement
from endurance_api.models.wellness import SubjectiveCheckin
from endurance_api.services.challenges import compute_progress
from endurance_api.services.ingestion import shareable
from endurance_api.services.workout_matching import (
    activity_query,
    completed_ids,
    load_choices,
    plan_query,
)

GREEN_WEEK_KEY = "green_week_90pct"
GREEN_WEEK_MIN_RATIO = 0.9
GREEN_WEEK_MAX_OVERRUN = 0.12


@dataclass(frozen=True)
class Achievement:
    key: str
    category: str
    title_ru: str
    title_en: str


CATALOG: tuple[Achievement, ...] = (
    Achievement(
        "challenge_finisher",
        "competition",
        "Финишёр челленджа",
        "Challenge finisher",
    ),
    Achievement(
        "first_century_ride",
        "milestone",
        "Первая сотня на велосипеде",
        "First 100 km ride",
    ),
    Achievement(
        "marathon_finisher",
        "milestone",
        "Марафонская дистанция",
        "Marathon distance",
    ),
    Achievement(
        GREEN_WEEK_KEY,
        "smart_discipline",
        "Неделя в зелёной зоне",
        "Green-zone week",
    ),
)


def lock(db: Session, owner_id: UUID) -> None:
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"achievements:{owner_id}"},
    )


def week_window(week_start: date) -> tuple[date, date]:
    monday = week_start - timedelta(days=week_start.weekday())
    return monday, monday + timedelta(days=6)


def _award(
    db: Session,
    owner_id: UUID,
    key: str,
    awarded_on: date,
    details: dict[str, object],
) -> bool:
    category = next(item.category for item in CATALOG if item.key == key)
    inserted = db.scalar(
        insert(UserAchievement)
        .values(
            owner_id=owner_id,
            achievement_key=key,
            category=category,
            awarded_on=awarded_on,
            details=details,
        )
        .on_conflict_do_nothing(
            index_elements=["owner_id", "achievement_key", "awarded_on"]
        )
        .returning(UserAchievement.id)
    )
    return inserted is not None


def completed_workout_count(
    planned: Sequence[PlannedWorkout],
    activities: Sequence[Activity],
    *,
    zone: ZoneInfo,
    choices: Mapping[UUID, WorkoutMatch] | None = None,
) -> int:
    """Count explicit completions and matches once per workout."""
    return len(completed_ids(planned, activities, zone, choices))


def _green_week(
    db: Session, owner_id: UUID, week_start: date, end: date, zone: ZoneInfo
) -> bool:
    # Keep the existing load budget separate from the adherence denominator.
    sessions = db.scalars(plan_query(owner_id, week_start, end, include_skipped=True)).all()
    planned = [w for w in sessions if w.status != "skipped"]
    if not planned:
        return False
    activities = db.scalars(activity_query(owner_id, week_start, end, zone)).all()
    choices = load_choices(db, owner_id, planned)
    completed = completed_workout_count(planned, activities, zone=zone, choices=choices)
    if completed / len(planned) < GREEN_WEEK_MIN_RATIO:
        return False
    planned_duration = sum(workout.duration_sec or 0.0 for workout in sessions)
    actual_duration = sum(
        activity.duration_sec or 0.0
        for activity in activities
        if activity.start_at is not None
        and week_start <= activity.start_at.astimezone(zone).date() <= end
    )
    if planned_duration > 0 and actual_duration > planned_duration * (
        1 + GREEN_WEEK_MAX_OVERRUN
    ):
        return False
    failed_recovery = db.scalar(
        select(SubjectiveCheckin.id)
        .where(
            SubjectiveCheckin.owner_id == owner_id,
            SubjectiveCheckin.local_date.between(week_start, end),
            SubjectiveCheckin.fatigue >= 5,
        )
        .limit(1)
    )
    if failed_recovery is not None:
        return False
    return _award(
        db,
        owner_id,
        GREEN_WEEK_KEY,
        end,
        {
            "planned": len(planned),
            "completed": completed,
            "ratio": round(completed / len(planned), 3),
            "actual_duration_sec": actual_duration,
            "planned_duration_sec": planned_duration,
        },
    )


def evaluate(
    db: Session,
    owner_id: UUID,
    *,
    week_start: date | None = None,
    timezone_name: str = "UTC",
) -> list[dict[str, object]]:
    """Award everything earned as of now and return only the new awards."""
    zone = ZoneInfo(timezone_name)
    as_of = datetime.now(UTC).astimezone(zone).date()
    start, end = week_window(week_start or as_of)
    lock(db, owner_id)
    awarded: list[dict[str, object]] = []
    if _green_week(db, owner_id, start, end, zone):
        awarded.append({"achievement_key": GREEN_WEEK_KEY, "category": "smart_discipline"})

    activities = db.scalars(
        select(Activity).where(
            Activity.owner_id == owner_id,
            Activity.merged_into_id.is_(None),
            Activity.start_at <= datetime.now(UTC),
        )
    ).all()
    centuries = [
        activity
        for activity in activities
        if activity.sport == "bike"
        and activity.start_at is not None
        and (activity.distance_m or 0.0) >= 100_000
    ]
    if centuries:
        first = min(centuries, key=lambda item: item.start_at or datetime.min)
        assert first.start_at is not None
        if _award(
            db,
            owner_id,
            "first_century_ride",
            first.start_at.astimezone(zone).date(),
            {"distance_m": first.distance_m},
        ):
            awarded.append(
                {"achievement_key": "first_century_ride", "category": "milestone"}
            )
    marathons = [
        activity
        for activity in activities
        if activity.sport == "run"
        and activity.start_at is not None
        and (activity.distance_m or 0.0) >= 42_195
    ]
    if marathons:
        first = min(marathons, key=lambda item: item.start_at or datetime.min)
        assert first.start_at is not None
        if _award(
            db,
            owner_id,
            "marathon_finisher",
            first.start_at.astimezone(zone).date(),
            {"distance_m": first.distance_m},
        ):
            awarded.append(
                {"achievement_key": "marathon_finisher", "category": "milestone"}
            )
    finished = db.scalar(
        select(ChallengeEntry.id)
        .where(
            ChallengeEntry.athlete_id == owner_id,
            ChallengeEntry.completed.is_(True),
        )
        .limit(1)
    )
    if finished is not None and _award(
        db, owner_id, "challenge_finisher", as_of, {}
    ):
        awarded.append({"achievement_key": "challenge_finisher", "category": "competition"})
    return awarded


def catalog_for(db: Session, owner_id: UUID, earned: set[str]) -> list[dict[str, object]]:
    # Private workouts still count in the diary. Require current public
    # eligibility for a distance poster, including historical awards.
    allowed = set(earned)
    if "challenge_finisher" in earned:
        completed = db.scalars(
            select(Challenge).join(ChallengeEntry, ChallengeEntry.challenge_id == Challenge.id)
            .where(ChallengeEntry.athlete_id == owner_id, ChallengeEntry.completed.is_(True))
        )
        if not any(compute_progress(db, c, owner_id) >= c.target_value for c in completed):
            allowed.discard("challenge_finisher")
    for key, sport, target in (
        ("first_century_ride", "bike", 100_000), ("marathon_finisher", "run", 42_195)
    ):
        if key in allowed and not db.scalar(shareable(owner_id).where(
            Activity.sport == sport, Activity.distance_m >= target
        ).exists().select()):
            allowed.remove(key)
    return [
        {
            "key": item.key,
            "category": item.category,
            "title": {"ru": item.title_ru, "en": item.title_en},
            "earned": item.key in earned,
            "can_share": item.key in allowed,
        }
        for item in CATALOG
    ]


def earned(db: Session, owner_id: UUID) -> list[dict[str, object]]:
    rows = db.scalars(
        select(UserAchievement)
        .where(UserAchievement.owner_id == owner_id)
        .order_by(UserAchievement.awarded_on.desc(), UserAchievement.created_at.desc())
    ).all()
    return [
        {
            "achievement_key": row.achievement_key,
            "category": row.category,
            "awarded_on": row.awarded_on,
            "details": row.details,
        }
        for row in rows
    ]
