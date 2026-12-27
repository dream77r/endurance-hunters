"""Challenge modes and reward showcase cards.

Scoring reads canonical activities only (``merged_into_id IS NULL``) so a file
imported twice or a triathlon parent with merged stages never counts twice.
Challenge dates are local to the club timezone; the server clock never decides
whether an activity belongs to a day.  A challenge that requires a device file
ignores manual rows and provider imports without an archived original.
``moving_time_sec`` keeps time in motion apart from canonical elapsed
``duration_sec``: dedup still compares elapsed time, while a challenge scores
what the athlete actually moved.
"""

from __future__ import annotations

import hashlib
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import cast
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity, ActivitySample, ActivitySourceLink
from endurance_api.models.planning import PlannedWorkout
from endurance_api.models.social import Challenge, ChallengeEntry, Club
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


def club_zone(db: Session, challenge: Challenge) -> ZoneInfo:
    club = db.get(Club, challenge.club_id)
    if club is None:
        raise ValueError("challenge has no club")
    return ZoneInfo(club.timezone)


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
    timezone = zone or club_zone(db, challenge)
    sport_names = allowed_sports(challenge)
    eligible = list(db.scalars(
        activity_query(athlete_id, challenge.starts_on, challenge.ends_on, timezone)
        .where(Activity.sport.in_(sport_names), eligible_for_groups(athlete_id))
        .order_by(Activity.start_at, Activity.id)
    ))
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


def _recorded_ascent(db: Session, canonical_ids: list[UUID]) -> float:
    """Choose the best covered recording per workout and sum adjacent uphill metres."""
    if not canonical_ids:
        return 0.0
    return float(db.scalar(text("""
        WITH samples AS (
            SELECT coalesce(a.merged_into_id,a.id) AS group_id, a.id, s.sampled_at, s.altitude_m,
                   lag(s.altitude_m) OVER recording AS previous_altitude,
                   lag(s.sampled_at) OVER recording AS previous_time
            FROM activities a JOIN activity_samples s ON s.activity_id = a.id
            WHERE coalesce(a.merged_into_id,a.id) = ANY(:ids) AND NOT a.auto_share_blocked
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
    """), {"ids": canonical_ids}) or 0)


def compute_progress(db: Session, challenge: Challenge, athlete_id: UUID) -> float:
    """The athlete's value for this challenge, in its own mode's units."""
    zone = club_zone(db, challenge)
    activities = eligible_activities(db, challenge, athlete_id, zone=zone)
    children_by_canonical = _merged_children(db, [activity.id for activity in activities])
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
        if not challenge.indoor_allowed:
            indoor = _indoor_ids(db, selected, children_by_canonical)
            selected = [activity for activity in selected if activity.id not in indoor]
        if challenge.mode == "mono_sport_elevation":
            return _recorded_ascent(db, [a.id for a in selected if not a.auto_share_blocked])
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


def leaderboard(db: Session, challenge: Challenge, limit: int = 10) -> list[dict[str, object]]:
    if limit <= 0:
        return []
    entries = db.scalars(
        select(ChallengeEntry)
        .where(ChallengeEntry.challenge_id == challenge.id)
        .order_by(ChallengeEntry.progress_value.desc(), ChallengeEntry.joined_at)
    )
    # A stored score may reflect a source made private since the last
    # recompute. Cap it at today's eligible result. Scan down the ordered
    # list until no later entry can reach the top, including replacements.
    scores: list[tuple[ChallengeEntry, float]] = []
    for entry in entries:
        if len(scores) >= limit and entry.progress_value <= scores[-1][1]:
            break
        value = min(entry.progress_value, compute_progress(db, challenge, entry.athlete_id))
        scores.append((entry, value))
        scores.sort(key=lambda pair: -pair[1])
        del scores[limit:]
    return [
        {
            "athlete": alias(entry.athlete_id),
            "progress_value": round(value, 2),
            "completed": value >= challenge.target_value,
        }
        for entry, value in scores
    ]


def participant_count(db: Session, challenge: Challenge) -> int:
    return len(
        db.scalars(
            select(ChallengeEntry.id).where(ChallengeEntry.challenge_id == challenge.id)
        ).all()
    )


def entry_out(challenge: Challenge, entry: ChallengeEntry) -> dict[str, object]:
    show_reward = entry.completed and entry.sponsor_consent
    return {
        "challenge_id": challenge.id,
        "athlete_id": entry.athlete_id,
        "mode": challenge.mode,
        "progress_value": round(entry.progress_value, 2),
        "target_value": challenge.target_value,
        "completed": entry.completed,
        "sponsor_consent": entry.sponsor_consent,
        "unlocked_promo_code": entry.unlocked_promo_code if show_reward else None,
        "unlocked_certificate_id": entry.unlocked_certificate_id if show_reward else None,
    }


def public_showcase(db: Session, slug: str) -> dict[str, object] | None:
    challenge = db.scalar(select(Challenge).where(Challenge.slug == slug))
    if challenge is None:
        return None
    club = db.get(Club, challenge.club_id)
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
        "participant_count": participant_count(db, challenge),
        "leaderboard": leaderboard(db, challenge),
    }
