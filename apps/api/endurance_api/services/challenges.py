"""Challenge modes and reward showcase cards.

Scoring reads canonical activities only (``merged_into_id IS NULL``) so a file
imported twice or a triathlon parent with merged stages never counts twice.
Challenge dates are local to the goal timezone; the server clock never decides
whether an activity belongs to a day.  A challenge that requires a device file
ignores manual rows and provider imports without an archived original.
``moving_time_sec`` keeps time in motion apart from canonical elapsed
``duration_sec``: dedup still compares elapsed time, while a challenge scores
what the athlete actually moved.

``active_days`` is the minimal distinct-day mode: one point per local date
with at least one eligible canonical activity, regardless of duration or how
many sessions that day contains.  Optional levels and awards are stored
separately; awards use a unique key so recomputation can never issue one twice.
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
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, load_only

from endurance_api.models.activity import Activity, ActivitySample, ActivitySourceLink
from endurance_api.models.planning import PlannedWorkout
from endurance_api.models.social import (
    Challenge,
    ChallengeAward,
    ChallengeEntry,
    ChallengeLevel,
    ChallengeMark,
    Club,
)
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
    day_value: float | None = None
    marked: bool = False
    has_marks: bool = False
    raw_value: float | None = None


def daily_scores(
    db: Session, challenge: Challenge, athletes: list[UUID], today: date,
    *, day: date | None = None,
) -> dict[UUID, Score]:
    """One value per local day. Manual corrections override the selected device."""
    end = min(today, challenge.ends_on)
    selected = day or today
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
        for owner, log_day, value in rows:
            days[owner].setdefault(log_day, value)
    marked: set[UUID] = set()
    has_marks: set[UUID] = set()
    marks = db.scalars(select(ChallengeMark).where(
        ChallengeMark.challenge_id == challenge.id, ChallengeMark.athlete_id.in_(athletes),
        ChallengeMark.day.between(challenge.starts_on, end),
    ))
    for mark in marks:
        days[mark.athlete_id][mark.day] = mark.value
        has_marks.add(mark.athlete_id)
        if mark.day == selected:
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
        scores[owner] = Score(total, values.get(selected), owner in marked, owner in has_marks)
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


def motion_seconds(activity: Activity, children: Sequence[Activity] = ()) -> float | None:
    """Time the athlete moved; resolves across a dedup group before fallback."""
    for member in (activity, *children):
        if member.moving_time_sec is not None:
            return member.moving_time_sec
    return activity.duration_sec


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
    if challenge.mode not in ("workouts", "active_days") or challenge.sport_filter:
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


def level_days(db: Session, challenge: Challenge) -> list[int]:
    """Configured active-day thresholds, ascending; empty for legacy modes."""
    return list(
        db.scalars(
            select(ChallengeLevel.days)
            .where(ChallengeLevel.challenge_id == challenge.id)
            .order_by(ChallengeLevel.days)
        ).all()
    )


def active_days_cap(challenge: Challenge, levels: Sequence[int] = ()) -> float:
    """Credited active days stop at the target/top tier; extra dates stay history."""
    return float(max([challenge.target_value, *levels]))


def awards_for_athletes(
    db: Session, challenge: Challenge, athletes: Sequence[UUID],
) -> dict[UUID, dict[int, datetime]]:
    """Award timestamps keyed by athlete and level days, for the given entries."""
    result: dict[UUID, dict[int, datetime]] = {athlete: {} for athlete in athletes}
    if not athletes or challenge.mode != "active_days":
        return result
    rows = db.execute(
        select(ChallengeAward.athlete_id, ChallengeAward.days, ChallengeAward.awarded_at)
        .where(
            ChallengeAward.challenge_id == challenge.id,
            ChallengeAward.athlete_id.in_(athletes),
        )
        .order_by(ChallengeAward.days)
    ).all()
    for athlete, days, awarded_at in rows:
        result.setdefault(athlete, {})[days] = awarded_at
    return result


def issue_level_awards(
    db: Session, challenge: Challenge, athlete_id: UUID, progress: float,
) -> list[int]:
    """Persist each reached level once. Safe under retries and concurrent calls."""
    days = level_days(db, challenge)
    earned = [day for day in days if progress >= day]
    if not earned:
        return []
    for day in earned:
        db.execute(
            insert(ChallengeAward)
            .values(
                challenge_id=challenge.id,
                owner_id=challenge.owner_id,
                athlete_id=athlete_id,
                days=day,
            )
            .on_conflict_do_nothing(index_elements=["challenge_id", "athlete_id", "days"])
        )
    db.flush()
    return earned


def _manual_activity_ids(db: Session, activity_ids: list[UUID]) -> set[UUID]:
    """A manual row has an explicit manual source or no source link at all."""
    if not activity_ids:
        return set()
    linked = set(
        db.scalars(
            select(ActivitySourceLink.activity_id).where(
                ActivitySourceLink.activity_id.in_(activity_ids)
            )
        ).all()
    )
    explicit = set(
        db.scalars(
            select(ActivitySourceLink.activity_id).where(
                ActivitySourceLink.activity_id.in_(activity_ids),
                ActivitySourceLink.source == "manual",
            )
        ).all()
    )
    return explicit | (set(activity_ids) - linked)


def active_day_map(
    db: Session, challenge: Challenge, athlete_id: UUID, *, zone: ZoneInfo | None = None,
) -> dict[date, bool]:
    """Map local dates to whether a qualifying activity was entered manually.

    Uses the exact same eligibility, privacy, indoor and optional device-file
    filters as every other challenge mode.  Imported and manual rows follow the
    same rules; manual days stay marked for honest display.
    """
    zone = zone or ZoneInfo(challenge.timezone)
    activities = eligible_activities(db, challenge, athlete_id, zone=zone)
    if not challenge.indoor_allowed:
        children = _merged_children(db, [activity.id for activity in activities])
        indoor = _indoor_ids(db, activities, children)
        activities = [activity for activity in activities if activity.id not in indoor]
    ids = [activity.id for activity in activities]
    manual_ids = _manual_activity_ids(db, ids)
    days: dict[date, bool] = {}
    for activity in activities:
        if activity.start_at is None:
            continue
        day = activity.start_at.astimezone(zone).date()
        days[day] = days.get(day, False) or activity.id in manual_ids
    return days


def _recorded_ascent(db: Session, canonical_ids: list[UUID], *, personal: bool) -> float | None:
    """Choose the best covered recording per workout and sum adjacent uphill metres."""
    if not canonical_ids:
        return None
    return db.scalar(text("""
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
        SELECT sum(ascent) FROM selected
    """), {"ids": canonical_ids, "personal": personal})


def compute_progress(db: Session, challenge: Challenge, athlete_id: UUID) -> float:
    """The athlete's value for this challenge, in its own mode's units."""
    if challenge.mode in DAILY_MODES:
        today = datetime.now(ZoneInfo(challenge.timezone)).date()
        return daily_scores(db, challenge, [athlete_id], today)[athlete_id].value
    return _sport_score(db, challenge, athlete_id).value


def _sport_score(
    db: Session, challenge: Challenge, athlete_id: UUID, day: date | None = None,
) -> Score:
    """Use the same eligible recordings and plan matches for both periods."""
    zone = ZoneInfo(challenge.timezone)
    if challenge.mode == "active_days":
        days = active_day_map(db, challenge, athlete_id, zone=zone)
        levels = level_days(db, challenge)
        cap = active_days_cap(challenge, levels)
        raw = float(len(days))
        as_of = datetime.now(zone).date()
        selected = day or as_of
        if selected < challenge.starts_on or selected > challenge.ends_on or selected > as_of:
            day_value = None
        else:
            day_value = 1.0 if selected in days else 0.0
        return Score(min(raw, cap), day_value, raw_value=raw)
    activities = eligible_activities(db, challenge, athlete_id, zone=zone)
    children_by_canonical = (
        _merged_children(db, [activity.id for activity in activities])
        if not challenge.indoor_allowed or challenge.mode in ("moving_time", "normalized_load")
        else {}
    )
    if not challenge.indoor_allowed and challenge.mode != "plan_adherence":
        indoor = _indoor_ids(db, activities, children_by_canonical)
        activities = [activity for activity in activities if activity.id not in indoor]
    if challenge.mode == "plan_adherence":
        allowed_planned = {SPORTS[sport] for sport in allowed_sports(challenge)}
        planned = db.scalars(
            plan_query(athlete_id, challenge.starts_on, challenge.ends_on)
            .where(PlannedWorkout.sport.in_(allowed_planned))
        ).all()
        if not planned:
            return Score(0.0)
        choices = load_choices(db, athlete_id, planned)
        done = completed_ids(planned, activities, zone, choices, require_activity=True)
        scheduled = [w for w in planned if w.scheduled_date == day] if day else []
        return Score(
            len(done) / len(planned) * 100,
            sum(w.id in done for w in scheduled) / len(scheduled) * 100 if scheduled else None,
        )
    selected = [
        a for a in activities if a.start_at and a.start_at.astimezone(zone).date() == day
    ] if day else []
    total = _sport_total(db, challenge, activities, children_by_canonical)
    return Score(
        total if total is not None else 0.0,
        _sport_total(db, challenge, selected, children_by_canonical) if selected else None,
    )


def _sport_total(
    db: Session, challenge: Challenge, activities: list[Activity],
    children_by_canonical: dict[UUID, list[Activity]],
) -> float | None:
    """Preserve missing measurements for the day, including unrecorded ascent."""
    if challenge.mode == "workouts":
        return len(activities)
    if challenge.mode in ("moving_time", "normalized_load"):
        values: list[float] = []
        for activity in activities:
            seconds = motion_seconds(activity, children_by_canonical.get(activity.id, ()))
            if seconds is None:
                continue
            if challenge.mode == "normalized_load":
                factor = LOAD_FACTOR.get(activity.sport, DEFAULT_LOAD_FACTOR)
                values.append(seconds / 3600 * factor * 60)
            else:
                values.append(seconds)
        return sum(values) if values else None
    if challenge.mode in ("mono_sport_distance", "mono_sport_elevation"):
        sport = CHALLENGE_SPORTS[challenge.sport_filter or ""]
        selected = [activity for activity in activities if activity.sport == sport]
        if challenge.mode == "mono_sport_elevation":
            return _recorded_ascent(
                db, [a.id for a in selected], personal=challenge.scope == "personal"
            )
        distances = [a.distance_m for a in selected if a.distance_m is not None]
        return sum(distances) if distances else None
    raise ValueError("Unknown sport mode")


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
    issue_level_awards(db, challenge, entry.athlete_id, entry.progress_value)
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
    """The caller owns the newly created challenge or locked it before loading."""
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
    db: Session, challenge: Challenge, athletes: list[UUID], *, day: date | None = None,
) -> dict[UUID, Score]:
    if challenge.mode in DAILY_MODES:
        today = datetime.now(ZoneInfo(challenge.timezone)).date()
        return daily_scores(db, challenge, athletes, today, day=day)
    return {uid: _sport_score(db, challenge, uid, day) for uid in athletes}


def contributions(
    db: Session, challenge: Challenge, actor: UUID, day: date,
) -> list[dict[str, object]]:
    """Participant-only projection. Never publish profile or raw threshold metrics."""
    entries = db.execute(
        select(ChallengeEntry.athlete_id, ChallengeEntry.nickname)
        .where(ChallengeEntry.challenge_id == challenge.id)
        .order_by(ChallengeEntry.joined_at, ChallengeEntry.id)
    ).all()
    rows: list[dict[str, object]] = []
    if challenge.mode == "active_days":
        zone = ZoneInfo(challenge.timezone)
        as_of = datetime.now(zone).date()
        levels = level_days(db, challenge)
        cap = active_days_cap(challenge, levels)
        day_maps = {
            uid: active_day_map(db, challenge, uid, zone=zone) for uid, _ in entries
        }
        totals = [min(float(len(day_maps[uid])), cap) for uid, _ in entries]
        for number, (uid, nickname) in enumerate(entries, 1):
            days = day_maps[uid]
            total = totals[number - 1]
            visible_day = challenge.starts_on <= day <= challenge.ends_on and day <= as_of
            day_value: int | None = None if not visible_day else (1 if day in days else 0)
            row: dict[str, object] = {
                "number": number, "nickname": nickname, "me": uid == actor,
                "day_value": day_value, "total_value": total,
                "manual": bool(day in days and days[day]),
                "has_manual": any(days.values()),
            }
            if levels:
                row["level"] = max((level for level in levels if level <= total), default=None)
                row["place"] = 1 + sum(other > total for other in totals)
            rows.append(row)
        return rows
    scores = current_scores(db, challenge, [uid for uid, _ in entries], day=day)
    for number, (uid, nickname) in enumerate(entries, 1):
        score = scores[uid]
        value = score.day_value
        if value is not None:
            if challenge.mode in ("sleep", "step_days"):
                assert challenge.daily_target is not None
                value = int(value >= challenge.daily_target)
            elif challenge.mode == "habit":
                value = 1
            else:
                value = round(value, 2)
        rows.append({
            "number": number, "nickname": nickname, "me": uid == actor,
            "day_value": value, "total_value": round(score.value, 2),
            "manual": score.marked and challenge.mode != "habit",
            "has_manual": score.has_marks and challenge.mode != "habit",
        })
    return rows


def _participant_alias(challenge: Challenge, athlete_id: UUID) -> str:
    if challenge.scope == "club":
        return alias(athlete_id)
    # A UUIDv7 prefix discloses signup time and is shared by recent signups.
    token = hashlib.sha256(challenge.id.bytes + athlete_id.bytes).hexdigest()[:12]
    return f"athlete-{token}"


def leaderboard(
    challenge: Challenge, scores: dict[UUID, Score], *, levels: Sequence[int] = (),
) -> list[dict[str, object]]:
    if challenge.scope == "personal" or challenge.scoring == "team":
        return []
    ordered = sorted(scores.items(), key=lambda pair: -pair[1].value)
    rows: list[dict[str, object]] = []
    for uid, score in ordered[:10]:
        row: dict[str, object] = {
            "athlete": _participant_alias(challenge, uid),
            "progress_value": round(score.value, 2),
            "completed": score.value >= challenge.target_value,
        }
        if levels:
            row["place"] = 1 + sum(other.value > score.value for other in scores.values())
            row["level"] = max((level for level in levels if score.value >= level), default=None)
        rows.append(row)
    return rows


def participants(db: Session, challenge: Challenge) -> list[UUID]:
    return list(db.scalars(
        select(ChallengeEntry.athlete_id)
        .where(ChallengeEntry.challenge_id == challenge.id)
        .order_by(ChallengeEntry.joined_at, ChallengeEntry.id)
    ))


def entry_out(
    challenge: Challenge, entry: ChallengeEntry, progress: float | None = None,
    *, levels: Sequence[int] = (), awards: Sequence[int] = (),
) -> dict[str, object]:
    value = entry.progress_value if progress is None else progress
    completed = value >= challenge.target_value
    show_reward = completed and entry.sponsor_consent
    result: dict[str, object] = {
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
    if levels:
        result["awards"] = sorted(set(awards))
    return result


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
    levels = level_days(db, challenge)
    now = datetime.now(UTC)
    draw_in_seconds: int | None = None
    if challenge.draw_date is not None:
        draw_in_seconds = max(0, int((challenge.draw_date - now).total_seconds()))
    result: dict[str, object] = {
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
        "leaderboard": leaderboard(challenge, scores, levels=levels),
    }
    if levels:
        result["levels"] = [{"days": days} for days in levels]
    if challenge.pilot_key is not None:
        result["pilot_key"] = challenge.pilot_key
    return result
