"""Authenticated local controls for a voluntary, outbound-only community link."""
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import delete, select

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.models.activity import Activity
from endurance_api.models.community_sync import Connection, Delivery
from endurance_api.routers.community_hub import DeviceGrant, DeviceIn, Token
from endurance_api.services import community_hub as hub
from endurance_api.services import community_sync as sync
from endurance_api.services.challenges import CHALLENGE_SPORTS, lock

router = APIRouter(prefix="/community", tags=["community"])
OK = {"ok": True}


def active(request: Request, db: DB, actor: Actor) -> sync.Member:
    return sync.member(request.app, db, actor)


Member = Annotated[sync.Member, Depends(active)]


@router.get("/status")
def status(request: Request, db: DB, actor: Actor):
    settings = request.app.state.settings
    server = sync.destination(settings)
    link = None if settings.community_hub else db.get(Connection, (actor, server))
    profile = hub.get_profile(db, actor) if settings.community_hub else None
    if link and link.profile_id:
        profile = hub.Profile(id=link.profile_id, alias=link.alias or "")
    deliveries = sync.local_deliveries(db, actor, server, profile.id, link) if profile else []
    segments = []
    hidden = []
    if profile:
        jobs = select(Delivery).where(
            Delivery.owner_id == actor, Delivery.server == server,
            Delivery.profile_id == profile.id, Delivery.kind != "distance",
            Delivery.status.in_(sync.PENDING),
        )
        for job in db.scalars(jobs):
            if job.kind in sync.STATS:
                hidden.append(job.challenge_id if job.kind == "club_stats" else None)
            else:
                segments.append({
                    "segment_id": job.challenge_id, "fingerprint": job.fingerprint,
                    "name": job.segment["course"]["name"] if job.segment else None,
                    "status": job.status,
                })
    return {
        "hub": settings.community_hub,
        "server": None if settings.community_hub else server or None,
        "connected": profile is not None, "profile": profile,
        "queued": len(deliveries) + len(segments) + len(hidden), "deliveries": deliveries,
        "segment_deliveries": segments, "stats_withdrawals": hidden,
        "pending": bool(link and link.expires_at and link.expires_at > datetime.now(UTC)),
    }


@router.get("/published")
def published(user: Member):
    """Offline withdrawal needs no copy of the remote leaderboard or the GPS track."""
    if not user.link:
        return []
    entries = sync.local_deliveries(
        user.db, user.owner, user.server, user.profile.id, user.link, statuses=("sent",)
    )
    for job in user.db.scalars(user.jobs().where(
        Delivery.kind == "segment", Delivery.status == "sent",
    )):
        entries.append({
            "segment_id": job.challenge_id, "fingerprint": job.fingerprint,
            "name": job.segment["course"]["name"] if job.segment else None,
            "status": job.status,
        })
    return entries


@router.post("/connect")
def connect(body: DeviceIn, request: Request, db: DB, actor: Actor):
    config = request.app.state.settings
    lock(db, f"community:{actor}")
    link = db.get(Connection, (actor, config.community_url))
    if link and link.profile_id and link.server == config.community_url:
        raise HTTPException(409, "Already connected")
    data = sync.remote(request.app, "POST", "/device", DeviceGrant, data=body.model_dump())
    db.merge(Connection(
        owner_id=actor, server=config.community_url, profile_id=None, alias=None, rules={},
        secret=sync.seal(config, actor, data.device_code),
        expires_at=datetime.now(UTC) + timedelta(seconds=data.expires_in),
    ))
    return {"user_code": data.user_code, "expires_in": data.expires_in}


@router.post("/claim")
def claim(request: Request, db: DB, actor: Actor):
    config = request.app.state.settings
    lock(db, f"community:{actor}")
    link = db.get(Connection, (actor, config.community_url))
    if not link or not link.expires_at or link.expires_at <= datetime.now(UTC):
        raise HTTPException(410, "Pairing request expired")
    token = sync.remote(
        request.app, "POST", "/token", Token, data={"device_code": sync.unseal(config, link)}
    )
    link.secret = sync.seal(config, actor, token.access_token)
    link.expires_at = None
    link.profile_id = token.profile.id
    link.alias = token.profile.alias
    return OK


@router.delete("/connection")
def disconnect(request: Request, db: DB, actor: Actor):
    config = request.app.state.settings
    lock(db, f"community:{actor}")
    link = db.get(Connection, (actor, config.community_url))
    manual = False
    if link and not config.community_hub:
        if link.profile_id:
            user = sync.member(request.app, db, actor)
            # An offline withdrawal must reach the hub before we discard the grant.
            # A queued upload may have been accepted before a timeout. Check its
            # eligibility too, without publishing anything during disconnect.
            existing = user.jobs().where(Delivery.status.in_(sync.ACTIVE))
            for job in db.scalars(existing):
                code = sync.deliver(user, job, allow_publish=False)
                if code == 403:
                    manual = True
                elif code and code != 410:
                    raise HTTPException(code, "Could not finish withdrawals")
            try:
                sync.remote(request.app, "DELETE", "/device", sync.Ack,
                            token=sync.unseal(config, link))
            except HTTPException as exc:
                if exc.status_code != 403:
                    raise
            # Do not silently replay pending consents after a future re-link.
            db.execute(delete(Delivery).where(
                Delivery.owner_id == actor, Delivery.server == link.server,
                Delivery.profile_id == link.profile_id, Delivery.status != "withdrawing",
            ))
        db.delete(link)
    return {"ok": True, "manual_withdrawal": manual}


@router.get("/dashboard")
def dashboard(user: Member) -> hub.Dashboard:
    return user.board()


@router.post("/challenges/{challenge_id}/join")
def join(user: Member, challenge_id: UUID):
    user.join(challenge_id)
    return OK


@router.get("/challenges/{challenge_id}/candidates")
def candidates(user: Member, challenge_id: UUID):
    item = next((c for c in user.board().challenges if c.id == challenge_id and c.joined), None)
    if not item:
        raise HTTPException(403, "Join the challenge first")
    try:
        zone = ZoneInfo(item.timezone)
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise HTTPException(503, "Unsupported timezone") from exc
    query = sync.shareable(user.owner).where(
        Activity.start_at >= datetime.combine(item.starts_on, datetime.min.time(), zone),
        Activity.start_at <= datetime.now(UTC),
        Activity.sport == CHALLENGE_SPORTS[item.sport],
    ).order_by(Activity.start_at.desc())
    jobs = {
        job.fingerprint: job for job in user.db.scalars(
            user.jobs().where(Delivery.kind == "distance", Delivery.challenge_id == challenge_id)
        )
    }
    withdrawn = set(item.withdrawn_fingerprints)
    sent = {c.fingerprint: c for c in item.contributions}
    options = []
    for row in user.db.scalars(query):
        fact = sync.projection(user.profile.id, row, item.timezone)
        if not fact or not item.starts_on <= fact.day <= item.ends_on:
            continue
        job = jobs.get(fact.fingerprint)
        state = job.status if job else "available"
        if fact.fingerprint in withdrawn:
            state = "withdrawn"
        elif fact.fingerprint in sent and state != "withdrawing":
            prior = sent[fact.fingerprint]
            same = prior.day == fact.day and prior.distance_m == fact.distance_m
            state = "sent" if same else "rejected"
        if not item.accepting and state == "available":
            continue
        options.append({
            "id": row.id, "start_at": row.start_at, "status": state, **fact.model_dump(),
        })
    return {"activities": options}


class Consent(hub.Input):
    activity_id: UUID
    consent: Literal[True]
    fingerprint: hub.Fingerprint
    distance_m: hub.Metres
    day: date


def _result(code: int | None) -> JSONResponse:
    if code in (429, 503):
        return JSONResponse({"ok": True, "queued": True}, status_code=202)
    if code:
        return JSONResponse({"detail": "Community request rejected"}, status_code=code)
    return JSONResponse(OK)


@router.post("/challenges/{challenge_id}/share")
def share(user: Member, challenge_id: UUID, body: Consent):
    zone, sport = sync.challenge_zone(user, challenge_id, body.day)
    fact = sync.fact_for(user, body.activity_id, zone)
    if (not fact or sport != fact.sport or fact.day != body.day
            or fact.distance_m != body.distance_m or fact.fingerprint != body.fingerprint):
        raise HTTPException(409, "Activity no longer matches the preview")
    job = user.db.get(Delivery, user.key(challenge_id, fact.fingerprint))
    if job and job.status in ("withdrawn", "withdrawing"):
        raise HTTPException(410, "Contribution withdrawn")
    if job and job.approved_digest != sync.digest(fact):
        raise HTTPException(409, "Conflicting activity")
    if not job:
        job = Delivery(
            owner_id=user.owner, profile_id=user.profile.id, server=user.server,
            challenge_id=challenge_id, fingerprint=fact.fingerprint, activity_id=body.activity_id,
            timezone=zone, approved_digest=sync.digest(fact), status="queued",
            check_at=datetime.now(UTC),
        )
        user.db.add(job)
    if job.status == "rejected":
        raise HTTPException(409, "Contribution rejected")
    return _result(sync.dispatch(user, job))


@router.delete("/challenges/{challenge_id}/contributions/{fingerprint}")
def withdraw(user: Member, challenge_id: UUID, fingerprint: hub.Fingerprint):
    job = user.db.get(Delivery, user.key(challenge_id, fingerprint))
    if not job:
        if user.link and str(challenge_id) not in user.link.rules:
            raise HTTPException(403, "Join the challenge first")
        job = Delivery(
            owner_id=user.owner, profile_id=user.profile.id, server=user.server,
            challenge_id=challenge_id, fingerprint=fingerprint, check_at=datetime.now(UTC),
        )
        user.db.add(job)
    job.status = "withdrawing"
    return _result(sync.dispatch(user, job))


@router.post("/sync")
def retry(user: Member):
    query = user.jobs().where(Delivery.status.in_(sync.ACTIVE)).order_by(
        Delivery.status != "withdrawing", Delivery.status == "sent", Delivery.check_at
    )
    failed = None
    for job in user.db.scalars(query):
        code = sync.deliver(user, job)
        if code == 403:
            # A revoked grant affects every job. Never send another payload.
            failed = code
            break
        if code and code != 410:
            failed = failed or code
    if failed:
        return JSONResponse({"detail": "Community sync failed"}, status_code=failed)
    return OK
