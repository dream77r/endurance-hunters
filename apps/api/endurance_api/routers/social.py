"""Social HTTP surface: cards, privacy zones, clubs, challenges, coach tools.

The diary stays private.  A public card contains only its clipped track and
activity-level fields; surveys, morning check-ins, sleep, HRV, resting heart
rate and stress never leave the owner's authenticated routes.  Every coach read
locks the grant row for the duration of the request, so a revoke returns
``403`` immediately even with an old token.
"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime
from typing import TYPE_CHECKING, Annotated, Literal, cast
from uuid import UUID, uuid4, uuid5
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import endurance_core
from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
    field_validator,
    model_validator,
)
from sqlalchemy import func, or_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.models.activity import Activity, ActivitySample
from endurance_api.models.coaching import CoachAthleteLink
from endurance_api.models.social import (
    Challenge,
    ChallengeAward,
    ChallengeEntry,
    ChallengeLevel,
    ChallengeMark,
    Club,
    ClubMembership,
    PostWorkoutSurvey,
    PrivacyZone,
    PublicActivityCard,
    WorkoutFeedbackMessage,
)
from endurance_api.models.user import User
from endurance_api.services import (
    achievements_engine,
    challenge_invites,
    coach_showcase,
    ingestion,
    rhythm_pilot,
)
from endurance_api.services import challenges as challenge_service

if TYPE_CHECKING:
    from endurance_core import PrivacyZone as CorePrivacyZone
    from endurance_core import TrackPoint as CoreTrackPoint

router = APIRouter()

SkillMode = Literal[
    "moving_time", "normalized_load", "plan_adherence", "mono_sport_distance",
    "mono_sport_elevation", "workouts", "active_days", "steps", "step_days", "sleep", "habit",
]
SportFilter = Literal["running", "cycling", "swimming"]
RewardType = Literal["promo_code", "certificate"]
MetricLabel = Literal["plan_adherence_pct", "challenge_completions", "training_hours_12w"]

SLUG_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{1,63}$")


def _lock(db: Session, key: str) -> None:
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": key},
    )


def _slug(value: str, fallback: str) -> str:
    cleaned = re.sub(r"[^a-z0-9]+", "-", value.strip().lower()).strip("-")
    if len(cleaned) >= 2 and SLUG_PATTERN.fullmatch(cleaned):
        return cleaned
    return fallback


def _social_error(status: int, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail=message)


# --- Privacy zones ----------------------------------------------------------


class PrivacyZoneIn(BaseModel):
    label: str = Field(min_length=1, max_length=80)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    radius_m: float = Field(gt=0, le=100_000)


class PrivacyZoneOut(BaseModel):
    id: UUID
    label: str
    lat: float
    lon: float
    radius_m: float


def _zone_out(zone: PrivacyZone) -> PrivacyZoneOut:
    return PrivacyZoneOut(
        id=zone.id,
        label=zone.label,
        lat=zone.lat,
        lon=zone.lon,
        radius_m=zone.radius_m,
    )


@router.get("/privacy-zones")
def list_privacy_zones(actor: Actor, db: DB) -> list[PrivacyZoneOut]:
    rows = db.scalars(
        select(PrivacyZone)
        .where(PrivacyZone.owner_id == actor)
        .order_by(PrivacyZone.created_at, PrivacyZone.id)
    ).all()
    return [_zone_out(row) for row in rows]


@router.post("/privacy-zones", status_code=201)
def create_privacy_zone(body: PrivacyZoneIn, actor: Actor, db: DB) -> PrivacyZoneOut:
    _lock(db, f"social:{actor}")
    zone = PrivacyZone(owner_id=actor, **body.model_dump())
    db.add(zone)
    db.flush()
    return _zone_out(zone)


@router.put("/privacy-zones/{zone_id}")
def update_privacy_zone(
    zone_id: UUID, body: PrivacyZoneIn, actor: Actor, db: DB
) -> PrivacyZoneOut:
    _lock(db, f"social:{actor}")
    zone = db.scalar(
        select(PrivacyZone)
        .where(PrivacyZone.id == zone_id, PrivacyZone.owner_id == actor)
        .with_for_update()
    )
    if zone is None:
        raise _social_error(404, "Privacy zone not found")
    zone.label = body.label
    zone.lat = body.lat
    zone.lon = body.lon
    zone.radius_m = body.radius_m
    db.flush()
    return _zone_out(zone)


@router.delete("/privacy-zones/{zone_id}", status_code=204)
def delete_privacy_zone(zone_id: UUID, actor: Actor, db: DB) -> Response:
    _lock(db, f"social:{actor}")
    zone = db.scalar(
        select(PrivacyZone).where(
            PrivacyZone.id == zone_id, PrivacyZone.owner_id == actor
        )
    )
    if zone is None:
        raise _social_error(404, "Privacy zone not found")
    db.delete(zone)
    return Response(status_code=204)


# --- Public activity cards --------------------------------------------------


class PublishIn(BaseModel):
    caption: str | None = Field(default=None, max_length=280)
    club_id: UUID | None = None


class PublicCardOut(BaseModel):
    id: UUID
    activity_id: UUID
    caption: str | None
    sport: str
    start_at: datetime | None
    duration_sec: float | None
    distance_m: float | None
    clipped_track: list[dict[str, object]]
    published_at: datetime


def _point(value: dict[str, object]) -> CoreTrackPoint:
    """A full ``TrackPoint`` for the Rust bridge; every field must be present."""
    return cast("CoreTrackPoint", {
        "timestamp_offset_sec": value.get("timestamp_offset_sec"),
        "lat": value.get("lat"),
        "lon": value.get("lon"),
        "altitude_m": value.get("altitude_m"),
        "heart_rate_bpm": value.get("heart_rate_bpm"),
        "power_watts": value.get("power_watts"),
        "cadence_rpm": value.get("cadence_rpm"),
        "speed_mps": value.get("speed_mps"),
        "temperature_c": value.get("temperature_c"),
    })


def _published_point(value: CoreTrackPoint) -> dict[str, object]:
    return {
        "timestamp_offset_sec": value.get("timestamp_offset_sec"),
        "lat": value.get("lat"),
        "lon": value.get("lon"),
        "altitude_m": value.get("altitude_m"),
    }


def _activity_points(db: Session, activity: Activity) -> list[CoreTrackPoint]:
    if activity.start_at is not None:
        rows = db.execute(
            select(
                ActivitySample.sampled_at,
                ActivitySample.lat,
                ActivitySample.lon,
                ActivitySample.heart_rate_bpm,
                ActivitySample.power_w,
                ActivitySample.speed_mps,
            )
            .where(
                ActivitySample.activity_id == activity.id,
                ActivitySample.lat.is_not(None),
                ActivitySample.lon.is_not(None),
            )
            .order_by(ActivitySample.sampled_at)
        ).all()
        points: list[CoreTrackPoint] = []
        for sampled_at, lat, lon, hr, power, speed in rows:
            points.append(
                _point(
                    {
                        "timestamp_offset_sec": max(
                            0, int((sampled_at - activity.start_at).total_seconds())
                        ),
                        "lat": lat,
                        "lon": lon,
                        "heart_rate_bpm": hr,
                        "power_watts": power,
                        "speed_mps": speed,
                    }
                )
            )
        if points:
            return points
    stream = activity.relative_stream or {}
    points = []
    for key in ("points", "untimed_points"):
        entries = cast(list[dict[str, object]], stream.get(key) or [])
        for raw in entries:
            if isinstance(raw, dict):
                points.append(_point(raw))
    return points


def _card_out(
    card: PublicActivityCard, activity: Activity, zones: list[CorePrivacyZone] | None = None,
) -> PublicCardOut:
    # Recheck existing cards too. Only remove points, never reconstruct the
    # original track when a zone is subsequently narrowed or deleted.
    track = card.clipped_track
    if zones and track:
        clipped = endurance_core.clip_track_points([_point(p) for p in track], zones)
        track = [_published_point(p) for p in clipped]
    return PublicCardOut(
        id=card.id,
        activity_id=card.activity_id,
        caption=card.caption,
        sport=activity.sport,
        start_at=activity.start_at,
        duration_sec=activity.duration_sec,
        distance_m=activity.distance_m,
        clipped_track=track,
        published_at=card.published_at,
    )


@router.post("/social/activities/{activity_id}/publish", status_code=201)
def publish_card(
    activity_id: UUID, body: PublishIn, actor: Actor, db: DB
) -> PublicCardOut:
    _lock(db, f"social:{actor}")
    # Lock the activity too: a concurrent merge/import may set
    # auto_share_blocked, and that decision must win over a stale read.
    activity = db.scalar(
        select(Activity)
        .where(Activity.id == activity_id, Activity.owner_id == actor)
        .with_for_update()
    )
    if activity is None:
        raise _social_error(404, "Activity not found")
    if activity.auto_share_blocked:
        reason = ingestion.share_reason(db, activity) or "private_source"
        raise _social_error(409, f"Automatic sharing is blocked: {reason}")
    if body.club_id is not None:
        membership = db.scalar(
            select(ClubMembership.id).where(
                ClubMembership.club_id == body.club_id,
                ClubMembership.member_id == actor,
            )
        )
        if membership is None:
            raise _social_error(403, "Join the club before posting there")
    duplicate = db.scalar(
        select(PublicActivityCard.id).where(
            PublicActivityCard.activity_id == activity.id,
            PublicActivityCard.owner_id == actor,
        )
    )
    if duplicate is not None:
        raise _social_error(409, "Activity is already published")
    zones = db.scalars(
        select(PrivacyZone).where(PrivacyZone.owner_id == actor)
    ).all()
    zone_payload: list[CorePrivacyZone] = [
        {"lat": zone.lat, "lon": zone.lon, "radius_m": zone.radius_m}
        for zone in zones
    ]
    clipped = endurance_core.clip_track_points(_activity_points(db, activity), zone_payload)
    card = PublicActivityCard(
        owner_id=actor,
        activity_id=activity.id,
        club_id=body.club_id,
        caption=body.caption,
        clipped_track=[_published_point(point) for point in clipped],
    )
    db.add(card)
    db.flush()
    return _card_out(card, activity)


@router.get("/social/cards")
def list_cards(actor: Actor, db: DB) -> list[PublicCardOut]:
    """Own cards plus cards clubmates shared to a club the actor belongs to.

    Cards whose activity became ``auto_share_blocked`` after publication (for
    example a Strava merge) disappear immediately; a public card never outlives
    the privacy decision of its source.
    """
    member_clubs = select(ClubMembership.club_id).where(
        ClubMembership.member_id == actor
    )
    cards = db.execute(
        select(PublicActivityCard, Activity)
        .join(Activity, Activity.id == PublicActivityCard.activity_id)
        .where(
            Activity.auto_share_blocked.is_(False),
            or_(
                PublicActivityCard.owner_id == actor,
                PublicActivityCard.club_id.in_(member_clubs),
            ),
        )
        .order_by(PublicActivityCard.published_at.desc())
    ).all()
    if not cards:
        return []
    owners = {card.owner_id for card, _ in cards}
    zones: dict[UUID, list[CorePrivacyZone]] = {}
    for zone in db.scalars(select(PrivacyZone).where(PrivacyZone.owner_id.in_(owners))):
        zones.setdefault(zone.owner_id, []).append({
            "lat": zone.lat, "lon": zone.lon, "radius_m": zone.radius_m,
        })
    return [_card_out(card, activity, zones.get(card.owner_id)) for card, activity in cards]


# --- Clubs ------------------------------------------------------------------


class ClubIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    timezone: str = Field(min_length=1, max_length=64)
    description: str | None = Field(default=None, max_length=500)

    @field_validator("timezone")
    @classmethod
    def _known_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise ValueError("unknown timezone") from exc
        return value


class ClubOut(BaseModel):
    id: UUID
    slug: str
    name: str
    timezone: str
    description: str | None
    members: int
    owner: bool


def _club_out(db: Session, club: Club, actor: UUID) -> ClubOut:
    members = len(
        db.scalars(
            select(ClubMembership.id).where(ClubMembership.club_id == club.id)
        ).all()
    )
    return ClubOut(
        id=club.id,
        slug=club.slug,
        name=club.name,
        timezone=club.timezone,
        description=club.description,
        members=members,
        owner=club.owner_id == actor,
    )


@router.post("/clubs", status_code=201)
def create_club(body: ClubIn, actor: Actor, db: DB) -> ClubOut:
    _lock(db, f"social:{actor}")
    slug = _slug(body.name, "club") + "-" + uuid4().hex[:6]
    club = Club(
        owner_id=actor,
        slug=slug,
        name=body.name,
        timezone=body.timezone,
        description=body.description,
    )
    db.add(club)
    db.flush()
    db.add(
        ClubMembership(
            owner_id=club.owner_id,
            club_id=club.id,
            member_id=actor,
            role="owner",
        )
    )
    db.flush()
    return _club_out(db, club, actor)


@router.get("/clubs")
def list_clubs(actor: Actor, db: DB) -> list[ClubOut]:
    clubs = db.scalars(
        select(Club)
        .join(ClubMembership, ClubMembership.club_id == Club.id)
        .where(ClubMembership.member_id == actor)
        .order_by(Club.created_at, Club.id)
    ).all()
    return [_club_out(db, club, actor) for club in clubs]


def _member_club(db: Session, club_id: UUID, actor: UUID) -> Club:
    club = db.scalar(
        select(Club)
        .join(ClubMembership, ClubMembership.club_id == Club.id)
        .where(Club.id == club_id, ClubMembership.member_id == actor)
    )
    if club is None:
        raise _social_error(404, "Club not found")
    return club


@router.get("/clubs/current-challenges")
def current_club_challenges(actor: Actor, db: DB) -> list[dict[str, object]]:
    local_day = func.date(func.timezone(Challenge.timezone, func.now()))
    rows = db.scalars(
        select(Challenge)
        .join(Club, Club.id == Challenge.club_id)
        .join(ClubMembership, ClubMembership.club_id == Club.id)
        .where(
            ClubMembership.member_id == actor,
            local_day.between(Challenge.starts_on, Challenge.ends_on),
        )
        .order_by(Challenge.ends_on, Challenge.name, Challenge.id)
    )
    return [_challenge_fields(row) for row in rows]


@router.get("/clubs/{club_id}")
def get_club(club_id: UUID, actor: Actor, db: DB) -> ClubOut:
    return _club_out(db, _member_club(db, club_id, actor), actor)


@router.post("/clubs/{club_id}/join", status_code=201)
def join_club(club_id: UUID, actor: Actor, db: DB) -> ClubOut:
    club = db.get(Club, club_id)
    if club is None:
        raise _social_error(404, "Club not found")
    _lock(db, f"club:{club.id}")
    db.execute(
        insert(ClubMembership)
        .values(
            owner_id=club.owner_id,
            club_id=club.id,
            member_id=actor,
            role="member",
        )
        .on_conflict_do_nothing(index_elements=["club_id", "member_id"])
    )
    db.flush()
    return _club_out(db, club, actor)


# --- Challenges -------------------------------------------------------------


Scoring = Literal["individual", "team"]


class ChallengeIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    slug: str | None = Field(default=None, max_length=64)
    mode: SkillMode
    sport_filter: SportFilter | None = None
    indoor_allowed: bool = True
    target_value: float = Field(gt=0, le=10_000_000)
    require_device_file: bool = False
    reward_type: RewardType | None = None
    reward_code_template: str | None = Field(default=None, max_length=120)
    draw_date: datetime | None = None
    starts_on: date
    ends_on: date
    scope: Literal["personal", "group", "club"] = "club"
    scoring: Scoring = "individual"
    timezone: str | None = Field(default=None, min_length=1, max_length=64)
    club_id: UUID | None = None
    daily_target: float | None = Field(default=None, gt=0, le=10_000_000)
    levels: list[int] | None = Field(default=None, max_length=5)

    @field_validator("levels", mode="before")
    @classmethod
    def _levels_shape(cls, value: object) -> object:
        if value is None:
            return None
        if not isinstance(value, list) or any(type(item) is not int for item in value):
            raise ValueError("levels must be integers")
        if not value:
            return None
        if len(set(value)) != len(value):
            raise ValueError("duplicate level")
        if any(item < 1 or item > 3660 for item in value):
            raise ValueError("invalid level")
        return sorted(value)

    @field_validator("slug")
    @classmethod
    def _slug_shape(cls, value: str | None) -> str | None:
        if value is not None and not SLUG_PATTERN.fullmatch(value):
            raise ValueError("bad slug")
        return value

    @model_validator(mode="after")
    def _consistent(self) -> ChallengeIn:
        if self.timezone is not None:
            ClubIn._known_timezone(self.timezone)
        if self.scope != "club" and self.club_id is not None:
            raise ValueError("only club goals have a club")
        if self.scoring == "team" and (
            self.scope == "personal" or self.mode == "plan_adherence"
        ):
            raise ValueError("incompatible team mode")
        if (self.scope != "club" or self.scoring == "team") and any(
            field is not None
            for field in (self.reward_type, self.reward_code_template, self.draw_date)
        ):
            raise ValueError("prizes require individual club scoring")
        if self.mode in challenge_service.DAILY_MODES and (
            self.scope == "club" or self.sport_filter is not None or self.require_device_file
        ):
            raise ValueError("invalid daily goal")
        if (self.mode in ("sleep", "step_days")) != (self.daily_target is not None):
            raise ValueError("invalid daily threshold")
        if self.mode == "sleep" and self.daily_target is not None and self.daily_target > 1440:
            raise ValueError("invalid sleep minutes")
        if self.ends_on < self.starts_on:
            raise ValueError("end before start")
        if self.sport_filter is None and self.mode in (
            "mono_sport_distance", "mono_sport_elevation"
        ):
            raise ValueError("mono sport needs a sport filter")
        if self.reward_type == "promo_code" and not self.reward_code_template:
            raise ValueError("promo code needs a template")
        if self.levels and self.mode != "active_days":
            raise ValueError("levels require active_days")
        if self.levels and self.scoring != "individual":
            raise ValueError("levels require individual scoring")
        if self.levels and max(self.levels) > self.target_value:
            raise ValueError("level exceeds target")
        return self


def _iso_day(value: object) -> str:
    # Pydantic's date also accepts Unix timestamps and midnight datetimes.
    if not isinstance(value, str) or not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise ValueError("Expected YYYY-MM-DD")
    return value


GoalDay = Annotated[date, BeforeValidator(_iso_day)]


class ChallengePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=120, pattern=r"^[^\x00]+$")
    ] | None = None
    target_value: float | None = Field(default=None, strict=True)
    starts_on: GoalDay | None = None
    ends_on: GoalDay | None = None
    daily_target: float | None = Field(default=None, strict=True)
    timezone: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=64, pattern=r"^[^\x00]+$"
        ),
    ] | None = None


class NicknameIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    nickname: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=32, pattern=r"^[^\x00]+$")
    ] | None


class InviteIn(BaseModel):
    scoring: Scoring


class MarkIn(BaseModel):
    value: float | None = Field(strict=True, ge=0, le=10_000_000)


class JoinIn(BaseModel):
    sponsor_consent: bool = False


def _challenge_fields(
    challenge: Challenge, *, levels: list[int] | None = None,
) -> dict[str, object]:
    fields: dict[str, object] = {
        "id": challenge.id,
        "club_id": challenge.club_id,
        "scope": challenge.scope,
        "scoring": challenge.scoring,
        "timezone": challenge.timezone,
        "daily_target": challenge.daily_target,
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
        "starts_on": challenge.starts_on,
        "ends_on": challenge.ends_on,
    }
    if levels:
        fields["levels"] = [{"days": days} for days in levels]
    if challenge.pilot_key is not None:
        fields["pilot_key"] = challenge.pilot_key
    return fields


def _create_goal(
    db: Session, actor: UUID, body: ChallengeIn, club_id: UUID | None,
) -> Challenge:
    zone = body.timezone
    if club_id is not None:
        club = _member_club(db, club_id, actor)
        if club.owner_id != actor:
            raise _social_error(403, "Only the club owner can create challenges")
        zone = body.timezone or club.timezone
        slug = body.slug or _slug(body.name, "challenge")[:57] + "-" + uuid4().hex[:6]
    else:
        if not zone:
            owner_zone = db.scalar(select(User.timezone).where(User.id == actor))
            zone = owner_zone or "UTC"
        # Private names must not be discoverable through public slug collisions.
        slug = uuid4().hex
    _lock(db, f"challenge-slug:{slug}")
    if db.scalar(select(Challenge.id).where(Challenge.slug == slug)) is not None:
        raise _social_error(409, "Challenge slug is already used")
    challenge = Challenge(
        **body.model_dump(exclude={"club_id", "slug", "timezone", "levels"}),
        owner_id=actor, club_id=club_id, timezone=zone, slug=slug,
    )
    if club_id is None:
        challenge.id = uuid4()
    db.add(challenge)
    db.flush()
    for days in body.levels or []:
        db.add(ChallengeLevel(owner_id=challenge.owner_id, challenge_id=challenge.id, days=days))
    db.flush()
    return challenge


@router.post("/clubs/{club_id}/challenges", status_code=201)
def create_challenge(
    club_id: UUID, body: ChallengeIn, actor: Actor, db: DB
) -> dict[str, object]:
    if body.scope != "club" or body.club_id not in (None, club_id):
        raise _social_error(422, "Invalid club challenge")
    challenge = _create_goal(db, actor, body, club_id)
    return _challenge_fields(challenge, levels=challenge_service.level_days(db, challenge))


def _visible_goal(db: Session, challenge_id: UUID, actor: UUID) -> Challenge:
    challenge = db.get(Challenge, challenge_id)
    if challenge is None or (challenge.scope == "personal" and challenge.owner_id != actor):
        raise _social_error(404, "Challenge not found")
    return challenge


def _locked_goal(db: Session, challenge_id: UUID, actor: UUID) -> Challenge:
    # Read only after any concurrent edit, join, deletion or reward has committed.
    challenge_service.lock(db, f"challenge:{challenge_id}")
    return _visible_goal(db, challenge_id, actor)


def _goal_controls(db: Session, challenge: Challenge, actor: UUID) -> tuple[bool, bool]:
    """Return can_edit_rules and can_delete, including prizes no longer displayed."""
    if challenge.owner_id != actor:
        return False, False
    entries = select(ChallengeEntry.id).where(ChallengeEntry.challenge_id == challenge.id)
    others, awarded = db.execute(select(
        entries.where(ChallengeEntry.athlete_id != actor).exists(),
        entries.where(or_(
            ChallengeEntry.unlocked_promo_code.is_not(None),
            ChallengeEntry.unlocked_certificate_id.is_not(None),
        )).exists(),
    )).one()
    if not awarded:
        awarded = db.scalar(
            select(ChallengeAward.challenge_id)
            .where(ChallengeAward.challenge_id == challenge.id)
            .limit(1)
        ) is not None
    return not (others or awarded), not awarded


def _my_entry(db: Session, challenge: Challenge, actor: UUID) -> ChallengeEntry | None:
    return db.scalar(select(ChallengeEntry).where(
        ChallengeEntry.challenge_id == challenge.id, ChallengeEntry.athlete_id == actor,
    ))


def _goal_view(
    db: Session, challenge: Challenge, actor: UUID, *, detail: bool = False,
) -> dict[str, object]:
    athletes = challenge_service.participants(db, challenge)
    joined = actor in athletes
    levels = challenge_service.level_days(db, challenge)
    # A link is sufficient to preview a group, never to read its scores.
    visible = joined or (detail and challenge.scope == "club")
    scores = challenge_service.current_scores(db, challenge, athletes) if visible else {}
    mine = scores.get(actor)
    my_value = mine.value if mine else None
    if levels and joined and mine is not None and challenge.scoring == "individual":
        # A read is enough to trigger the idempotent award for an already
        # eligible athlete; the unique key makes retries harmless.
        challenge_service.issue_level_awards(db, challenge, actor, mine.value)
    awards = (
        challenge_service.awards_for_athletes(db, challenge, [actor])[actor]
        if levels and joined else {}
    )
    progress = my_value
    rank = None
    if mine and challenge.scoring == "team":
        progress = sum(score.value for score in scores.values())
    elif mine and challenge.scope != "personal":
        rank = 1 + sum(score.value > mine.value for score in scores.values())
    fields = {
        **_challenge_fields(challenge),
        "owner": challenge.owner_id == actor, "joined": joined,
        "participant_count": len(athletes), "rank": rank,
        "progress_value": round(progress, 2) if progress is not None else None,
        "my_value": round(my_value, 2) if my_value is not None else None,
        "today_value": mine.day_value if mine else None,
        "marked_today": mine.marked if mine else False,
    }
    if levels:
        fields["levels"] = [
            {
                "days": days,
                "awarded": days in awards,
                "awarded_at": awards[days].isoformat() if days in awards else None,
            }
            for days in levels
        ]
    if not detail:
        return fields
    fields["can_edit_rules"], fields["can_delete"] = _goal_controls(db, challenge, actor)
    entry = _my_entry(db, challenge, actor) if joined else None
    return {
        "challenge": fields,
        "entry": (
            challenge_service.entry_out(
                challenge, entry, my_value, levels=levels, awards=list(awards)
            )
            if entry else None
        ),
        "participant_count": len(athletes),
        "leaderboard": challenge_service.leaderboard(challenge, scores, levels=levels),
    }


@router.get("/challenges")
def list_challenges(actor: Actor, db: DB) -> list[dict[str, object]]:
    joined = select(ChallengeEntry.challenge_id).where(ChallengeEntry.athlete_id == actor)
    clubs = select(ClubMembership.club_id).where(ClubMembership.member_id == actor)
    local_day = func.date(func.timezone(Challenge.timezone, func.now()))
    goals = db.scalars(
        select(Challenge).where(or_(
            Challenge.owner_id == actor,
            Challenge.id.in_(joined),
            Challenge.club_id.in_(clubs)
            & local_day.between(Challenge.starts_on, Challenge.ends_on),
        )).order_by(Challenge.ends_on, Challenge.name, Challenge.id)
    )
    return [_goal_view(db, goal, actor) for goal in goals]


@router.post("/challenges", status_code=201)
def create_diary_challenge(body: ChallengeIn, actor: Actor, db: DB) -> dict[str, object]:
    if body.scope == "club" and body.club_id is None:
        raise _social_error(422, "Club required")
    challenge = _create_goal(db, actor, body, body.club_id)
    challenge_service.join(db, challenge, actor, sponsor_consent=False)
    return _goal_view(db, challenge, actor)


@router.patch("/challenges/{challenge_id}", status_code=204)
def edit_challenge(challenge_id: UUID, body: ChallengePatch, actor: Actor, db: DB) -> None:
    challenge = _locked_goal(db, challenge_id, actor)
    if challenge.owner_id != actor:
        raise _social_error(403, "Only the owner can edit this challenge")
    changes = body.model_dump(exclude_unset=True)
    if "timezone" in changes and changes["timezone"] is None:
        raise _social_error(422, "Invalid challenge settings")
    current = {
        key: getattr(challenge, key)
        for key in ChallengeIn.model_fields
        if key != "levels"
    }
    current["levels"] = challenge_service.level_days(db, challenge) or None
    try:
        updated = ChallengeIn.model_validate({**current, **changes})
    except ValidationError as exc:
        raise _social_error(422, "Invalid challenge settings") from exc
    rules_changed = any(
        key != "name" and value != current[key] for key, value in changes.items()
    )
    if rules_changed:
        can_edit_rules, _ = _goal_controls(db, challenge, actor)
        if not can_edit_rules:
            raise _social_error(409, "Challenge rules are locked")
    for key in changes:
        setattr(challenge, key, getattr(updated, key))
    if rules_changed:
        entry = _my_entry(db, challenge, actor)
        if entry is not None:
            challenge_service.recompute(db, challenge, entry)


@router.delete("/challenges/{challenge_id}", status_code=204)
def delete_challenge(challenge_id: UUID, actor: Actor, db: DB) -> None:
    challenge = _locked_goal(db, challenge_id, actor)
    if challenge.owner_id != actor:
        raise _social_error(403, "Only the owner can delete this challenge")
    _, can_delete = _goal_controls(db, challenge, actor)
    if not can_delete:
        raise _social_error(409, "A challenge reward has already been issued")
    db.delete(challenge)


@router.get("/challenges/{challenge_id}/contributions")
def challenge_contributions(
    challenge_id: UUID, day: GoalDay, actor: Actor, db: DB,
) -> dict[str, object]:
    challenge = _visible_goal(db, challenge_id, actor)
    if challenge.scope == "personal" or _my_entry(db, challenge, actor) is None:
        raise _social_error(404, "Challenge not found")
    if not challenge.starts_on <= day <= challenge.ends_on:
        raise _social_error(422, "Outside challenge dates")
    return {"day": day, "rows": challenge_service.contributions(db, challenge, actor, day)}


@router.patch("/challenges/{challenge_id}/nickname", status_code=204)
def challenge_nickname(challenge_id: UUID, body: NicknameIn, actor: Actor, db: DB) -> None:
    challenge = _locked_goal(db, challenge_id, actor)
    entry = _my_entry(db, challenge, actor)
    if challenge.scope == "personal" or entry is None:
        raise _social_error(404, "Challenge not found")
    entry.nickname = body.nickname


@router.post("/challenges/{challenge_id}/invite")
def invite_challenge(
    challenge_id: UUID, body: InviteIn, actor: Actor, db: DB,
) -> dict[str, object]:
    challenge = _locked_goal(db, challenge_id, actor)
    if challenge.owner_id != actor or challenge.scope != "personal":
        raise _social_error(403, "Only your personal challenge can be opened")
    if body.scoring == "team" and challenge.mode == "plan_adherence":
        raise _social_error(422, "Incompatible team mode")
    challenge.scope = "group"
    challenge.scoring = body.scoring
    entry = _my_entry(db, challenge, actor)
    if entry is not None:
        challenge_service.recompute(db, challenge, entry)
    return _goal_view(db, challenge, actor)


@router.post("/challenges/{challenge_id}/mark")
def mark_challenge(challenge_id: UUID, body: MarkIn, actor: Actor, db: DB) -> dict[str, object]:
    challenge = _locked_goal(db, challenge_id, actor)
    entry = _my_entry(db, challenge, actor)
    if entry is None:
        raise _social_error(404, "Join the challenge first")
    today = datetime.now(ZoneInfo(challenge.timezone)).date()
    if not challenge.starts_on <= today <= challenge.ends_on:
        raise _social_error(422, "Outside challenge dates")
    if challenge.mode not in challenge_service.DAILY_MODES:
        raise _social_error(422, "This mode does not support marks")
    value = body.value
    if value is not None and (
        (challenge.mode == "habit" and value != 1)
        or (challenge.mode == "sleep" and value > 1440)
    ):
        raise _social_error(422, "Invalid daily value")
    mark = db.get(ChallengeMark, (challenge.id, actor, today))
    if value is None:
        if mark is not None:
            db.delete(mark)
    elif mark is None:
        db.add(ChallengeMark(challenge_id=challenge.id, athlete_id=actor, day=today, value=value))
    else:
        mark.value = value
    challenge_service.recompute(db, challenge, entry)
    return _goal_view(db, challenge, actor)


@router.post("/challenges/{challenge_id}/join")
def join_challenge(
    challenge_id: UUID, body: JoinIn, actor: Actor, db: DB
) -> dict[str, object]:
    challenge = _locked_goal(db, challenge_id, actor)
    entry, created = challenge_service.join(
        db, challenge, actor, sponsor_consent=body.sponsor_consent
    )
    levels = challenge_service.level_days(db, challenge)
    awards = (
        challenge_service.awards_for_athletes(db, challenge, [actor])[actor]
        if levels else {}
    )
    return {
        "created": created,
        "entry": challenge_service.entry_out(
            challenge, entry, levels=levels, awards=list(awards)
        ),
    }


@router.post("/challenges/{challenge_id}/recompute")
def recompute_challenge(
    challenge_id: UUID, actor: Actor, db: DB
) -> dict[str, object]:
    challenge = _locked_goal(db, challenge_id, actor)
    entry = db.scalar(
        select(ChallengeEntry)
        .where(
            ChallengeEntry.challenge_id == challenge.id,
            ChallengeEntry.athlete_id == actor,
        )
        .with_for_update()
    )
    if entry is None:
        raise _social_error(404, "Join the challenge first")
    challenge_service.recompute(db, challenge, entry)
    levels = challenge_service.level_days(db, challenge)
    awards = (
        challenge_service.awards_for_athletes(db, challenge, [actor])[actor]
        if levels else {}
    )
    return challenge_service.entry_out(challenge, entry, levels=levels, awards=list(awards))


@router.get("/challenges/{challenge_id}/invite-preview")
def challenge_invite_preview(
    challenge_id: UUID,
    actor: Actor,
    db: DB,
    request: Request,
    locale: Literal["ru", "en"] = "ru",
    url: str | None = Query(default=None, min_length=1, max_length=500),
) -> dict[str, object]:
    """Render email, Telegram and in-app invitations from one data structure.

    This endpoint is read-only and never sends or schedules a message.  The
    caller may pass an explicit URL for local/synthetic previews.
    """
    challenge = _visible_goal(db, challenge_id, actor)
    levels = challenge_service.level_days(db, challenge)
    default_path = (
        f"/c/{challenge.slug}" if challenge.scope == "club"
        else f"/community?goal={challenge.id}"
    )
    link = url or str(request.base_url).rstrip("/") + default_path
    pilot = rhythm_pilot.is_pilot_shape(challenge.mode, levels, challenge.pilot_key)
    data = challenge_invites.build_invite_data(
        locale=locale,
        title=rhythm_pilot.pilot_title(locale) if pilot else challenge.name,
        starts_on=challenge.starts_on,
        ends_on=challenge.ends_on,
        timezone=challenge.timezone,
        levels=levels,
        url=link,
        pilot=pilot,
    )
    return challenge_invites.render_invitation(data)


@router.get("/challenges/{challenge_id}/metrics")
def challenge_metrics(
    challenge_id: UUID, actor: Actor, db: DB,
) -> dict[str, object]:
    challenge = _visible_goal(db, challenge_id, actor)
    if challenge.owner_id != actor:
        raise _social_error(403, "Only the owner can read challenge metrics")
    return rhythm_pilot.challenge_metrics(db, challenge)


@router.get("/challenges/{challenge_id}")
def get_challenge(challenge_id: UUID, actor: Actor, db: DB) -> dict[str, object]:
    return _goal_view(db, _visible_goal(db, challenge_id, actor), actor, detail=True)


@router.get("/c/{slug}")
def public_challenge(slug: str, db: DB, response: Response) -> dict[str, object]:
    showcase = challenge_service.public_showcase(db, slug)
    if showcase is None:
        raise _social_error(404, "Challenge not found")
    response.headers["Cache-Control"] = "public, max-age=60"
    return showcase


# --- Achievements -----------------------------------------------------------


def _validated_timezone(timezone: str) -> str:
    try:
        ZoneInfo(timezone)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise _social_error(422, "Invalid social input") from exc
    return timezone


@router.get("/achievements")
def list_achievements(
    actor: Actor, db: DB,
    timezone: Annotated[str, Query(max_length=64)] = "UTC",
) -> dict[str, object]:
    _validated_timezone(timezone)
    history = achievements_engine.earned(db, actor)
    keys = {str(item["achievement_key"]) for item in history}
    if "challenge_finish" in keys:
        keys.add("challenge_finisher")
    mapped_finish = any(
        item["achievement_key"] == "challenge_finisher"
        and isinstance(item.get("occurrence_id"), str)
        and str(item["occurrence_id"]).startswith("challenge_finish:entry:")
        for item in history
    )
    if mapped_finish:
        keys.add("challenge_finisher")
    return {
        "catalog": achievements_engine.catalog_for(db, actor, keys),
        "earned": history,
        "progress": achievements_engine.progress(db, actor, timezone_name=timezone),
    }


@router.post("/achievements/evaluate")
def evaluate_achievements(
    actor: Actor,
    db: DB,
    week_start: Annotated[date | None, Query()] = None,
    timezone: Annotated[str, Query(max_length=64)] = "UTC",
) -> dict[str, object]:
    _validated_timezone(timezone)
    awarded = achievements_engine.evaluate(
        db, actor, week_start=week_start, timezone_name=timezone
    )
    return {"awarded": awarded}


class AchievementSettingsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    weekly_target_days: int | None = Field(default=None, ge=2, le=5)
    telegram_opt_in: bool | None = None
    in_app_enabled: bool | None = None


class RestDayIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    local_date: date


@router.get("/achievements/progress")
@router.get("/achievements/collection")
def achievements_progress(
    actor: Actor,
    db: DB,
    timezone: Annotated[str, Query(max_length=64)] = "UTC",
) -> dict[str, object]:
    _validated_timezone(timezone)
    return achievements_engine.progress(db, actor, timezone_name=timezone)


@router.put("/achievements/settings")
def update_achievement_settings(
    body: AchievementSettingsIn, actor: Actor, db: DB,
) -> dict[str, object]:
    return achievements_engine.update_settings(
        db, actor,
        weekly_target_days=body.weekly_target_days,
        telegram_opt_in=body.telegram_opt_in,
        in_app_enabled=body.in_app_enabled,
    )


@router.post("/achievements/rest-day")
def confirm_achievement_rest_day(
    body: RestDayIn, actor: Actor, db: DB,
    timezone: Annotated[str, Query(max_length=64)] = "UTC",
) -> dict[str, object]:
    _validated_timezone(timezone)
    as_of = datetime.now(UTC).astimezone(ZoneInfo(timezone)).date()
    if body.local_date > as_of:
        raise _social_error(422, "Invalid social input")
    return achievements_engine.confirm_rest_day(db, actor, body.local_date)


@router.post("/achievements/backfill")
def backfill_achievements(
    actor: Actor,
    db: DB,
    dry_run: Annotated[bool, Query()] = True,
    timezone: Annotated[str, Query(max_length=64)] = "UTC",
) -> dict[str, object]:
    _validated_timezone(timezone)
    return achievements_engine.backfill(
        db, actor, dry_run=dry_run, timezone_name=timezone
    )


@router.get("/achievements/notifications")
def achievement_notifications(actor: Actor, db: DB) -> list[dict[str, object]]:
    return achievements_engine.list_notifications(db, actor)


@router.post("/achievements/notifications/{notification_id}/read")
def read_achievement_notification(
    notification_id: UUID, actor: Actor, db: DB,
) -> dict[str, object]:
    found = achievements_engine.mark_notification_read(db, actor, notification_id)
    if not found:
        raise _social_error(404, "Notification not found")
    return {"read": True}


@router.get("/achievements/telegram-preview")
def telegram_achievement_preview(
    actor: Actor,
    db: DB,
    timezone: Annotated[str, Query(max_length=64)] = "UTC",
) -> dict[str, object]:
    _validated_timezone(timezone)
    return achievements_engine.telegram_preview(db, actor, timezone_name=timezone)


@router.post("/achievements/telegram-test")
def telegram_achievement_test(
    actor: Actor,
    db: DB,
    timezone: Annotated[str, Query(max_length=64)] = "UTC",
) -> dict[str, object]:
    _validated_timezone(timezone)
    # Preview only: this release performs no outbound network request.
    return achievements_engine.telegram_preview(db, actor, timezone_name=timezone)


# --- Owner and coach access to one activity ---------------------------------


def _activity_for_member(db: Session, activity_id: UUID, actor: UUID) -> Activity:
    activity = db.scalar(select(Activity).where(Activity.id == activity_id))
    if activity is None:
        raise _social_error(404, "Activity not found")
    if activity.owner_id == actor:
        return activity
    grant = db.scalar(
        select(CoachAthleteLink.id)
        .where(
            CoachAthleteLink.athlete_id == activity.owner_id,
            CoachAthleteLink.coach_id == actor,
        )
        .with_for_update(read=True)
    )
    if grant is None:
        raise _social_error(403, "Coach access revoked")
    return activity


class SurveyIn(BaseModel):
    rpe: int = Field(ge=1, le=10)
    feel: int = Field(ge=1, le=5)
    pain_flag: bool = False
    note: str | None = Field(default=None, max_length=500)


def _survey_out(survey: PostWorkoutSurvey) -> dict[str, object]:
    return {
        "activity_id": survey.activity_id,
        "rpe": survey.rpe,
        "feel": survey.feel,
        "pain_flag": survey.pain_flag,
        "note": survey.note,
        "updated_at": survey.updated_at,
    }


@router.post("/activities/{activity_id}/survey", status_code=201)
def save_survey(
    activity_id: UUID, body: SurveyIn, actor: Actor, db: DB
) -> dict[str, object]:
    activity = db.scalar(select(Activity).where(Activity.id == activity_id))
    if activity is None:
        raise _social_error(404, "Activity not found")
    if activity.owner_id != actor:
        raise _social_error(403, "Only the athlete answers their survey")
    _lock(db, f"social:{actor}")
    values = {
        "rpe": body.rpe,
        "feel": body.feel,
        "pain_flag": body.pain_flag,
        "note": body.note,
        "updated_at": datetime.now(UTC),
    }
    db.execute(
        insert(PostWorkoutSurvey)
        .values(owner_id=actor, activity_id=activity.id, **values)
        .on_conflict_do_update(
            index_elements=["activity_id", "owner_id"], set_=values
        )
    )
    db.flush()
    survey = db.scalar(
        select(PostWorkoutSurvey).where(
            PostWorkoutSurvey.activity_id == activity.id,
            PostWorkoutSurvey.owner_id == actor,
        )
    )
    assert survey is not None
    return _survey_out(survey)


@router.get("/activities/{activity_id}/survey")
def get_survey(activity_id: UUID, actor: Actor, db: DB) -> dict[str, object]:
    activity = _activity_for_member(db, activity_id, actor)
    survey = db.scalar(
        select(PostWorkoutSurvey).where(
            PostWorkoutSurvey.activity_id == activity.id,
            PostWorkoutSurvey.owner_id == activity.owner_id,
        )
    )
    if survey is None:
        raise _social_error(404, "No survey for this activity")
    return _survey_out(survey)


class FeedbackIn(BaseModel):
    id: UUID | None = None
    body: str = Field(min_length=1, max_length=2000)


def _message_out(message: WorkoutFeedbackMessage) -> dict[str, object]:
    return {
        "id": message.id,
        "activity_id": message.activity_id,
        "sender_id": message.sender_id,
        "role": "athlete" if message.sender_id == message.owner_id else "coach",
        "body": message.body,
        "created_at": message.created_at,
    }


@router.post("/activities/{activity_id}/feedback", status_code=201)
def send_feedback(
    activity_id: UUID, body: FeedbackIn, actor: Actor, db: DB
) -> dict[str, object]:
    activity = _activity_for_member(db, activity_id, actor)
    _lock(db, f"feedback:{activity.id}")
    content = body.body.strip()
    if not content:
        raise _social_error(422, "Empty message")
    message_id = uuid5(activity.id, f"{actor}:{body.id}") if body.id else uuid4()
    existing = db.get(WorkoutFeedbackMessage, message_id)
    if existing is not None:
        if existing.body != content:
            raise _social_error(409, "Message already sent with other text")
        return _message_out(existing)
    message = WorkoutFeedbackMessage(
        id=message_id,
        owner_id=activity.owner_id,
        activity_id=activity.id,
        sender_id=actor,
        body=content,
    )
    db.add(message)
    db.flush()
    return _message_out(message)


@router.get("/activities/{activity_id}/feedback")
def list_feedback(activity_id: UUID, actor: Actor, db: DB) -> dict[str, object]:
    activity = _activity_for_member(db, activity_id, actor)
    messages = db.scalars(
        select(WorkoutFeedbackMessage)
        .where(WorkoutFeedbackMessage.activity_id == activity.id)
        .order_by(WorkoutFeedbackMessage.created_at, WorkoutFeedbackMessage.id)
    ).all()
    return {"messages": [_message_out(message) for message in messages]}


# --- Verified coach showcase ------------------------------------------------


class ShowcaseIn(BaseModel):
    headline: str = Field(min_length=1, max_length=160)
    metric_label: MetricLabel
    anonymized: bool = True
    consent_showcase: bool = False


@router.post("/coaches/{coach_id}/showcase-entries", status_code=201)
def save_showcase_entry(
    coach_id: UUID, body: ShowcaseIn, actor: Actor, db: DB
) -> dict[str, object]:
    coach = db.get(User, coach_id)
    if coach is None:
        raise _social_error(404, "Coach not found")
    if coach_id == actor:
        raise _social_error(422, "Invalid social input")
    try:
        entry = coach_showcase.upsert_entry(
            db,
            actor,
            coach_id,
            headline=body.headline,
            metric_label=body.metric_label,
            anonymized=body.anonymized,
            consent_showcase=body.consent_showcase,
        )
    except PermissionError as exc:
        raise _social_error(403, "Coach link required") from exc
    assert entry is not None
    return {
        "id": entry.id,
        "coach_id": entry.coach_id,
        "headline": entry.headline,
        "metric_label": entry.metric_label,
        "anonymized": entry.anonymized,
        "consent_showcase": entry.consent_showcase,
    }


@router.get("/coaches/{coach_id}/showcase")
def coach_showcase_page(coach_id: UUID, db: DB, response: Response) -> dict[str, object]:
    cases = coach_showcase.showcase(db, coach_id)
    if cases is None:
        raise _social_error(404, "Coach not found")
    # Consent can be revoked at any moment; a cached named case would outlive it.
    response.headers["Cache-Control"] = "no-store"
    return {"coach_id": coach_id, "cases": cases}
