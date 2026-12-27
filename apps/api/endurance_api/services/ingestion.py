"""Activity intake: decode, archive, deduplicate, split multi-sport stages.

Rules encoded here:

* The original bytes are archived before any derived row exists and are never
  mutated; one SHA-256 means one artifact per owner.
* Automatic matching requires an absolute start on both sides (within ±180 s),
  the same normalized sport and a duration difference of at most 5%.
* A multi-sport file becomes one parent activity plus ordered stage rows, so the
  weekly volume counts the race exactly once.
* A relative FIT clock is stored as-is (``relative_stream``); it never gets an
  invented UTC date and never participates in time matching.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, cast
from uuid import UUID

import endurance_core
from sqlalchemy import Select, func, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, aliased, load_only

from endurance_api.models.activity import (
    Activity,
    ActivitySample,
    ActivitySegmentLap,
    ActivitySourceLink,
    RawArtifact,
)
from endurance_api.services.storage import ArchiveStore, digest

DEDUP_WINDOW_SECONDS = 180
DEDUP_DURATION_TOLERANCE = 0.05
MERGEABLE_SPORTS = frozenset({
    "swim", "bike", "run", "strength", "nordic_ski", "roller_ski", "ski_erg",
    "alpine_ski", "backcountry_ski", "snowboard", "hockey", "rowing", "crossfit",
})

# Decoder (`Swim`, `Bike`, `Run`, `T1`, `T2`) and Intervals.icu / Garmin / GPX types.
NORMALIZED_SPORTS: dict[str, str] = {
    "Swim": "swim",
    "Bike": "bike",
    "Run": "run",
    "T1": "t1",
    "T2": "t2",
    "Transition": "transition",
    "Multisport": "multisport",
    "Ride": "bike",
    "VirtualRide": "bike",
    "EBikeRide": "bike",
    "MountainBikeRide": "bike",
    "GravelRide": "bike",
    "TrackRide": "bike",
    "VirtualRun": "run",
    "TrailRun": "run",
    "OpenWaterSwim": "swim",
    "Brick": "multisport",
    "Other": "other",
    # Winter, endurance and team activities that are not planned sessions yet,
    # but must still get their own name and count toward volume and readiness.
    "NordicSki": "nordic_ski",
    "NordicSkiing": "nordic_ski",
    "CrossCountrySkiing": "nordic_ski",
    "cross_country_skiing": "nordic_ski",
    "cross_country_ski": "nordic_ski",
    "xc_ski": "nordic_ski",
    "xc_skiing": "nordic_ski",
    "xc_classic_ski": "nordic_ski",
    "xc_skate_ski": "nordic_ski",
    "classic_xc_skiing": "nordic_ski",
    "freestyle_xc_skiing": "nordic_ski",
    "classic_skiing": "nordic_ski",
    "skate_skiing": "nordic_ski",
    "nordic_ski": "nordic_ski",
    "nordic_skiing": "nordic_ski",
    "skiing": "nordic_ski",
    "RollerSki": "roller_ski",
    "roller_ski": "roller_ski",
    "roller_skiing": "roller_ski",
    "rollerski": "roller_ski",
    "SkiErg": "ski_erg",
    "ski_erg": "ski_erg",
    "ski_ergometer": "ski_erg",
    "AlpineSki": "alpine_ski",
    "alpine_ski": "alpine_ski",
    "alpine_skiing": "alpine_ski",
    "downhill_skiing": "alpine_ski",
    "downhill_ski": "alpine_ski",
    "resort_skiing": "alpine_ski",
    "BackcountrySki": "backcountry_ski",
    "backcountry_ski": "backcountry_ski",
    "backcountry_skiing": "backcountry_ski",
    "ski_touring": "backcountry_ski",
    "ski_mountaineering": "backcountry_ski",
    "skimo": "backcountry_ski",
    "Snowboarding": "snowboard",
    "snowboard": "snowboard",
    "snowboarding": "snowboard",
    "IceHockey": "hockey",
    "FieldHockey": "hockey",
    "hockey": "hockey",
    "ice_hockey": "hockey",
    "field_hockey": "hockey",
    "Rowing": "rowing",
    "RowErg": "rowing",
    "rowing": "rowing",
    "row_erg": "rowing",
    "indoor_rowing": "rowing",
    "CrossFit": "crossfit",
    "crossfit": "crossfit",
    "functional_fitness": "crossfit",
    "WeightTraining": "strength",
    "strength_training": "strength",
}
_SPORTS = {name.lower(): sport for name, sport in NORMALIZED_SPORTS.items()}


class UnmergeConflict(ValueError):
    """The activity has no merged duplicates, or is itself a duplicate."""


def normalize_sport(raw: str | None) -> str:
    if not raw:
        return "unknown"
    return _SPORTS.get(raw.strip().lower(), "unknown")


def utc_from_epoch(seconds: int | None) -> datetime | None:
    return None if seconds is None else datetime.fromtimestamp(seconds, UTC)


def lock_owner(db: Session, owner_id: UUID) -> None:
    """Serialize ingestion per athlete so two workers cannot both miss a match."""
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:owner, 0))"),
        {"owner": str(owner_id)},
    )


def archive_artifact(
    db: Session, store: ArchiveStore, owner_id: UUID, data: bytes, media_type: str
) -> tuple[RawArtifact, bool]:
    sha256 = digest(data)
    key = store.put(sha256, data, media_type)
    created = db.scalar(
        insert(RawArtifact)
        .values(
            owner_id=owner_id,
            sha256=bytes.fromhex(sha256),
            media_type=media_type,
            byte_size=len(data),
            compression="zstd",
            storage_backend=store.backend,
            storage_key=key,
        )
        .on_conflict_do_nothing(index_elements=["owner_id", "sha256"])
        .returning(RawArtifact.id)
    )
    artifact = db.execute(
        select(RawArtifact).where(
            RawArtifact.owner_id == owner_id, RawArtifact.sha256 == bytes.fromhex(sha256)
        )
    ).scalar_one()
    return artifact, created is not None


def activity_for_artifact(db: Session, artifact_id: UUID) -> Activity | None:
    return db.execute(
        select(Activity)
        .join(ActivitySourceLink, ActivitySourceLink.activity_id == Activity.id)
        .where(ActivitySourceLink.artifact_id == artifact_id)
    ).scalars().first()


def create_activity(
    db: Session,
    owner_id: UUID,
    *,
    sport: str,
    start_at: datetime | None,
    duration_sec: float | None,
    distance_m: float | None,
    name: str | None,
    relative_stream: dict[str, object] | None = None,
    moving_time_sec: float | None = None,
) -> Activity:
    activity = Activity(
        owner_id=owner_id,
        sport=sport,
        name=name,
        start_at=start_at,
        duration_sec=duration_sec,
        moving_time_sec=moving_time_sec,
        distance_m=distance_m,
        relative_stream=relative_stream,
    )
    db.add(activity)
    db.flush()
    return activity


def ingest_artifact(
    db: Session, store: ArchiveStore, artifact: RawArtifact, name: str | None,
    *, decoded: endurance_core.ParsedActivity | None = None,
) -> tuple[Activity, bool]:
    """Create the activity for an archived file, or return the existing one."""
    lock_owner(db, artifact.owner_id)
    existing = activity_for_artifact(db, artifact.id)
    if existing is not None:
        return existing, False
    data = store.get(artifact.storage_key)
    if digest(data) != bytes(artifact.sha256).hex():
        raise ValueError("archived bytes do not match the artifact digest")
    if decoded is None:
        decoded = endurance_core.decode_activity_bytes(data, artifact.media_type)
    elif decoded["sha256"] != bytes(artifact.sha256).hex():
        raise ValueError("decoded bytes do not match the artifact digest")
    parsed = cast(dict[str, Any], decoded)
    session: dict[str, Any] = parsed["session"]
    start_at = utc_from_epoch(session["start_unix_sec"])
    relative = None
    if start_at is None:
        relative = {
            "points": parsed["points"],
            "untimed_points": parsed["untimed_points"],
        }
    activity = create_activity(
        db,
        artifact.owner_id,
        sport=normalize_sport(parsed["sport"]),
        start_at=start_at,
        duration_sec=session["duration_sec"],
        distance_m=session["distance_m"],
        name=name,
        relative_stream=relative,
    )
    db.add(
        ActivitySourceLink(
            activity_id=activity.id,
            owner_id=activity.owner_id,
            artifact_id=artifact.id,
            source="file",
            format=artifact.media_type,
            private=False,
        )
    )
    add_segments(db, activity, parsed["legs"])
    if start_at is not None:
        add_samples(db, activity, start_at, parsed["points"])
    matched = apply_dedup(db, activity)
    refresh_share_state(db, {activity.id, matched} if matched else {activity.id})
    db.flush()
    return activity, True


def add_segments(db: Session, activity: Activity, legs: Iterable[dict[str, Any]]) -> None:
    legs = list(legs)
    if len(legs) < 2:
        return
    for position, leg in enumerate(legs):
        db.add(
            ActivitySegmentLap(
                activity_id=activity.id,
                owner_id=activity.owner_id,
                position=position,
                sport=normalize_sport(leg["sport"]),
                start_at=utc_from_epoch(leg["start_unix_sec"]),
                duration_sec=leg["duration_sec"],
                distance_m=leg["distance_m"],
            )
        )


def add_samples(
    db: Session, activity: Activity, start_at: datetime, points: Iterable[dict[str, Any]]
) -> None:
    rows = [
        {
            "activity_id": activity.id,
            "sampled_at": start_at + timedelta(seconds=offset),
            "power_w": point["power_watts"],
            "heart_rate_bpm": point["heart_rate_bpm"],
            "speed_mps": point["speed_mps"],
            "altitude_m": point.get("altitude_m"),
            "lat": point["lat"],
            "lon": point["lon"],
        }
        for point in points
        if (offset := point["timestamp_offset_sec"]) is not None
    ]
    if rows:
        db.execute(insert(ActivitySample), rows)


def dedup_candidates(db: Session, activity: Activity) -> Select[Activity]:
    """Same sport, start within ±180 s and duration within ±5% of the longer one."""
    assert activity.start_at is not None and activity.duration_sec is not None
    window = timedelta(seconds=DEDUP_WINDOW_SECONDS)
    duration = activity.duration_sec
    return (
        select(Activity)
        .where(
            Activity.owner_id == activity.owner_id,
            Activity.id != activity.id,
            Activity.merged_into_id.is_(None),
            Activity.merge_suppressed.is_(False),
            Activity.sport == activity.sport,
            Activity.start_at.between(
                activity.start_at - window, activity.start_at + window
            ),
            Activity.duration_sec.between(
                duration * (1 - DEDUP_DURATION_TOLERANCE),
                duration / (1 - DEDUP_DURATION_TOLERANCE),
            ),
        )
        .order_by(Activity.created_at, Activity.id)
        .limit(1)
    )


def apply_dedup(db: Session, activity: Activity) -> UUID | None:
    """Fold an equivalent activity into the first one; return the canonical id."""
    if (
        activity.start_at is None
        or activity.duration_sec is None
        or activity.duration_sec <= 0
        or activity.sport not in MERGEABLE_SPORTS
    ):
        return None
    candidate = db.execute(dedup_candidates(db, activity)).scalars().first()
    if candidate is None:
        return None
    activity.merged_into_id = candidate.id
    db.flush()
    return candidate.id


def group_members(db: Session, activity: Activity) -> list[UUID]:
    canonical_id = activity.merged_into_id or activity.id
    members = [canonical_id]
    members += list(
        db.scalars(
            select(Activity.id)
            .where(Activity.merged_into_id == canonical_id, Activity.owner_id == activity.owner_id)
            .order_by(Activity.created_at)
        ).all()
    )
    return members


def refresh_share_state(db: Session, activity_ids: Iterable[UUID]) -> None:
    """Recompute auto-publish blocking for each affected canonical group."""
    seen: set[UUID] = set()
    for activity_id in activity_ids:
        activity = db.get(Activity, activity_id)
        if activity is None:
            continue
        canonical_id = activity.merged_into_id or activity.id
        if canonical_id in seen:
            continue
        seen.add(canonical_id)
        canonical = db.get(Activity, canonical_id)
        if canonical is None:
            continue
        members = group_members(db, canonical)
        private = db.scalar(
            select(func.count())
            .select_from(ActivitySourceLink)
            .where(
                ActivitySourceLink.activity_id.in_(members),
                ActivitySourceLink.private.is_(True),
            )
        )
        blocked = bool(private)
        canonical.auto_share_blocked = blocked
        for member in members:
            if member == canonical_id:
                continue
            child = db.get(Activity, member)
            if child is not None:
                child.auto_share_blocked = bool(
                    db.scalar(
                        select(func.count())
                        .select_from(ActivitySourceLink)
                        .where(
                            ActivitySourceLink.activity_id == member,
                            ActivitySourceLink.private.is_(True),
                        )
                    )
                )
    db.flush()


def eligible_for_groups(owner: UUID):
    """Screen the canonical row and every source, including late merged imports."""
    child = aliased(Activity)
    private = (
        select(1).select_from(child)
        .outerjoin(ActivitySourceLink, ActivitySourceLink.activity_id == child.id)
        .where(child.owner_id == owner,
               func.coalesce(child.merged_into_id, child.id) == Activity.id,
               child.auto_share_blocked | ActivitySourceLink.private
               | (ActivitySourceLink.source == "strava_api"))
        .correlate(Activity).exists()
    )
    return (Activity.start_at <= func.now()) & ~private


def shareable(owner: UUID):
    return select(Activity).options(
        load_only(Activity.id, Activity.sport, Activity.start_at, Activity.distance_m)
    ).where(
        Activity.owner_id == owner, Activity.merged_into_id.is_(None),
        eligible_for_groups(owner), Activity.distance_m > 0, Activity.distance_m <= 100_000_000,
    )


def share_reason(db: Session, activity: Activity) -> str | None:
    if not activity.auto_share_blocked:
        return None
    sources = set(
        db.scalars(
            select(ActivitySourceLink.source).where(
                ActivitySourceLink.activity_id.in_(group_members(db, activity)),
                ActivitySourceLink.private.is_(True),
            )
        ).all()
    )
    return "strava_api" if "strava_api" in sources else "private_source"


def unmerge(db: Session, owner_id: UUID, activity_id: UUID) -> list[UUID] | None:
    """Split merged duplicates back into independent activities, keeping data.

    Takes the same per-owner advisory lock as ingestion, so an import cannot
    attach a new duplicate between the candidate lookup and this split.
    """
    lock_owner(db, owner_id)
    activity = db.scalar(
        select(Activity).where(Activity.id == activity_id, Activity.owner_id == owner_id)
    )
    if activity is None:
        return None
    if activity.merged_into_id is not None:
        raise UnmergeConflict("This activity is itself merged into another")
    children = list(
        db.scalars(
            select(Activity)
            .where(Activity.merged_into_id == activity.id, Activity.owner_id == owner_id)
            .order_by(Activity.created_at)
        ).all()
    )
    if not children:
        raise UnmergeConflict("This activity has no merged duplicates")
    for child in children:
        child.merged_into_id = None
        child.merge_suppressed = True
    activity.merge_suppressed = True
    db.flush()
    refresh_share_state(db, {activity.id, *(child.id for child in children)})
    db.flush()
    return [child.id for child in children]


def record_external_activity(
    db: Session,
    owner_id: UUID,
    *,
    sport: str,
    start_at: datetime | None,
    duration_sec: float | None,
    distance_m: float | None,
    name: str | None,
    source: str,
    external_id: str,
    provider_athlete: str | None,
    attribution: str,
    private: bool,
    moving_time_sec: float | None = None,
) -> tuple[Activity, bool]:
    """Idempotent import from an external provider, keyed by its external id."""
    lock_owner(db, owner_id)
    existing_link = db.scalar(
        select(ActivitySourceLink).where(
            ActivitySourceLink.owner_id == owner_id,
            ActivitySourceLink.source == source,
            ActivitySourceLink.external_id == external_id,
        )
    )
    if existing_link is not None:
        activity = db.get(Activity, existing_link.activity_id)
        if activity is not None:
            # A provider can restrict a previously shared source. An absent
            # privacy flag on a later import must never lift that restriction.
            if private and not existing_link.private:
                existing_link.private = True
                db.flush()
                refresh_share_state(db, [activity.id])
            # Backfill time in motion for rows imported before the column existed.
            if moving_time_sec is not None and activity.moving_time_sec is None:
                activity.moving_time_sec = moving_time_sec
                db.flush()
            return activity, False
    activity = create_activity(
        db,
        owner_id,
        sport=sport,
        start_at=start_at,
        duration_sec=duration_sec,
        distance_m=distance_m,
        name=name,
        moving_time_sec=moving_time_sec,
    )
    db.add(
        ActivitySourceLink(
            activity_id=activity.id,
            owner_id=owner_id,
            source=source,
            external_id=external_id,
            provider_athlete=provider_athlete,
            attribution=attribution,
            private=private,
        )
    )
    db.flush()
    matched = apply_dedup(db, activity)
    refresh_share_state(db, {activity.id, matched} if matched else {activity.id})
    db.flush()
    return activity, True


@dataclass(frozen=True)
class SportTotal:
    sport: str
    activity_count: int
    duration_sec: float | None
    distance_m: float | None


@dataclass(frozen=True)
class WeekTotal:
    week_start: date
    activity_count: int
    duration_sec: float | None
    distance_m: float | None
    by_sport: list[SportTotal] = field(default_factory=list)


def weekly_volume(db: Session, owner_id: UUID, start: date, end: date) -> list[WeekTotal]:
    """Week totals over top-level activities only; stages are part of the race."""
    rows = db.execute(
        text("""
        SELECT date_trunc('week', start_at AT TIME ZONE 'UTC')::date AS week_start,
               sport, count(*) AS activity_count,
               sum(duration_sec) AS duration_sec, sum(distance_m) AS distance_m
        FROM activities
        WHERE owner_id = :owner
          AND merged_into_id IS NULL
          AND start_at IS NOT NULL
          AND start_at >= :start AND start_at < :end
        GROUP BY week_start, sport
        ORDER BY week_start, sport
    """),
        {
            "owner": owner_id,
            "start": datetime.combine(start, time.min, tzinfo=UTC),
            "end": datetime.combine(end, time.min, tzinfo=UTC),
        },
    ).mappings()
    weeks: dict[date, list[dict[str, Any]]] = {}
    for row in rows:
        weeks.setdefault(row["week_start"], []).append(dict(row))
    result = []
    for week_start, sports in weeks.items():
        result.append(
            WeekTotal(
                week_start=week_start,
                activity_count=sum(item["activity_count"] for item in sports),
                duration_sec=_sum_or_none(item["duration_sec"] for item in sports),
                distance_m=_sum_or_none(item["distance_m"] for item in sports),
                by_sport=[
                    SportTotal(
                        sport=item["sport"],
                        activity_count=item["activity_count"],
                        duration_sec=item["duration_sec"],
                        distance_m=item["distance_m"],
                    )
                    for item in sports
                ],
            )
        )
    return result


def _sum_or_none(values: Iterable[float | None]) -> float | None:
    present = [value for value in values if value is not None]
    return None if not present else float(sum(present))
