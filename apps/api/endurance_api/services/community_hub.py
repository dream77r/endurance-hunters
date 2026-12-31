"""Community standings computed from declared contributions, never from the diary."""

from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal
from unicodedata import normalize
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from endurance_api.core.security import DEMO_IDS
from endurance_api.services.challenges import lock

Sport = Literal["running", "cycling", "swimming"]
ClubAccess = Literal["open", "approval", "invite"]
# Deliberately generous ceiling for declared metres in one scoring day.
# A separate, reviewed GPS effort is required for an official record.
_MAX_MPS = {"running": 12.5, "cycling": 35, "swimming": 5}
Metres = Annotated[int, Field(strict=True, gt=0, le=100_000_000)]
Fingerprint = Annotated[str, Field(pattern=r"^[0-9a-f]{64}$")]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    @field_validator("day", "starts_on", "ends_on", mode="before", check_fields=False)
    @classmethod
    def calendar_date(cls, value: object) -> object:
        if type(value) is date:
            return value
        if (not isinstance(value, str) or len(value) != 10
                or date.fromisoformat(value).isoformat() != value):
            raise ValueError("Expected a calendar date")
        return value

    @field_validator("*", mode="before")
    @classmethod
    def printable(cls, value: object) -> object:
        if isinstance(value, str) and not value.isprintable():
            raise ValueError("Expected printable characters")
        return value


class ProfileIn(Input):
    alias: str = Field(min_length=2, max_length=32, pattern=r"^[^@]+$")


class Profile(BaseModel):
    id: UUID
    alias: str


class ChallengeIn(Input):
    club: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=96)
    sport: Sport
    starts_on: date
    ends_on: date
    timezone: str = Field(min_length=1, max_length=64)
    target_m: Metres

    @model_validator(mode="after")
    def valid_period(self):
        try:
            zone = ZoneInfo(self.timezone)
        except (ValueError, ZoneInfoNotFoundError) as exc:
            raise ValueError("Invalid timezone") from exc
        if self.ends_on < max(self.starts_on, datetime.now(zone).date()):
            raise ValueError("Invalid challenge dates")
        return self


class ContributionIn(Input):
    fingerprint: Fingerprint
    day: date
    distance_m: Metres
    sport: Sport


class Contribution(BaseModel):
    fingerprint: Fingerprint
    day: date
    distance_m: int


class Standing(BaseModel):
    alias: str
    distance_m: int
    me: bool


class Challenge(BaseModel):
    id: UUID
    club: str
    club_id: UUID | None = None
    access: ClubAccess = "open"
    name: str
    sport: Sport
    starts_on: date
    ends_on: date
    timezone: str
    target_m: int
    joined: bool
    accepting: bool = True
    total_m: int = 0
    my_m: int = 0
    earned: bool = False
    leaderboard: list[Standing] = Field(default_factory=list)
    contributions: list[Contribution] = Field(default_factory=list)
    withdrawn_fingerprints: list[str] = Field(default_factory=list)


class Dashboard(BaseModel):
    profile: Profile
    challenges: list[Challenge]


def get_profile(db: Session, owner: UUID) -> Profile | None:
    if owner in DEMO_IDS:
        return None
    row = db.execute(text("""
        SELECT id, alias FROM community.profiles WHERE owner_id = :owner
    """), {"owner": owner}).mappings().first()
    return Profile.model_validate(row) if row else None


def _name_key(name: str) -> str:
    return " ".join(normalize("NFKC", name).casefold().split())


def save_profile(db: Session, owner: UUID, body: ProfileIn) -> None:
    try:
        db.execute(text("""
            INSERT INTO community.profiles(id, owner_id, alias, alias_key)
            VALUES (:id, :owner, :alias, :key)
            ON CONFLICT (owner_id)
            DO UPDATE SET alias = excluded.alias, alias_key = excluded.alias_key
        """), {"id": uuid4(), "owner": owner, "alias": body.alias, "key": _name_key(body.alias)})
    except IntegrityError as exc:
        raise HTTPException(409, "Alias already used") from exc


def create_challenge(db: Session, profile: Profile, body: ChallengeIn) -> None:
    # Legacy clients can create open challenges by name. Never resolve a
    # restricted club by a user-entered name, even for its organizer.
    club = {"id": uuid4(), "owner": profile.id, "name": body.club, "key": _name_key(body.club)}
    db.execute(text("""
        INSERT INTO community.clubs(id, name, name_key, owner_id) VALUES (:id, :name, :key, :owner)
        ON CONFLICT (name_key) DO NOTHING
    """), club)
    club_id = db.scalar(text("""
        SELECT id FROM community.clubs
        WHERE name_key = :key AND owner_id = :owner AND access = 'open'
    """), club)
    if not club_id:
        raise HTTPException(409, "Club name already used")
    add_challenge(db, club_id, body)


def add_challenge(db: Session, club_id: UUID, body: ChallengeIn) -> None:
    if not db.scalar(text("SELECT 1 FROM pg_timezone_names WHERE name = :name"),
                     {"name": body.timezone}):
        raise HTTPException(422, "Unknown timezone")
    result = db.scalar(text("""
        INSERT INTO community.challenges(id, club_id, name, sport,
                                         starts_on, ends_on, timezone, target_m)
        VALUES (:id, :club_id, :name, :sport, :starts_on, :ends_on, :timezone, :target_m)
        ON CONFLICT DO NOTHING RETURNING id
    """), {**body.model_dump(), "id": uuid4(), "club_id": club_id})
    if not result:
        raise HTTPException(409, "Challenge already exists")


def _weekly(db: Session) -> UUID:
    today = datetime.now(UTC).date()
    start = today - timedelta(days=today.weekday())
    key = uuid5(NAMESPACE_URL, f"urn:endurance-hunters:community:5K:{start.isoformat()}")
    db.execute(text("""
        INSERT INTO community.challenges(id, club_id, name, sport,
                                         starts_on, ends_on, timezone, target_m)
        SELECT :id, id, '5K', 'running', :start, :end, 'UTC', 5000
        FROM community.clubs WHERE name_key = 'endurance hunters'
        ON CONFLICT (id) DO NOTHING
    """), {"id": key, "start": start, "end": start + timedelta(days=6)})
    return key


def dashboard(db: Session, profile: Profile) -> Dashboard:
    """Use one database snapshot for the ranking, own facts and withdrawn keys."""
    weekly = _weekly(db)
    rows = db.execute(text("""
        WITH visible AS (
            SELECT c.id, c.club_id, club.name AS club, club.access,
                   c.name, c.sport, c.starts_on, c.ends_on,
                   c.timezone, c.target_m, e.profile_id IS NOT NULL AS joined,
                   c.ends_on + 2 >= (now() AT TIME ZONE c.timezone)::date AS accepting
            FROM community.challenges c
            JOIN community.clubs club ON club.id = c.club_id
            LEFT JOIN community.entries e
                ON e.challenge_id = c.id AND e.profile_id = :me AND e.active
            LEFT JOIN community.group_members m ON m.club_id = club.id AND m.profile_id = :me
            WHERE (club.access = 'open' OR m.profile_id IS NOT NULL)
              AND (e.profile_id IS NOT NULL OR c.ends_on >= (now() AT TIME ZONE c.timezone)::date)
        ), totals AS (
            SELECT f.challenge_id, f.profile_id, p.alias, sum(f.distance_m) AS distance_m
            FROM community.contributions f
            JOIN visible v ON v.id = f.challenge_id AND v.joined
            JOIN community.profiles p ON p.id = f.profile_id
            WHERE f.distance_m IS NOT NULL GROUP BY f.challenge_id, f.profile_id, p.alias
        ), ranks AS (
            SELECT challenge_id,
                jsonb_agg(jsonb_build_object('alias', alias, 'distance_m', distance_m,
                          'me', profile_id = :me) ORDER BY distance_m DESC, profile_id) AS board
            FROM totals GROUP BY challenge_id
        ), own AS (
            SELECT challenge_id,
                jsonb_agg(jsonb_build_object('fingerprint', fingerprint, 'day', day,
                          'distance_m', distance_m) ORDER BY day DESC, fingerprint)
                    FILTER (WHERE day IS NOT NULL) AS facts,
                jsonb_agg(fingerprint ORDER BY fingerprint)
                    FILTER (WHERE day IS NULL) AS withdrawn
            FROM community.contributions WHERE profile_id = :me GROUP BY challenge_id
        )
        SELECT v.*, coalesce(r.board, '[]'::jsonb) AS leaderboard,
               coalesce(o.facts, '[]'::jsonb) AS contributions,
               coalesce(o.withdrawn, '[]'::jsonb) AS withdrawn_fingerprints
        FROM visible v
        LEFT JOIN ranks r ON r.challenge_id = v.id
        LEFT JOIN own o ON o.challenge_id = v.id
        ORDER BY (v.id = :weekly) DESC, v.joined DESC, v.starts_on DESC, v.id
    """), {"me": profile.id, "weekly": weekly}).mappings()
    challenges = []
    for row in rows:
        item = Challenge.model_validate(row)
        item.total_m = sum(entry.distance_m for entry in item.leaderboard)
        item.my_m = sum(entry.distance_m for entry in item.contributions)
        item.earned = item.my_m >= item.target_m
        challenges.append(item)
    return Dashboard(profile=profile, challenges=challenges)


def join(db: Session, profile: Profile, challenge_id: UUID) -> None:
    if not db.scalar(text("""
        SELECT 1 FROM community.challenges c JOIN community.clubs g ON g.id=c.club_id
        WHERE c.id = :challenge AND ends_on >= (now() AT TIME ZONE timezone)::date
          AND (g.access='open' OR EXISTS (SELECT 1 FROM community.group_members m
              WHERE m.club_id=g.id AND m.profile_id=:me FOR SHARE))
    """), {"challenge": challenge_id, "me": profile.id}):
        raise HTTPException(404, "Unknown or closed challenge")
    db.execute(text("""
        INSERT INTO community.entries(profile_id, challenge_id) VALUES (:profile, :challenge)
        ON CONFLICT (profile_id, challenge_id) DO UPDATE SET active=true
    """), {"profile": profile.id, "challenge": challenge_id})


def _require_entry(db: Session, profile: Profile, challenge_id: UUID):
    params = {"profile": profile.id, "challenge": challenge_id}
    row = db.execute(text("""
        SELECT sport, starts_on, ends_on, timezone
        FROM community.challenges c JOIN community.entries e ON c.id = e.challenge_id
        JOIN community.clubs g ON g.id=c.club_id
        WHERE e.profile_id = :profile AND c.id = :challenge AND e.active
            AND (g.access='open' OR EXISTS (SELECT 1 FROM community.group_members m
                WHERE m.club_id=g.id AND m.profile_id=:profile FOR SHARE))
        FOR SHARE OF e
    """), params).mappings().first()
    if not row:
        if db.scalar(text("""
            SELECT 1 FROM community.challenges c JOIN community.clubs g ON g.id=c.club_id
            WHERE c.id=:challenge AND g.access='open'
        """), params):
            raise HTTPException(403, "Join the challenge first")
        raise HTTPException(404, "Unknown challenge")
    return row


def share(db: Session, profile: Profile, challenge_id: UUID, body: ContributionIn) -> None:
    rules = _require_entry(db, profile, challenge_id)
    today = datetime.now(ZoneInfo(rules["timezone"])).date()
    if (body.sport != rules["sport"]
            or not rules["starts_on"] <= body.day <= min(today, rules["ends_on"])):
        raise HTTPException(422, "Activity outside challenge rules")

    values = {**body.model_dump(), "profile": profile.id, "challenge": challenge_id}
    lock(db, f"distance:{profile.id}:{body.sport}:{body.day}")
    # One athlete and sport can enter several challenges from multiple diaries.
    # Count each different activity once, even across different clubs.
    previous = db.scalar(text("""
        SELECT coalesce(sum(metres),0) FROM (
            SELECT max(f.distance_m) AS metres
            FROM community.contributions f
            JOIN community.challenges c ON f.challenge_id=c.id
            WHERE f.profile_id=:profile AND f.day=:day AND c.sport=:sport
              AND f.fingerprint<>:fingerprint
            GROUP BY f.fingerprint
        ) AS activities
    """), values)
    if int(previous or 0) + body.distance_m > _MAX_MPS[body.sport] * 86400:
        raise HTTPException(422, "Distance exceeds daily limit")
    # Allow two local calendar days for delayed uploads. Exact retries and
    # withdrawals still work after that window.
    if today > rules["ends_on"] + timedelta(days=2) and not db.scalar(text("""
        SELECT 1 FROM community.contributions
        WHERE profile_id=:profile AND challenge_id=:challenge AND fingerprint=:fingerprint
    """), values):
        raise HTTPException(422, "Submission window closed")
    inserted = db.scalar(text("""
        INSERT INTO community.contributions(profile_id, challenge_id, fingerprint, day, distance_m)
        VALUES (:profile, :challenge, :fingerprint, :day, :distance_m)
        ON CONFLICT DO NOTHING RETURNING fingerprint
    """), values)
    if inserted:
        return
    # A second installation must not overwrite either a prior score or a withdrawal.
    row = db.execute(text("""
        SELECT day, distance_m FROM community.contributions WHERE profile_id = :profile
            AND challenge_id = :challenge AND fingerprint = :fingerprint FOR UPDATE
    """), values).mappings().one()
    if row["day"] is None:
        raise HTTPException(410, "Contribution withdrawn")
    if (row["day"], row["distance_m"]) != (body.day, body.distance_m):
        raise HTTPException(409, "Conflicting contribution")


def withdraw(db: Session, profile: Profile, challenge_id: UUID, fingerprint: str) -> None:
    """Keep a tombstone even if the withdrawal beats the first upload."""
    if not db.scalar(text("""
        SELECT 1 FROM community.entries WHERE challenge_id=:id AND profile_id=:me FOR SHARE
    """), {"id": challenge_id, "me": profile.id}):
        # Absence is authoritative. A former member may still clear their own
        # contribution without gaining access to any club data.
        return
    db.execute(text("""
        INSERT INTO community.contributions(profile_id, challenge_id, fingerprint)
        VALUES (:profile, :challenge, :fingerprint)
        ON CONFLICT (profile_id, challenge_id, fingerprint)
        DO UPDATE SET day = NULL, distance_m = NULL
    """), {"profile": profile.id, "challenge": challenge_id, "fingerprint": fingerprint})
