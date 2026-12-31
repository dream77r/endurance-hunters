"""Official records use a separate opt-in flow, unrelated to distance challenges."""

from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query
from pydantic import StrictBool
from sqlalchemy import select

from endurance_api.core.db import DB
from endurance_api.models.activity import Activity, ActivitySample
from endurance_api.models.community_sync import Delivery
from endurance_api.routers import community_hub
from endurance_api.routers.community import OK, Member, _result
from endurance_api.services import community_hub as hub
from endurance_api.services import community_records as records
from endurance_api.services import community_sync as sync
from endurance_api.services.challenges import CHALLENGE_SPORTS
from endurance_api.services.segment_preview import preview

router = APIRouter(prefix="/community/segments", tags=["community"])
hub_router = APIRouter(prefix="/community-hub/segments", tags=["community-hub"])


@hub_router.get("")
def catalog(db: DB, profile: community_hub.Member):
    return records.catalog(db, profile)


@hub_router.get("/{segment}")
def geometry(db: DB, profile: community_hub.Member, segment: UUID):
    return records.course_by_id(db, segment)


@hub_router.post("/{segment}/attempts")
def submit(db: DB, profile: community_hub.Member, segment: UUID, body: records.Claim):
    records.submit(db, profile, segment, body)
    return OK


@hub_router.delete("/{segment}/attempts/{fingerprint}")
def withdraw(db: DB, profile: community_hub.Member, segment: UUID,
             fingerprint: hub.Fingerprint):
    records.withdraw(db, profile, segment, fingerprint)
    return OK


def _reviewer(user: sync.Member) -> bool:
    settings = user.app.state.settings
    return bool(settings.community_hub and not user.link
                and user.owner in settings.community_reviewers)


def _require_reviewer(user: sync.Member):
    if not _reviewer(user):
        raise HTTPException(403, "Hub reviewer required")


@router.get("")
def segments(user: Member):
    if user.link:
        board = sync.remote(user.app, "GET", "/segments", records.Catalog, token=user.token)
        # A second diary must be able to withdraw the athlete's visible result
        # during an outage, even if it has never downloaded any candidate tracks.
        user.link.efforts = {
            str(s.id): [a.fingerprint for a in s.attempts] for s in board.segments if s.attempts
        }
    else:
        board = records.catalog(user.db, user.profile)
    board.reviewer = _reviewer(user)
    return board


@router.post("")
def create(user: Member, body: records.CourseIn):
    _require_reviewer(user)
    records.create(user.db, body)
    return OK


@router.get("/review")
def queue(user: Member, offset: Annotated[int, Query(ge=0)] = 0):
    _require_reviewer(user)
    return records.review_queue(user.db, user.profile, offset)


@router.post("/review/{case}")
def review(user: Member, case: UUID, body: records.Decision):
    _require_reviewer(user)
    records.decide(user.db, user.profile, case, body)
    return OK


@router.get("/{segment}/candidates")
def candidates(user: Member, segment: UUID):
    if user.link:
        course = sync.remote(user.app, "GET", f"/segments/{segment}", records.Course,
                             token=user.token)
        if course.id != segment:
            raise HTTPException(409, "Changed segment")
        # Only public geometry goes in the consent cache. Never cache rankings.
        user.link.courses = {
            **dict(list(user.link.courses.items())[-9:]),
            str(segment): course.model_dump(mode="json"),
        }
    else:
        course = records.course_by_id(user.db, segment)
    query = sync.shareable(user.owner).where(
        Activity.sport == CHALLENGE_SPORTS[course.sport],
        select(1).where(ActivitySample.activity_id == Activity.id,
                        ActivitySample.lat.is_not(None),
                        ActivitySample.lon.is_not(None)).exists(),
    ).order_by(Activity.start_at.desc(), Activity.id).limit(50)
    known = set(user.db.scalars(
        select(Delivery.fingerprint).where(
            Delivery.owner_id == user.owner, Delivery.profile_id == user.profile.id,
            Delivery.server == user.server, Delivery.kind == "segment",
            Delivery.challenge_id == segment, Delivery.status != "rejected",
        )
    ))
    choices = []
    for row in user.db.scalars(query):
        effort = preview(user.db, user.profile.id, row, course)
        if effort and effort.fingerprint not in known:
            choices.append(effort.choice(row))
    return {"activities": choices}


class Consent(hub.Input):
    activity_id: UUID
    category: records.Category
    evidence: records.Evidence
    digest: hub.Fingerprint
    consent: StrictBool


@router.post("/{segment}/attempts")
def apply(user: Member, segment: UUID, body: Consent):
    if not body.consent:
        raise HTTPException(422, "Confirm GPS sharing")
    if user.link:
        cached = user.link.courses.get(str(segment))
        if not cached:
            raise HTTPException(409, "Refresh the preview")
        course = records.Course.model_validate(cached)
    else:
        course = records.course_by_id(user.db, segment)
    row = user.db.scalar(
        sync.shareable(user.owner).where(Activity.id == body.activity_id).with_for_update()
    )
    effort = preview(user.db, user.profile.id, row, course) if row else None
    if not effort or effort.digest != body.digest:
        raise HTTPException(409, "Recording has changed")
    key = user.key(segment, effort.fingerprint, "segment")
    job = user.db.get(Delivery, key)
    if job and job.status in ("withdrawn", "withdrawing"):
        raise HTTPException(410, "Attempt withdrawn")
    if job and job.status != "rejected":
        if (job.approved_digest != body.digest or not job.segment
                or job.segment["category"] != body.category):
            raise HTTPException(409, "Different attempt pending")
    else:
        if not job:
            job = Delivery(
                owner_id=user.owner, profile_id=user.profile.id, server=user.server,
                challenge_id=segment, fingerprint=effort.fingerprint, kind="segment",
            )
            user.db.add(job)
        job.activity_id = body.activity_id
        job.approved_digest = body.digest
        job.segment = {
            "course": course.model_dump(mode="json"), "category": body.category,
            "start": effort.start.isoformat(), "end": effort.end.isoformat(),
        }
        job.proof = sync.seal_proof(user, job, body.evidence)
        job.status = "queued"
        job.check_at = datetime.now(UTC)
    return _result(sync.dispatch(user, job))


@router.delete("/{segment}/attempts/{fingerprint}")
def revoke(user: Member, segment: UUID, fingerprint: hub.Fingerprint):
    job = user.db.get(Delivery, user.key(segment, fingerprint, "segment"))
    if not job:
        if user.link and fingerprint not in user.link.efforts.get(str(segment), []):
            raise HTTPException(409, "Refresh attempts first")
        elif not user.link:
            records.course_by_id(user.db, segment)
        job = Delivery(
            owner_id=user.owner, profile_id=user.profile.id, server=user.server,
            challenge_id=segment, fingerprint=fingerprint, kind="segment",
            check_at=datetime.now(UTC),
        )
        user.db.add(job)
    job.status = "withdrawing"
    job.proof = None
    return _result(sync.dispatch(user, job))
