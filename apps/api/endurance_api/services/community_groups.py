"""Open club directory, members-only training sessions and opt-in standings."""

from datetime import UTC, date, datetime
from typing import Literal
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import AwareDatetime, BaseModel, Field, StrictBool, ValidationError, field_validator
from sqlalchemy import text
from sqlalchemy.orm import Session

from endurance_api.services import community_hub as hub

ClubAction = Literal["join", "leave"]
EventAction = Literal["join", "leave", "cancel"]


class GroupIn(hub.Input):
    name: str = Field(min_length=1, max_length=64)


class Visibility(hub.Input):
    enabled: StrictBool


class EventIn(hub.Input):
    starts_at: AwareDatetime
    sport: hub.Sport
    place: str = Field(min_length=1, max_length=200)
    capacity: int = Field(strict=True, ge=1, le=500)

    @field_validator("starts_at")
    @classmethod
    def future_utc(cls, value: datetime) -> datetime:
        if value <= datetime.now(UTC):
            raise ValueError("Expected a future start")
        return value.astimezone(UTC)


class Attendance(hub.Input):
    profile_id: UUID
    attended: StrictBool


class RaceIn(hub.Input):
    name: str = Field(min_length=1, max_length=96)
    sport: hub.Sport
    timezone: str = Field(min_length=1, max_length=64)
    starts_on: date
    ends_on: date
    target_m: hub.Metres


class Participant(hub.Profile):
    attended: bool


class Event(BaseModel):
    id: UUID
    sport: hub.Sport
    starts_at: datetime
    place: str
    capacity: int
    count: int
    joined: bool
    attended: bool
    participants: list[Participant]


class Standing(hub.Standing):
    activities: int


class Stat(BaseModel):
    sport: hub.Sport
    distance_m: int = 0
    activities: int = 0
    leaderboard: list[Standing] = Field(default_factory=list)


class Group(BaseModel):
    id: UUID
    name: str
    role: Literal["member", "owner"] | None
    count: int
    stats_enabled: bool
    events: list[Event] = Field(default_factory=list)
    stats: list[Stat] = Field(default_factory=list)


class Groups(BaseModel):
    groups: list[Group]
    global_enabled: bool
    global_stats: list[Stat] = Field(default_factory=list)
    awards: list[str] = Field(default_factory=list)


def create(db: Session, me: UUID, data: GroupIn) -> None:
    added = db.scalar(text("""
        INSERT INTO community.clubs(id, name, name_key, owner_id)
        VALUES (:id, :name, :key, :me) ON CONFLICT DO NOTHING RETURNING id
    """), {"id": uuid4(), "name": data.name, "key": hub._name_key(data.name), "me": me})
    if not added:
        raise HTTPException(409, "Club name already used")


def _lock_club(db: Session, club: UUID):
    # Serialize membership, capacity checks and attendance changes in this club.
    row = db.execute(text("""
        SELECT name, owner_id FROM community.clubs WHERE id = :club FOR UPDATE
    """), {"club": club}).mappings().first()
    if not row:
        raise HTTPException(404, "Unknown club")
    return row


def _organizer(db: Session, club: UUID, me: UUID) -> str:
    row = _lock_club(db, club)
    if row["owner_id"] != me:
        raise HTTPException(403, "Organizer required")
    return row["name"]


def membership(db: Session, me: UUID, club: UUID, action: ClubAction) -> None:
    group = _lock_club(db, club)
    params = {"club": club, "me": me}
    if action == "join":
        db.execute(text("""
            INSERT INTO community.group_members(club_id, profile_id) VALUES (:club, :me)
            ON CONFLICT DO NOTHING
        """), params)
    else:
        if me == group["owner_id"]:
            raise HTTPException(409, "Organizer cannot leave")
        db.execute(text("""
            DELETE FROM community.group_members WHERE club_id = :club AND profile_id = :me
        """), params)


def visibility(db: Session, me: UUID, club: UUID | None, choice: Visibility) -> None:
    if club is None:
        db.execute(text("""
            UPDATE community.profiles SET global_enabled = :enabled WHERE id = :me
        """), {"me": me, "enabled": choice.enabled})
    elif not db.scalar(text("""
        UPDATE community.group_members SET stats_enabled = :enabled
        WHERE club_id = :club AND profile_id = :me RETURNING profile_id
    """), {"club": club, "me": me, "enabled": choice.enabled}) and choice.enabled:
        # Opting out is idempotent even if the athlete left from another diary.
        raise HTTPException(403, "Membership required")


def race(db: Session, me: hub.Profile, club: UUID, body: RaceIn) -> None:
    name = _organizer(db, club, me.id)
    try:
        challenge = hub.ChallengeIn.model_validate({"club": name, **body.model_dump()})
    except ValidationError as exc:
        raise HTTPException(422, "Invalid challenge") from exc
    hub.create_challenge(db, me, challenge)


def schedule(db: Session, me: UUID, club: UUID, body: EventIn) -> None:
    _organizer(db, club, me)
    db.execute(text("""
        INSERT INTO community.group_events(id, club_id, starts_at, sport, place, capacity)
        VALUES (:id, :club, :starts_at, :sport, :place, :capacity)
    """), {**body.model_dump(), "id": uuid4(), "club": club})


def event(
    db: Session, me: UUID, event_id: UUID, action: EventAction | Attendance,
) -> None:
    club = db.scalar(text("""
        SELECT club_id FROM community.group_events WHERE id = :event
    """), {"event": event_id})
    if not club:
        raise HTTPException(404, "Unknown meeting")
    group = _lock_club(db, club)
    params = {"club": club, "event": event_id, "me": me}
    if not db.scalar(text("""
        SELECT 1 FROM community.group_members WHERE club_id = :club AND profile_id = :me
    """), params):
        raise HTTPException(403, "Membership required")
    if (isinstance(action, Attendance) or action == "cancel") and group["owner_id"] != me:
        raise HTTPException(403, "Organizer required")
    row = db.execute(text("""
        SELECT capacity, starts_at <= clock_timestamp() AS started
        FROM community.group_events WHERE id = :event AND club_id = :club
    """), params).mappings().first()
    if not row:
        raise HTTPException(404, "Unknown meeting")
    if isinstance(action, Attendance):
        if not row["started"]:
            raise HTTPException(409, "Meeting has not started")
        if not db.scalar(text("""
            UPDATE community.group_attendance SET attended = :attended
            WHERE event_id = :event AND profile_id = :profile_id RETURNING profile_id
        """), {**params, **action.model_dump()}):
            raise HTTPException(404, "Participant not registered")
        return
    if row["started"]:
        raise HTTPException(409, "Meeting already started")
    if action == "cancel":
        db.execute(text("DELETE FROM community.group_events WHERE id = :event"), params)
    elif action == "leave":
        db.execute(text("""
            DELETE FROM community.group_attendance WHERE event_id = :event AND profile_id = :me
        """), params)
    else:
        counts = db.execute(text("""
            SELECT count(*) AS taken, bool_or(profile_id = :me) AS registered
            FROM community.group_attendance WHERE event_id = :event
        """), params).mappings().one()
        if counts["registered"]:
            return
        if counts["taken"] >= row["capacity"]:
            raise HTTPException(409, "Meeting is full")
        db.execute(text("""
            INSERT INTO community.group_attendance(club_id, event_id, profile_id)
            VALUES (:club, :event, :me)
        """), params)


def _meetings(db: Session, me: UUID, clubs: dict[UUID, Group]) -> bool:
    # The only audience for the roster is the organizer. Members receive counts,
    # their own status and the meeting point. No location is sent to the directory.
    rows = db.execute(text("""
        SELECT e.club_id, e.id, e.sport, e.starts_at, e.place, e.capacity,
            count(a.profile_id) AS count, coalesce(bool_or(a.profile_id = :me), false) AS joined,
            coalesce(bool_or(a.attended AND a.profile_id = :me), false) AS attended,
            coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'alias', p.alias,
                'attended', a.attended) ORDER BY p.alias)
                FILTER (WHERE c.owner_id = :me AND p.id IS NOT NULL), '[]'::jsonb) AS participants
        FROM community.group_events e
        JOIN community.group_members m ON m.club_id = e.club_id AND m.profile_id = :me
        JOIN community.clubs c ON c.id = e.club_id
        LEFT JOIN community.group_attendance a ON a.event_id = e.id
        LEFT JOIN community.profiles p ON p.id = a.profile_id
        GROUP BY e.id ORDER BY e.starts_at, e.id
    """), {"me": me}).mappings()
    attended = False
    for row in rows:
        club = clubs.get(row["club_id"])
        if club and club.role:
            item = Event.model_validate(row)
            club.events.append(item)
            attended |= item.attended
    return attended


_MILESTONES = {
    "running": (5000, "first_5k"),
    "cycling": (100000, "century_ride"),
    "swimming": (1000, "swim_1k"),
}


def _standings(db: Session, me: UUID, clubs: dict[UUID, Group], result: Groups) -> None:
    # First select the permitted audience. Only then combine duplicate activities
    # within that audience. Disagreeing copies cannot increase a score.
    # Inline facts so PostgreSQL can apply each audience filter before scanning
    # contributions rather than materializing every athlete's history.
    rows = db.execute(text("""
        WITH facts AS NOT MATERIALIZED (
            SELECT f.profile_id, f.fingerprint, f.distance_m, c.club_id, c.sport
            FROM community.contributions f
            JOIN community.challenges c ON c.id = f.challenge_id
            WHERE f.distance_m IS NOT NULL
        ), permitted AS (
            SELECT 'personal' AS scope, NULL::uuid AS audience, f.*
            FROM facts f WHERE profile_id = :me
            UNION ALL
            SELECT 'global', NULL::uuid, f.*
            FROM facts f JOIN community.profiles p ON p.id = f.profile_id AND p.global_enabled
            UNION ALL
            SELECT 'club', f.club_id, f.*
            FROM facts f
            JOIN community.group_members m ON m.club_id = f.club_id
                AND m.profile_id = f.profile_id AND m.stats_enabled
            JOIN community.group_members viewer ON viewer.club_id = f.club_id
                AND viewer.profile_id = :me
        ), unique_facts AS (
            SELECT scope, audience, profile_id, sport, fingerprint, min(distance_m) AS distance_m
            FROM permitted
            GROUP BY scope, audience, profile_id, sport, fingerprint
            HAVING min(distance_m) = max(distance_m)
        )
        SELECT f.scope, f.audience, f.sport, p.alias, f.profile_id = :me AS me,
               sum(f.distance_m) AS distance_m, count(*) AS activities
        FROM unique_facts f JOIN community.profiles p ON p.id = f.profile_id
        GROUP BY f.scope, f.audience, f.sport, f.profile_id, p.alias
        ORDER BY f.sport, distance_m DESC, f.profile_id
    """), {"me": me}).mappings()
    stats: dict[tuple[UUID | None, str], Stat] = {}
    for row in rows:
        if row["scope"] == "personal":
            threshold, award = _MILESTONES[row["sport"]]
            if row["distance_m"] >= threshold:
                result.awards.append(award)
            continue
        key = row["audience"], row["sport"]
        if key not in stats:
            stats[key] = Stat(sport=row["sport"])
        stat = stats[key]
        entry = Standing.model_validate(row)
        stat.distance_m += entry.distance_m
        stat.activities += entry.activities
        stat.leaderboard.append(entry)

    for (club_id, _), stat in stats.items():
        if club_id is None:
            result.global_stats.append(stat)
        elif club_id in clubs and clubs[club_id].role:
            clubs[club_id].stats.append(stat)


def overview(db: Session, me: UUID) -> Groups:
    rows = db.execute(text("""
        SELECT c.id, c.name, count(m.profile_id) AS count,
            CASE WHEN c.owner_id = :me THEN 'owner'
                 WHEN bool_or(m.profile_id = :me) THEN 'member' END AS role,
            coalesce(bool_or(m.profile_id = :me AND m.stats_enabled), false) AS stats_enabled
        FROM community.clubs c
        LEFT JOIN community.group_members m ON m.club_id = c.id
        GROUP BY c.id ORDER BY c.name_key
    """), {"me": me}).mappings()
    clubs = {row["id"]: Group.model_validate(row) for row in rows}
    enabled = db.scalar(text("""
        SELECT global_enabled FROM community.profiles WHERE id = :me
    """), {"me": me})
    result = Groups(groups=list(clubs.values()), global_enabled=bool(enabled))
    _standings(db, me, clubs, result)
    if _meetings(db, me, clubs):
        result.awards.append("group_training")
    return result
