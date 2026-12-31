"""Club directory, membership, members-only training sessions and opt-in standings."""

import hashlib
import secrets
from datetime import UTC, date, datetime
from typing import Literal
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import AwareDatetime, BaseModel, Field, StrictBool, ValidationError, field_validator
from sqlalchemy import text
from sqlalchemy.orm import Session

from endurance_api.services import community_hub as hub
from endurance_api.services.medal_stats import MedalStats

ClubAction = Literal["join", "leave", "request", "cancel", "revoke"]
Decision = Literal["approve", "reject"]
EventAction = Literal["join", "leave", "cancel"]


class GroupIn(hub.Input):
    name: str = Field(min_length=1, max_length=64)
    access: hub.ClubAccess = "open"


class Ticket(hub.Input):
    code: str = Field(pattern=r"^[A-Za-z0-9_-]{24}$")

    def digest(self) -> bytes:
        return hashlib.sha256(self.code.encode()).digest()


class IssuedTicket(Ticket):
    expires_at: AwareDatetime


class Preview(BaseModel):
    id: UUID
    name: str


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
    access: hub.ClubAccess = "open"
    pending: bool = False
    invite_expires_at: AwareDatetime | None = None
    requests: list[hub.Profile] = Field(default_factory=list)
    members: list[hub.Profile] = Field(default_factory=list)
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
    award_days: dict[str, date] = Field(default_factory=dict)
    rarity: dict[str, float] = Field(default_factory=dict)


def create(db: Session, me: UUID, data: GroupIn) -> None:
    # A secret name must not be discoverable via duplicate-name errors.
    key = hub._name_key(data.name) if data.access != "invite" else f"\x01{uuid4()}"
    added = db.scalar(text("""
        INSERT INTO community.clubs(id, name, name_key, owner_id, access)
        VALUES (:id, :name, :key, :me, :access) ON CONFLICT DO NOTHING RETURNING id
    """), {"id": uuid4(), "name": data.name, "key": key, "me": me, "access": data.access})
    if not added:
        raise HTTPException(409, "Club name already used")


def _lock_club(db: Session, club: UUID):
    # Serialize membership, capacity checks and attendance changes in this club.
    row = db.execute(text("""
        SELECT name, owner_id, access FROM community.clubs WHERE id = :club FOR UPDATE
    """), {"club": club}).mappings().first()
    if not row:
        raise HTTPException(404, "Unknown club")
    return row


def _organizer(db: Session, club: UUID, me: UUID):
    row = _lock_club(db, club)
    if row["owner_id"] != me:
        if row["access"] == "invite" and not db.scalar(text("""
            SELECT 1 FROM community.group_members WHERE club_id=:club AND profile_id=:me
        """), {"club": club, "me": me}):
            raise HTTPException(404, "Unknown club")
        raise HTTPException(403, "Organizer required")
    return row


def _admit(db: Session, club: UUID, me: UUID) -> None:
    db.execute(text("""
        INSERT INTO community.group_members(club_id, profile_id) VALUES (:club, :me)
        ON CONFLICT DO NOTHING
    """), {"club": club, "me": me})


def _depart(db: Session, club: UUID, me: UUID, access: hub.ClubAccess) -> None:
    params = {"club": club, "me": me}
    # Membership is locked before entries, just as in join/share. A late upload
    # cannot publish a result after removal. Retain withdrawal markers.
    removed = db.scalar(text("""
        DELETE FROM community.group_members WHERE club_id = :club AND profile_id = :me
        RETURNING profile_id
    """), params)
    if access == "invite" and not removed:
        raise HTTPException(404, "Unknown club")
    if access != "open":
        db.execute(text("""
            UPDATE community.entries e SET active=false FROM community.challenges c
            WHERE e.challenge_id=c.id AND c.club_id=:club AND e.profile_id=:me
        """), params)
        db.execute(text("""
            UPDATE community.contributions f SET day=NULL, distance_m=NULL
            FROM community.challenges c
            WHERE f.challenge_id=c.id AND c.club_id=:club AND f.profile_id=:me
        """), params)


def membership(db: Session, me: UUID, club: UUID, action: ClubAction) -> None:
    group = _lock_club(db, club)
    params = {"club": club, "me": me}
    mode = group["access"]
    if action == "join" and mode == "open":
        _admit(db, club, me)
    elif action == "request" and mode == "approval":
        db.execute(text("""
            INSERT INTO community.join_requests(id, club_id, profile_id)
            SELECT gen_random_uuid(), :club, :me WHERE NOT EXISTS (
                SELECT 1 FROM community.group_members WHERE club_id=:club AND profile_id=:me
            ) ON CONFLICT DO NOTHING
        """), params)
    elif action == "cancel" and mode == "approval":
        db.execute(text("""
            DELETE FROM community.join_requests WHERE club_id=:club AND profile_id=:me
        """), params)
    elif action == "revoke" and mode == "invite" and me == group["owner_id"]:
        db.execute(text("DELETE FROM community.club_invites WHERE club_id=:club"), params)
    elif action == "leave":
        if me == group["owner_id"]:
            raise HTTPException(409, "Organizer cannot leave")
        _depart(db, club, me, mode)
    else:
        raise HTTPException(404, "Unknown club action")


def decide(db: Session, me: UUID, club: UUID, request: UUID, action: Decision) -> None:
    _organizer(db, club, me)
    candidate = db.scalar(text("""
        DELETE FROM community.join_requests WHERE club_id=:club AND id=:id RETURNING profile_id
    """), {"club": club, "id": request})
    if not candidate:
        raise HTTPException(404, "Request no longer pending")
    if action == "approve":
        _admit(db, club, candidate)


def remove(db: Session, me: UUID, club: UUID, member: UUID) -> None:
    mode = _organizer(db, club, me)["access"]
    if member == me or mode == "open":
        raise HTTPException(409, "Only members of restricted clubs can be removed")
    _depart(db, club, member, mode)


def issue(db: Session, me: UUID, club: UUID) -> IssuedTicket:
    if _organizer(db, club, me)["access"] != "invite":
        raise HTTPException(409, "Not an invitation-only club")
    ticket = Ticket(code=secrets.token_urlsafe(18))
    expires = db.execute(text("""
        INSERT INTO community.club_invites(club_id,code_hash,expires_at)
        VALUES (:club,:digest,clock_timestamp()+interval '7 days')
        ON CONFLICT (club_id) DO UPDATE
            SET code_hash=excluded.code_hash, expires_at=excluded.expires_at
        RETURNING expires_at
    """), {"club": club, "digest": ticket.digest()}).scalar_one()
    return IssuedTicket(code=ticket.code, expires_at=expires)


def preview(db: Session, ticket: Ticket) -> Preview:
    row = db.execute(text("""
        SELECT c.id,c.name FROM community.club_invites i JOIN community.clubs c ON c.id=i.club_id
        WHERE c.access='invite' AND i.code_hash=:digest AND i.expires_at>clock_timestamp()
    """), {"digest": ticket.digest()}).mappings().first()
    if not row:
        raise HTTPException(404, "Invitation unavailable")
    return Preview.model_validate(row)


def accept(db: Session, me: UUID, club: UUID, ticket: Ticket) -> None:
    if _lock_club(db, club)["access"] != "invite" or not db.scalar(text("""
        DELETE FROM community.club_invites WHERE club_id=:club AND code_hash=:digest
        AND expires_at>clock_timestamp() RETURNING club_id
    """), {"club": club, "digest": ticket.digest()}):
        raise HTTPException(404, "Invitation unavailable")
    if db.scalar(text("""
        SELECT 1 FROM community.group_members WHERE club_id=:club AND profile_id=:me
    """), {"club": club, "me": me}):
        raise HTTPException(409, "Already a member")
    _admit(db, club, me)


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
    name = _organizer(db, club, me.id)["name"]
    try:
        challenge = hub.ChallengeIn.model_validate({"club": name, **body.model_dump()})
    except ValidationError as exc:
        raise HTTPException(422, "Invalid challenge") from exc
    hub.add_challenge(db, club, challenge)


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
        if group["access"] == "invite":
            raise HTTPException(404, "Unknown meeting")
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
            SELECT f.profile_id, f.fingerprint, f.distance_m, f.day, c.club_id, c.sport
            FROM community.contributions f
            JOIN community.challenges c ON c.id = f.challenge_id
            WHERE f.distance_m IS NOT NULL
        ), permitted AS (
            SELECT 'personal' AS scope, NULL::uuid AS audience, f.*
            FROM facts f WHERE profile_id = :me
            UNION ALL
            SELECT 'global', NULL::uuid, f.*
            FROM facts f JOIN community.profiles p ON p.id = f.profile_id AND p.global_enabled
            JOIN community.clubs g ON g.id=f.club_id AND g.access='open'
            UNION ALL
            SELECT 'club', f.club_id, f.*
            FROM facts f
            JOIN community.group_members m ON m.club_id = f.club_id
                AND m.profile_id = f.profile_id AND m.stats_enabled
            JOIN community.group_members viewer ON viewer.club_id = f.club_id
                AND viewer.profile_id = :me
        ), unique_facts AS (
            SELECT scope, audience, profile_id, sport, fingerprint,
                   min(day) AS day, min(distance_m) AS distance_m
            FROM permitted
            GROUP BY scope, audience, profile_id, sport, fingerprint
            HAVING min(distance_m) = max(distance_m)
        )
        SELECT f.scope, f.audience, f.sport, p.alias, f.profile_id = :me AS me,
               sum(f.distance_m) AS distance_m, count(*) AS activities,
               f.profile_id, max(f.distance_m) AS longest,
               array_agg(f.day ORDER BY f.day, f.fingerprint)
                   FILTER (WHERE f.scope IN ('personal', 'global')) AS days,
               array_agg(f.distance_m ORDER BY f.day, f.fingerprint)
                   FILTER (WHERE f.scope = 'personal') AS distances
        FROM unique_facts f JOIN community.profiles p ON p.id = f.profile_id
        GROUP BY f.scope, f.audience, f.sport, f.profile_id, p.alias
        ORDER BY f.sport, distance_m DESC, f.profile_id
    """), {"me": me}).mappings()
    stats: dict[tuple[UUID | None, str], Stat] = {}
    medals = MedalStats()
    for row in rows:
        if row["scope"] == "personal":
            threshold, award = _MILESTONES[row["sport"]]
            if row["distance_m"] >= threshold:
                result.awards.append(award)
                running = 0
                for day, meters in zip(row["days"], row["distances"], strict=True):
                    running += meters
                    if running >= threshold:
                        result.award_days[award] = day
                        break
            continue
        if row["scope"] == "global":
            medals.add(str(row["profile_id"]), row["sport"], row["distance_m"],
                       row["longest"], row["days"])
        key = row["audience"], row["sport"]
        if key not in stats:
            stats[key] = Stat(sport=row["sport"])
        stat = stats[key]
        entry = Standing.model_validate(row)
        stat.distance_m += entry.distance_m
        stat.activities += entry.activities
        stat.leaderboard.append(entry)

    result.rarity = medals.percentages()
    for (club_id, _), stat in stats.items():
        if club_id is None:
            result.global_stats.append(stat)
        elif club_id in clubs and clubs[club_id].role:
            clubs[club_id].stats.append(stat)


def overview(db: Session, me: UUID) -> Groups:
    rows = db.execute(text("""
        SELECT c.id, c.name, c.access, count(m.profile_id) AS count,
            EXISTS (SELECT 1 FROM community.join_requests r
                    WHERE r.club_id=c.id AND r.profile_id=:me) AS pending,
            CASE WHEN c.owner_id=:me THEN (
                SELECT i.expires_at FROM community.club_invites i
                WHERE i.club_id=c.id AND i.expires_at>clock_timestamp()
            ) END AS invite_expires_at,
            CASE WHEN c.owner_id=:me AND c.access='approval' THEN coalesce((
                SELECT jsonb_agg(jsonb_build_object('id',r.id,'alias',a.alias) ORDER BY a.alias)
                FROM community.join_requests r JOIN community.profiles a ON a.id=r.profile_id
                WHERE r.club_id=c.id
            ),'[]'::jsonb) ELSE '[]'::jsonb END AS requests,
            coalesce(jsonb_agg(jsonb_build_object('id',p.id,'alias',p.alias) ORDER BY p.alias)
                FILTER (WHERE c.owner_id=:me AND c.access<>'open' AND p.id<>:me),
                '[]'::jsonb) AS members,
            CASE WHEN c.owner_id = :me THEN 'owner'
                 WHEN bool_or(m.profile_id = :me) THEN 'member' END AS role,
            coalesce(bool_or(m.profile_id = :me AND m.stats_enabled), false) AS stats_enabled
        FROM community.clubs c
        LEFT JOIN community.group_members m ON m.club_id = c.id
        LEFT JOIN community.profiles p ON p.id=m.profile_id
        WHERE c.access<>'invite' OR EXISTS (
            SELECT 1 FROM community.group_members mine WHERE mine.club_id=c.id
                AND mine.profile_id=:me)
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
