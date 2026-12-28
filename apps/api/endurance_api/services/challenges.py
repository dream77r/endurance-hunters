"""Challenge modes and reward showcase cards.

Scoring reads canonical activities only (``merged_into_id IS NULL``) so a file
imported twice or a triathlon parent with merged stages never counts twice.
Challenge dates are local to the goal timezone; the server clock never decides
whether an activity belongs to a day.  A challenge that requires a device file
ignores manual rows and provider imports without an archived original.
``moving_time_sec`` keeps time in motion apart from canonical elapsed
``duration_sec``: dedup still compares elapsed time, while a challenge scores
what the athlete actually moved.
"""

from __future__ import annotations

import hashlib
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import cast
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session, load_only

from endurance_api.models.activity import Activity, ActivitySample, ActivitySourceLink
from endurance_api.models.planning import PlannedWorkout
from endurance_api.models.social import Challenge, ChallengeEntry, ChallengeMark, Club
from endurance_api.models.wellness import DailyWellnessLog, DeviceSourcePriority
from endurance_api.services.ingestion import eligible_for_groups
from endurance_api.services.workout_matching import (
    activity_query,
    completed_ids,
    load_choices,
    plan_query,
)

SPORTS = {"run": "running", "bike": "cycling", "swim": "swimming"}
CHALLENGE_SPORTS = {value: key for key, value in SPORTS.items()}
DEFAULT_SPORTS = frozenset({"run", "bike", "swim"})
# Unified points per hour of canonical work; missing data contributes nothing.
LOAD_FACTOR = {"run": 1.15, "bike": 1.0, "swim": 0.85, "strength": 0.7}
DEFAULT_LOAD_FACTOR = 0.9


def lock(db: Session, key: str) -> None:
    """Serialize one challenge mutation before any row lock is taken."""
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": key},
    )


DAILY_MODES = {"steps", "step_days", "sleep", "habit"}


@dataclass(frozen=True)
class Score:
    value: float
    today_value: float | None = None
    marked_today: bool = False


def daily_scores(
    db: Session, challenge: Challenge, athletes: list[UUID], today: date,
) -> dict[UUID, Score]:
    """One value per local day. Manual corrections override the selected device."""
    end = min(today, challenge.ends_on)
    days: dict[UUID, dict[date, float]] = {athlete: {} for athlete in athletes}
    if challenge.mode != "habit":
        log, priority = DailyWellnessLog, DeviceSourcePriority
        metric = "sleep_duration_minutes" if challenge.mode == "sleep" else "steps"
        # Same precedence as the state window, including the alphabetical fallback.
        rows = db.execute(
            select(log.owner_id, log.local_date, log.value)
            .outerjoin(priority, (priority.owner_id == log.owner_id)
                       & (priority.provider == log.provider))
            .where(log.owner_id.in_(athletes), log.metric == metric,
                   log.local_date.between(challenge.starts_on, end))
            .order_by(log.owner_id, log.local_date, priority.position.nulls_last(), log.provider)
        )
        for owner, day, value in rows:
            days[owner].setdefault(day, value)
    marked: set[UUID] = set()
    marks = db.scalars(select(ChallengeMark).where(
        ChallengeMark.challenge_id == challenge.id, ChallengeMark.athlete_id.in_(athletes),
        ChallengeMark.day.between(challenge.starts_on, end),
    ))
    for mark in marks:
        days[mark.athlete_id][mark.day] = mark.value
        if mark.day == today:
            marked.add(mark.athlete_id)
    scores: dict[UUID, Score] = {}
    for owner, values in days.items():
        if challenge.mode == "steps":
            total = sum(values.values())
        elif challenge.mode == "habit":
            total = len(values)
        else:
            threshold = challenge.daily_target
            assert threshold is not None
            total = sum(value >= threshold for value in values.values())
        scores[owner] = Score(total, values.get(today), owner in marked)
    return scores


def alias(athlete_id: UUID) -> str:
    return f"athlete-{str(athlete_id)[:8]}"


def allowed_sports(challenge: Challenge) -> frozenset[str]:
    if challenge.sport_filter:
        return frozenset({CHALLENGE_SPORTS[challenge.sport_filter]})
    return DEFAULT_SPORTS


def _merged_children(db: Session, canonical_ids: list[UUID]) -> dict[UUID, list[Activity]]:
    if not canonical_ids:
        return {}
    children = db.scalars(
        select(Activity)
        .where(Activity.merged_into_id.in_(canonical_ids))
        .order_by(Activity.created_at, Activity.id)
    ).all()
    grouped: dict[UUID, list[Activity]] = {}
    for child in children:
        if child.merged_into_id is not None:
            grouped.setdefault(child.merged_into_id, []).append(child)
    return grouped


def motion_seconds(activity: Activity, children: Sequence[Activity] = ()) -> float:
    """Time the athlete moved; resolves across a dedup group before fallback."""
    for member in (activity, *children):
        if member.moving_time_sec is not None:
            return member.moving_time_sec
    return activity.duration_sec or 0.0


def _file_activity_ids(db: Session, activity_ids: list[UUID]) -> set[UUID]:
    """Only an archived original proves a device file; a bare link is not enough."""
    if not activity_ids:
        return set()
    return set(
        db.scalars(
            select(ActivitySourceLink.activity_id).where(
                ActivitySourceLink.activity_id.in_(activity_ids),
                ActivitySourceLink.source == "file",
                ActivitySourceLink.artifact_id.is_not(None),
            )
        ).all()
    )


def _indoor_ids(
    db: Session,
    activities: list[Activity],
    children_by_canonical: dict[UUID, list[Activity]] | None = None,
) -> set[UUID]:
    """Indoor means no located point across the canonical activity and merged children."""
    if not activities:
        return set()
    member_ids = [
        member.id
        for activity in activities
        for member in (activity, *(children_by_canonical or {}).get(activity.id, ()))
    ]
    located = set(
        db.scalars(
            select(ActivitySample.activity_id)
            .where(
                ActivitySample.activity_id.in_(member_ids),
                ActivitySample.lat.is_not(None),
                ActivitySample.lon.is_not(None),
            )
            .distinct()
        ).all()
    )
    indoor: set[UUID] = set()
    for activity in activities:
        members = (activity, *(children_by_canonical or {}).get(activity.id, ()))
        if any(member.id in located for member in members):
            continue
        has_point = False
        for member in members:
            stream = member.relative_stream or {}
            if any(
                point.get("lat") is not None and point.get("lon") is not None
                for key in ("points", "untimed_points")
                for point in cast(list[dict[str, object]], stream.get(key) or [])
            ):
                has_point = True
                break
        if not has_point:
            indoor.add(activity.id)
    return indoor


def eligible_activities(
    db: Session, challenge: Challenge, athlete_id: UUID, *, zone: ZoneInfo | None = None
) -> list[Activity]:
    timezone = zone or ZoneInfo(challenge.timezone)
    query = activity_query(athlete_id, challenge.starts_on, challenge.ends_on, timezone)
    query = query.where(Activity.exclude_from_analytics.is_(False))
    if challenge.mode != "workouts" or challenge.sport_filter:
        query = query.where(Activity.sport.in_(allowed_sports(challenge)))
    if challenge.scope == "personal":
        query = query.where(Activity.start_at <= func.now())
    else:
        query = query.where(eligible_for_groups(athlete_id))
    if challenge.indoor_allowed:
        # Reading a list of goals must not fetch every workout's GPS stream.
        query = query.options(load_only(
            Activity.id, Activity.owner_id, Activity.merged_into_id, Activity.start_at,
            Activity.sport, Activity.distance_m, Activity.duration_sec, Activity.moving_time_sec,
        ))
    eligible = list(db.scalars(query.order_by(Activity.start_at, Activity.id)))
    if challenge.require_device_file:
        children_by_canonical = _merged_children(db, [activity.id for activity in eligible])
        member_ids = [
            member.id
            for activity in eligible
            for member in (activity, *children_by_canonical.get(activity.id, ()))
        ]
        file_ids = _file_activity_ids(db, member_ids)
        eligible = [
            activity
            for activity in eligible
            if any(
                member.id in file_ids
                for member in (activity, *children_by_canonical.get(activity.id, ()))
            )
        ]
    return eligible


def _recorded_ascent(db: Session, canonical_ids: list[UUID], *, personal: bool) -> float:
    """Choose the best covered recording per workout and sum adjacent uphill metres."""
    if not canonical_ids:
        return 0.0
    return float(db.scalar(text("""
        WITH samples AS (
            SELECT coalesce(a.merged_into_id,a.id) AS group_id, a.id, s.sampled_at, s.altitude_m,
                   lag(s.altitude_m) OVER recording AS previous_altitude,
                   lag(s.sampled_at) OVER recording AS previous_time
            FROM activities a JOIN activity_samples s ON s.activity_id = a.id
            WHERE coalesce(a.merged_into_id,a.id) = ANY(:ids)
              AND (:personal OR NOT a.auto_share_blocked)
            WINDOW recording AS (PARTITION BY a.id ORDER BY s.sampled_at)
        ), recordings AS (
            SELECT group_id, id, count(*) AS coverage,
                   sum(greatest(altitude_m - previous_altitude, 0)) AS ascent
            FROM samples
            WHERE sampled_at - previous_time = interval '1 second'
              AND altitude_m IS NOT NULL AND previous_altitude IS NOT NULL
            GROUP BY group_id,id
        ), selected AS (
            SELECT DISTINCT ON (group_id) ascent FROM recordings
            ORDER BY group_id, coverage DESC, id
        )
        SELECT coalesce(sum(ascent),0) FROM selected
    """), {"ids": canonical_ids, "personal": personal}) or 0)


def compute_progress(db: Session, challenge: Challenge, athlete_id: UUID) -> float:
    """The athlete's value for this challenge, in its own mode's units."""
    zone = ZoneInfo(challenge.timezone)
    if challenge.mode in DAILY_MODES:
        today = datetime.now(zone).date()
        return daily_scores(db, challenge, [athlete_id], today)[athlete_id].value
    activities = eligible_activities(db, challenge, athlete_id, zone=zone)
    children_by_canonical = (
        _merged_children(db, [activity.id for activity in activities])
        if not challenge.indoor_allowed or challenge.mode in ("moving_time", "normalized_load")
        else {}
    )
    if not challenge.indoor_allowed and challenge.mode != "plan_adherence":
        indoor = _indoor_ids(db, activities, children_by_canonical)
        activities = [activity for activity in activities if activity.id not in indoor]
    if challenge.mode == "workouts":
        return len(activities)
    if challenge.mode == "moving_time":
        return sum(
            motion_seconds(activity, children_by_canonical.get(activity.id, ()))
            for activity in activities
        )
    if challenge.mode == "normalized_load":
        return sum(
            motion_seconds(activity, children_by_canonical.get(activity.id, ()))
            / 3600
            * LOAD_FACTOR.get(activity.sport, DEFAULT_LOAD_FACTOR)
            * 60
            for activity in activities
        )
    if challenge.mode in ("mono_sport_distance", "mono_sport_elevation"):
        sport = CHALLENGE_SPORTS[challenge.sport_filter or ""]
        selected = [activity for activity in activities if activity.sport == sport]
        if challenge.mode == "mono_sport_elevation":
            return _recorded_ascent(
                db, [a.id for a in selected], personal=challenge.scope == "personal"
            )
        return sum(activity.distance_m or 0.0 for activity in selected)
    # plan_adherence uses only the activities admitted by this challenge.
    allowed_planned = {SPORTS[sport] for sport in allowed_sports(challenge)}
    planned = db.scalars(
        plan_query(athlete_id, challenge.starts_on, challenge.ends_on)
        .where(PlannedWorkout.sport.in_(allowed_planned))
    ).all()
    if not planned:
        return 0.0
    choices = load_choices(db, athlete_id, planned)
    done = completed_ids(planned, activities, zone, choices, require_activity=True)
    return len(done) / len(planned) * 100


def recompute(db: Session, challenge: Challenge, entry: ChallengeEntry) -> ChallengeEntry:
    entry.progress_value = compute_progress(db, challenge, entry.athlete_id)
    entry.completed = entry.progress_value >= challenge.target_value
    if (
        entry.completed
        and entry.sponsor_consent
        and challenge.reward_type is not None
        and entry.unlocked_promo_code is None
        and entry.unlocked_certificate_id is None
    ):
        if challenge.reward_type == "certificate":
            entry.unlocked_certificate_id = uuid4()
        else:
            # A UUIDv7 prefix is shared by every athlete created in the same
            # millisecond, so it cannot be the personal part of a promo code.
            token = hashlib.sha256(
                f"{challenge.id}:{entry.athlete_id}".encode()
            ).hexdigest()[:12].upper()
            template = challenge.reward_code_template or ""
            code = (
                template.replace("{athlete}", token)
                .replace("{slug}", challenge.slug)
                .replace("{challenge}", challenge.name)
            )
            if "{athlete}" not in template:
                code = f"{code}-{token}" if code else token
            entry.unlocked_promo_code = code or None
    entry.updated_at = datetime.now(UTC)
    db.flush()
    return entry


def join(
    db: Session,
    challenge: Challenge,
    athlete_id: UUID,
    *,
    sponsor_consent: bool,
) -> tuple[ChallengeEntry, bool]:
    lock(db, f"challenge:{challenge.id}")
    entry = db.scalar(
        select(ChallengeEntry)
        .where(
            ChallengeEntry.challenge_id == challenge.id,
            ChallengeEntry.athlete_id == athlete_id,
        )
        .with_for_update()
    )
    created = entry is None
    if entry is None:
        entry = ChallengeEntry(
            owner_id=challenge.owner_id,
            challenge_id=challenge.id,
            athlete_id=athlete_id,
            sponsor_consent=sponsor_consent,
            progress_value=0.0,
            completed=False,
        )
        db.add(entry)
        db.flush()
    else:
        entry.sponsor_consent = sponsor_consent
    recompute(db, challenge, entry)
    return entry, created


def current_scores(
    db: Session, challenge: Challenge, athletes: list[UUID],
) -> dict[UUID, Score]:
    if challenge.mode in DAILY_MODES:
        today = datetime.now(ZoneInfo(challenge.timezone)).date()
        return daily_scores(db, challenge, athletes, today)
    return {uid: Score(compute_progress(db, challenge, uid)) for uid in athletes}


def _participant_alias(challenge: Challenge, athlete_id: UUID) -> str:
    if challenge.scope == "club":
        return alias(athlete_id)
    # A UUIDv7 prefix discloses signup time and is shared by recent signups.
    token = hashlib.sha256(challenge.id.bytes + athlete_id.bytes).hexdigest()[:12]
    return f"athlete-{token}"


def leaderboard(
    challenge: Challenge, scores: dict[UUID, Score],
) -> list[dict[str, object]]:
    if challenge.scope == "personal" or challenge.scoring == "team":
        return []
    ordered = sorted(scores.items(), key=lambda pair: -pair[1].value)
    return [
        {
            "athlete": _participant_alias(challenge, uid),
            "progress_value": round(score.value, 2),
            "completed": score.value >= challenge.target_value,
        }
        for uid, score in ordered[:10]
    ]


def participants(db: Session, challenge: Challenge) -> list[UUID]:
    return list(db.scalars(
        select(ChallengeEntry.athlete_id)
        .where(ChallengeEntry.challenge_id == challenge.id)
        .order_by(ChallengeEntry.joined_at, ChallengeEntry.id)
    ))


def entry_out(
    challenge: Challenge, entry: ChallengeEntry, progress: float | None = None,
) -> dict[str, object]:
    value = entry.progress_value if progress is None else progress
    completed = value >= challenge.target_value
    show_reward = completed and entry.sponsor_consent
    return {
        "challenge_id": challenge.id,
        "athlete_id": entry.athlete_id,
        "mode": challenge.mode,
        "progress_value": round(value, 2),
        "target_value": challenge.target_value,
        "completed": completed,
        "sponsor_consent": entry.sponsor_consent,
        "unlocked_promo_code": entry.unlocked_promo_code if show_reward else None,
        "unlocked_certificate_id": entry.unlocked_certificate_id if show_reward else None,
    }


def public_finishes(db: Session, athlete_id: UUID) -> Iterator[UUID]:
    """A stored finish may rely on a workout that has since become private."""
    completed = db.scalars(
        select(Challenge).join(ChallengeEntry, ChallengeEntry.challenge_id == Challenge.id)
        .where(
            ChallengeEntry.athlete_id == athlete_id, ChallengeEntry.completed.is_(True),
            Challenge.scope == "club", Challenge.scoring == "individual",
        )
    )
    for challenge in completed:
        if compute_progress(db, challenge, athlete_id) >= challenge.target_value:
            yield challenge.id


def public_showcase(db: Session, slug: str) -> dict[str, object] | None:
    challenge = db.scalar(
        select(Challenge).where(Challenge.slug == slug, Challenge.scope == "club")
    )
    if challenge is None:
        return None
    club = db.get(Club, challenge.club_id)
    athletes = participants(db, challenge)
    scores = current_scores(db, challenge, athletes) if challenge.scoring == "individual" else {}
    now = datetime.now(UTC)
    draw_in_seconds: int | None = None
    if challenge.draw_date is not None:
        draw_in_seconds = max(0, int((challenge.draw_date - now).total_seconds()))
    return {
        "id": challenge.id,
        "slug": challenge.slug,
        "name": challenge.name,
        "description": challenge.description,
        "mode": challenge.mode,
        "sport_filter": challenge.sport_filter,
        "indoor_allowed": challenge.indoor_allowed,
        "target_value": challenge.target_value,
        "require_device_file": challenge.require_device_file,
        "reward_type": challenge.reward_type,
        "draw_date": challenge.draw_date,
        "draw_in_seconds": draw_in_seconds,
        "starts_on": challenge.starts_on,
        "ends_on": challenge.ends_on,
        "club": None if club is None else {"name": club.name, "timezone": club.timezone},
        "participant_count": len(athletes),
        "leaderboard": leaderboard(challenge, scores),
    }
