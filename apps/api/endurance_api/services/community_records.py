"""Hub-side segment results. Only officials can publish times, never an installation."""

import hashlib
import json
from datetime import UTC, date, datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import HTTPException
from pydantic import BaseModel, Field, StrictBool, StrictInt, model_validator
from sqlalchemy import text
from sqlalchemy.orm import Session

from endurance_api.services import community_hub as hub
from endurance_api.services import segment_match as gps
from endurance_api.services.challenges import lock

Category = Literal["open", "men", "women"]
Sport = Literal["running", "cycling"]
Evidence = Annotated[str, Field(min_length=3, max_length=160)]
Coordinate = Annotated[float, Field(strict=True, allow_inf_nan=False)]
MAX_TRACK = 24000


class CourseIn(hub.Input):
    name: str = Field(min_length=2, max_length=80)
    sport: Sport
    route: list[tuple[Coordinate, Coordinate]] = Field(min_length=2, max_length=500)


class Course(CourseIn):
    id: UUID
    distance_m: int


class Entry(BaseModel):
    alias: str
    me: bool
    elapsed_ms: int
    category: Category


class Attempt(BaseModel):
    fingerprint: hub.Fingerprint
    day: date
    elapsed_ms: int
    category: Category
    status: Literal["pending", "approved", "rejected"]
    reason: str | None


class Segment(Course):
    leaderboard: list[Entry] = Field(default_factory=list)
    attempts: list[Attempt] = Field(default_factory=list)


class Catalog(BaseModel):
    reviewer: bool = False
    segments: list[Segment]


class Claim(hub.Input):
    category: Category
    day: date
    fingerprint: hub.Fingerprint
    evidence: Evidence
    track: list[tuple[Coordinate, Coordinate, StrictInt]] = Field(
        min_length=3, max_length=MAX_TRACK
    )
    consent: StrictBool = Field(...)

    @model_validator(mode="after")
    def check(self):
        if not self.consent or self.day > datetime.now(UTC).date():
            raise ValueError("Invalid record request")
        return self


class Decision(hub.Input):
    expected_status: Literal["pending", "approved"]
    approve: StrictBool
    reason: Evidence
    verified: StrictBool

    @model_validator(mode="after")
    def check(self):
        if self.approve and not self.verified:
            raise ValueError("Confirm independent verification")
        return self


def create(db: Session, course: CourseIn) -> None:
    try:
        distance = gps.route_length(course.route, course.sport)
    except ValueError as exc:
        raise HTTPException(422, "Invalid segment geometry") from exc
    key = db.scalar(text("""
        INSERT INTO community.segments(id,name,sport,route,distance_m)
        VALUES (:id,:name,:sport,CAST(:route AS jsonb),:distance)
        ON CONFLICT DO NOTHING RETURNING id
    """), {"id": uuid4(), "sport": course.sport, "name": course.name,
           "route": json.dumps(course.route), "distance": distance})
    if key is None:
        raise HTTPException(409, "Duplicate segment")


def course_by_id(db: Session, segment: UUID) -> Course:
    row = db.execute(text("SELECT * FROM community.segments WHERE id=:id"),
                     {"id": segment}).mappings().first()
    if row is None:
        raise HTTPException(404, "Unknown segment")
    return Course.model_validate(row)


def catalog(db: Session, profile: hub.Profile) -> Catalog:
    # One snapshot for official placings and private pending or rejected attempts.
    rows = db.execute(text("""
        WITH best AS (
            SELECT segment_id, profile_id, category, min(elapsed_ms) AS elapsed_ms
            FROM community.attempts WHERE status='approved'
            GROUP BY segment_id, profile_id, category
        ), scores AS (
            SELECT segment_id, jsonb_agg(jsonb_build_object(
                'alias',alias,'me',p.id=:me,'category',category,'elapsed_ms',elapsed_ms
            ) ORDER BY elapsed_ms,alias) AS leaderboard
            FROM best b JOIN community.profiles p ON p.id=b.profile_id GROUP BY segment_id
        ), mine AS (
            SELECT segment_id, jsonb_agg(jsonb_build_object(
                'fingerprint',fingerprint,'category',category,'day',day,
                'elapsed_ms',elapsed_ms,'status',status,'reason',reason
            ) ORDER BY created_at DESC) AS attempts
            FROM community.attempts WHERE profile_id=:me AND status<>'withdrawn'
            GROUP BY segment_id
        )
        SELECT s.*, coalesce(scores.leaderboard,'[]'::jsonb) AS leaderboard,
               coalesce(mine.attempts,'[]'::jsonb) AS attempts
        FROM community.segments s LEFT JOIN scores ON scores.segment_id=s.id
        LEFT JOIN mine ON mine.segment_id=s.id ORDER BY s.name,s.id
    """), {"me": profile.id}).mappings()
    return Catalog(segments=[Segment.model_validate(row) for row in rows])


def submit(db: Session, profile: hub.Profile, segment: UUID, body: Claim) -> None:
    course = course_by_id(db, segment)
    # Serialize per athlete, including concurrent submissions from a second diary.
    lock(db, f"record:{profile.id}")
    request_key = hashlib.sha256(body.model_dump_json().encode()).digest()
    keys = {"profile": profile.id, "segment": segment, "fp": body.fingerprint}
    existing = db.execute(text("""
        SELECT status,request_key FROM community.attempts
        WHERE profile_id=:profile AND segment_id=:segment AND fingerprint=:fp FOR UPDATE
    """), keys).first()
    if existing:
        if existing.status == "withdrawn":
            raise HTTPException(410, "Result withdrawn")
        if existing.request_key != request_key:
            raise HTTPException(409, "Different recording or category")
        return
    if db.scalar(text("""
        SELECT count(*) >= 10 FROM community.attempts
        WHERE profile_id=:profile AND status='pending'
    """), keys):
        raise HTTPException(429, "Too many unreviewed attempts")
    try:
        result = gps.match(course.route, body.track, course.sport)
    except ValueError as exc:
        raise HTTPException(422, "Invalid segment effort") from exc
    if (result.start != 0 or result.end != len(body.track) - 1
            or body.track[0][2] != 0 or not 0 < result.elapsed_ms <= 86400000):
        raise HTTPException(422, "Submit only the matched interval")
    # A new account, date or idempotency key must not turn an identical trace
    # into another performance. This is a replay check, not proof of origin.
    trace_key = hashlib.sha256(json.dumps(body.track).encode()).digest()
    inserted = db.scalar(text("""
        INSERT INTO community.attempts(id,segment_id,profile_id,fingerprint,status,category,
                                       day,elapsed_ms,track,evidence,trace_key,request_key)
        VALUES (:id,:segment,:profile,:fp,'pending',:category,:day,:elapsed,
                CAST(:track AS jsonb),:evidence,:trace,:request)
        ON CONFLICT DO NOTHING RETURNING id
    """), {**keys, "id": uuid4(), "category": body.category, "day": body.day,
           "elapsed": result.elapsed_ms, "track": json.dumps(body.track),
           "evidence": body.evidence, "trace": trace_key, "request": request_key})
    if not inserted:
        raise HTTPException(409, "Duplicate effort")


def withdraw(db: Session, profile: hub.Profile, segment: UUID, fingerprint: str) -> None:
    # Deleting a course cascades to all attempts. A transport 404 alone
    # cannot certify this, so positively acknowledge absence here.
    if not db.scalar(text("SELECT 1 FROM community.segments WHERE id=:id FOR SHARE"),
                     {"id": segment}):
        return
    lock(db, f"record:{profile.id}")
    db.execute(text("""
        INSERT INTO community.attempts(id,segment_id,profile_id,fingerprint,status)
        VALUES (:id,:segment,:profile,:fp,'withdrawn')
        ON CONFLICT (segment_id,profile_id,fingerprint) DO UPDATE SET
            status='withdrawn',category=NULL,day=NULL,elapsed_ms=NULL,track=NULL,
            evidence=NULL,trace_key=NULL,request_key=NULL,reason=NULL,
            reviewed_by=NULL,reviewed_at=NULL
    """), {"id": uuid4(), "segment": segment, "profile": profile.id, "fp": fingerprint})


def review_queue(db: Session, reviewer: hub.Profile, offset: int) -> dict:
    # Bound memory even with long rides. Decided results carry no GPS or evidence.
    rows = db.execute(text("""
        SELECT a.id, segment_id, alias, day, elapsed_ms, category, status, reason,
               coalesce(evidence,'') AS evidence, coalesce(track,'[]'::jsonb) AS track,
               profile_id=:me AS own
        FROM community.attempts a JOIN community.profiles p ON p.id=a.profile_id
        WHERE status='approved' OR
              (status='pending' AND a.created_at>clock_timestamp()-interval '30 days')
        ORDER BY status='pending' DESC,profile_id=:me,a.created_at,a.id ASC LIMIT 9 OFFSET :pos
    """), {"me": reviewer.id, "pos": offset}).mappings().all()
    return {"items": [dict(row) for row in rows[:8]], "more": len(rows) > 8}


def decide(db: Session, reviewer: hub.Profile, case: UUID, body: Decision) -> None:
    row = db.execute(text("""
        SELECT profile_id,segment_id,status,category,
               created_at<=clock_timestamp()-interval '30 days' AS expired
        FROM community.attempts
        WHERE id=:id FOR UPDATE
    """), {"id": case}).first()
    if not row or row.status in ("withdrawn", "rejected"):
        raise HTTPException(404, "Attempt unavailable")
    if row.profile_id == reviewer.id:
        raise HTTPException(403, "Cannot judge own results")
    if row.status != body.expected_status:
        raise HTTPException(409, "Review state changed")
    if row.status == "pending" and row.expired:
        raise HTTPException(410, "Review window has closed")
    if body.approve:
        if row.status != "pending":
            raise HTTPException(409, "Already decided")
        lock(db, f"category:{row.profile_id}")
        if db.scalar(text("""
            SELECT 1 FROM community.attempts
            WHERE profile_id=:athlete AND segment_id=:segment
              AND status='approved' AND category<>:category
        """), {"athlete": row.profile_id, "segment": row.segment_id,
               "category": row.category}):
            raise HTTPException(409, "Inconsistent category")
    db.execute(text("""
        UPDATE community.attempts SET status=:status, reason=:reason,
               reviewed_at=now(),reviewed_by=:judge,track=NULL,evidence=NULL
        WHERE id=:id
    """), {"id": case, "status": "approved" if body.approve else "rejected",
           "reason": body.reason, "judge": reviewer.id})


def expire(db: Session) -> None:
    db.execute(text("DELETE FROM community.pairing_limits WHERE expires_at<=now()"))
    db.execute(text("DELETE FROM community.devices WHERE expires_at<=now() OR activate_by<=now()"))
    db.execute(text("""
        UPDATE community.attempts SET status='rejected',track=NULL,evidence=NULL
        WHERE status='pending' AND created_at < now()-interval '30 days'
    """))
