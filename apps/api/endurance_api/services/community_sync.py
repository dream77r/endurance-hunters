"""An installation never receives inbound calls or exports the training diary.

The hub and the HTTPS client use the same public payload. Consent is bound to
one destination, profile, challenge and exact projection of one activity.
"""
from __future__ import annotations

import hashlib
import hmac
import logging
import math
import secrets
import threading
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session, load_only

from endurance_api.core.config import Settings
from endurance_api.models.activity import Activity
from endurance_api.models.community_sync import Connection, Delivery
from endurance_api.services import community_hub as hub
from endurance_api.services import community_records as records
from endurance_api.services import segment_preview
from endurance_api.services.challenges import SPORTS, lock
from endurance_api.services.ingestion import shareable as shareable

LOCAL = "local"
PENDING = ("queued", "withdrawing")
ACTIVE = (*PENDING, "sent")
STATS = ("club_stats", "global_stats")


def destination(config: Settings) -> str:
    return LOCAL if config.community_hub else config.community_url


def seal(config: Settings, owner: UUID, value: str) -> bytes:
    nonce = secrets.token_bytes(12)
    return nonce + _cipher(config).encrypt(nonce, value.encode(), _aad(owner, config))


def unseal(config: Settings, link: Connection) -> str:
    if not link.secret or config.community_url != link.server:
        raise HTTPException(403, "Reconnect this installation")
    try:
        return _cipher(config).decrypt(
            link.secret[:12], link.secret[12:], _aad(link.owner_id, config)
        ).decode()
    except (InvalidTag, ValueError) as exc:
        raise HTTPException(403, "Reconnect this installation") from exc


def _cipher(config: Settings) -> AESGCM:
    key = hmac.digest(config.secret_key.encode(), b"community-link-v1", "sha256")
    return AESGCM(key)


def _aad(owner: UUID, config: Settings) -> bytes:
    return owner.bytes + config.community_url.encode()


class Ack(BaseModel):
    ok: bool


def remote[T: BaseModel](
    app: FastAPI, method: str, path: str, schema: type[T], *,
    token: str | None = None, data: dict | None = None,
) -> T:
    server = app.state.settings.community_url
    if not server or app.state.settings.community_hub:
        raise HTTPException(409, "No external community configured")
    headers = {"Authorization": "Bearer " + token} if token else {}
    try:
        with httpx.Client(
            transport=app.state.community_transport, follow_redirects=False, timeout=5,
            trust_env=False,
        ) as client:
            response = client.request(
                method, server + "/api/v1/community-hub" + path, headers=headers, json=data
            )
        if response.status_code == 401:
            if path == "/token":
                raise HTTPException(410, "Pairing request expired")
            raise HTTPException(403, "Connection revoked")
        if response.status_code in (403, 404, 409, 410, 422, 429):
            raise HTTPException(response.status_code, "Community request rejected")
        response.raise_for_status()
        result = schema.model_validate_json(response.content)
        if isinstance(result, Ack) and not result.ok:
            raise HTTPException(503, "Community did not confirm delivery")
        return result
    except (httpx.HTTPError, ValidationError, ValueError) as exc:
        raise HTTPException(503, "Community temporarily unavailable") from exc


@dataclass
class Member:
    app: FastAPI
    db: Session
    owner: UUID
    profile: hub.Profile
    link: Connection | None

    @property
    def server(self) -> str:
        return self.link.server if self.link else LOCAL

    @property
    def token(self) -> str:
        assert self.link
        return unseal(self.app.state.settings, self.link)

    def jobs(self):
        return select(Delivery).where(
            Delivery.owner_id == self.owner, Delivery.server == self.server,
            Delivery.profile_id == self.profile.id,
        )

    def key(self, challenge: UUID, fingerprint: str, kind: str = "distance"):
        return (self.owner, self.server, self.profile.id, challenge, fingerprint, kind)

    def board(self) -> hub.Dashboard:
        if not self.link:
            return hub.dashboard(self.db, self.profile)
        data = remote(self.app, "GET", "/dashboard", hub.Dashboard, token=self.token)
        if data.profile.id != self.profile.id:
            raise HTTPException(403, "Community identity changed")
        self.link.alias = data.profile.alias
        # Cache only challenge metadata. Never cache standings or other athletes.
        self.link.rules = {
            str(c.id): c.model_dump(
                mode="json", include={"sport", "timezone", "starts_on", "ends_on", "club", "name"}
            )
            for c in data.challenges if c.joined
        }
        return data

    def join(self, challenge: UUID) -> None:
        if self.link:
            remote(self.app, "POST", f"/challenges/{challenge}/join", Ack, token=self.token)
        else:
            hub.join(self.db, self.profile, challenge)

    def publish(self, challenge: UUID, payload: hub.ContributionIn) -> None:
        if self.link:
            remote(self.app, "POST", f"/challenges/{challenge}/contributions", Ack,
                   token=self.token, data=payload.model_dump(mode="json"))
        else:
            hub.share(self.db, self.profile, challenge, payload)

    def withdraw(self, job: Delivery) -> None:
        if job.kind in STATS:
            club = job.challenge_id if job.kind == "club_stats" else None
            path = f"/groups/{club}/stats" if club else "/groups/global"
            remote(self.app, "POST", path, Ack, token=self.token, data={"enabled": False})
        elif job.kind == "segment":
            if self.link:
                path = f"/segments/{job.challenge_id}/attempts/{job.fingerprint}"
                remote(self.app, "DELETE", path, Ack, token=self.token)
            else:
                records.withdraw(self.db, self.profile, job.challenge_id, job.fingerprint)
        elif self.link:
            path = f"/challenges/{job.challenge_id}/contributions/{job.fingerprint}"
            remote(self.app, "DELETE", path, Ack, token=self.token)
        else:
            hub.withdraw(self.db, self.profile, job.challenge_id, job.fingerprint)


def member(app: FastAPI, db: Session, owner: UUID) -> Member:
    lock(db, f"community:{owner}")
    if app.state.settings.community_hub:
        profile = hub.get_profile(db, owner)
        if profile:
            return Member(app, db, owner, profile, None)
    else:
        link = db.get(Connection, (owner, app.state.settings.community_url))
        if link and link.profile_id and link.server == app.state.settings.community_url:
            profile = hub.Profile(id=link.profile_id, alias=link.alias or "")
            return Member(app, db, owner, profile, link)
    raise HTTPException(403, "Connect your community profile")


def projection(
    profile: UUID, activity: Activity, timezone: str,
) -> hub.ContributionIn | None:
    if not activity.start_at or activity.sport not in SPORTS:
        return None
    metres = activity.distance_m
    if metres is None or not math.isfinite(metres) or not 0 < round(metres) <= 100_000_000:
        return None
    try:
        zone = ZoneInfo(timezone)
    except (ValueError, ZoneInfoNotFoundError) as exc:
        raise HTTPException(503, "Unsupported challenge timezone") from exc
    # Installation-specific UUIDs and raw file hashes never go on the wire.
    # One start per sport and athlete; conflicting distances require review.
    moment = activity.start_at.astimezone(UTC).isoformat()
    sport = SPORTS[activity.sport]
    key = f"eh-v1/{profile}/{sport}/{moment}".encode()
    return hub.ContributionIn.model_validate({
        "fingerprint": hashlib.sha256(key).hexdigest(),
        "day": activity.start_at.astimezone(zone).date(),
        "sport": sport, "distance_m": round(metres),
    })


def digest(fact: hub.ContributionIn) -> str:
    return hashlib.sha256(fact.model_dump_json().encode()).hexdigest()


def fact_for(user: Member, activity: UUID, timezone: str):
    row = user.db.scalar(
        shareable(user.owner).where(Activity.id == activity).with_for_update()
        .execution_options(populate_existing=True)
    )
    return projection(user.profile.id, row, timezone) if row else None


def challenge_zone(user: Member, challenge: UUID, day: date) -> tuple[str, str]:
    if user.link:
        rule = user.link.rules.get(str(challenge))
        if rule and date.fromisoformat(rule["starts_on"]) <= day <= date.fromisoformat(
            rule["ends_on"]
        ):
            return rule["timezone"], rule["sport"]
    else:
        for item in user.board().challenges:
            if item.id == challenge and item.joined and item.starts_on <= day <= item.ends_on:
                return item.timezone, item.sport
    raise HTTPException(409, "Reload the challenge before sharing")


def mark_withdrawn(job: Delivery) -> None:
    job.status = "withdrawn"
    job.activity_id = job.approved_digest = job.timezone = None
    job.segment = job.proof = None


def _proof_context(job: Delivery) -> bytes:
    return "/".join(("effort", str(job.owner_id), job.server, str(job.profile_id),
                     str(job.challenge_id), job.fingerprint)).encode()


def seal_proof(user: Member, job: Delivery, value: str) -> bytes:
    nonce = secrets.token_bytes(12)
    return nonce + _cipher(user.app.state.settings).encrypt(
        nonce, value.encode(), _proof_context(job)
    )


def segment_fact(user: Member, job: Delivery) -> segment_preview.Preview | None:
    assert job.segment and job.activity_id
    row = user.db.scalar(
        shareable(user.owner).where(Activity.id == job.activity_id).with_for_update()
        .execution_options(populate_existing=True)
    )
    if not row:
        return None
    course = records.Course.model_validate(job.segment["course"])
    return segment_preview.preview(
        user.db, user.profile.id, row, course,
        (datetime.fromisoformat(job.segment["start"]), datetime.fromisoformat(job.segment["end"])),
    )


def publish_segment(user: Member, job: Delivery, preview: segment_preview.Preview) -> None:
    assert job.proof and job.segment
    try:
        evidence = _cipher(user.app.state.settings).decrypt(
            job.proof[:12], job.proof[12:], _proof_context(job)
        ).decode()
    except (InvalidTag, ValueError) as exc:
        raise HTTPException(403, "Cannot read approved proof") from exc
    claim = records.Claim(
        fingerprint=job.fingerprint, day=preview.day, track=preview.track, consent=True,
        evidence=evidence, category=job.segment["category"],
    )
    if user.link:
        remote(user.app, "POST", f"/segments/{job.challenge_id}/attempts", Ack,
               token=user.token, data=claim.model_dump(mode="json"))
    else:
        records.submit(user.db, user.profile, job.challenge_id, claim)
    job.proof = None


def deliver(user: Member, job: Delivery, *, allow_publish: bool = True) -> int | None:
    """Retry only the approved projection. Any later loss of eligibility revokes it."""
    if job.status not in ACTIVE:
        return None
    now = datetime.now(UTC)
    job.check_at = now + timedelta(minutes=5)
    fact = None
    if job.status != "withdrawing":
        assert job.activity_id
        if job.kind == "segment":
            fact = segment_fact(user, job)
            current = fact.digest if fact else None
        else:
            assert job.timezone
            fact = fact_for(user, job.activity_id, job.timezone)
            current = digest(fact) if fact else None
        if not fact or current != job.approved_digest:
            job.status = "withdrawing"
            job.proof = None
        elif job.status == "sent" or not allow_publish:
            return None
    try:
        if job.status == "withdrawing":
            user.withdraw(job)
            mark_withdrawn(job)
        elif isinstance(fact, segment_preview.Preview):
            publish_segment(user, job, fact)
            job.status = "sent"
        else:
            assert fact is not None
            user.publish(job.challenge_id, fact)
            job.status = "sent"
    except HTTPException as exc:
        if user.link and exc.status_code == 403:
            # An access denial stops the entire grant, across worker ticks and
            # restarts. Retain tombstone requests for a later re-link.
            user.link.secret = b""
            for pending in user.db.scalars(user.jobs().where(Delivery.status == "queued")):
                pending.status = "withdrawing"
                pending.proof = None
                pending.check_at = now + timedelta(hours=1)
        if job.status == "queued" and exc.status_code in (403, 404):
            # A revoked grant must not transmit another proof. The first POST
            # might have reached the hub, so keep only the intent to withdraw.
            job.status = "withdrawing"
            job.proof = None
            job.check_at = now + timedelta(hours=1)
        elif job.status == "queued" and exc.status_code == 410:
            mark_withdrawn(job)
        elif job.status == "queued" and exc.status_code in (409, 422):
            job.status = "rejected"
            job.proof = None
        else:
            job.check_at = now + timedelta(minutes=1)
        if job.status == "withdrawing" and exc.status_code != 403:
            # Only POST uses 410 for tombstones. DELETE requires a positive receipt.
            return 503
        return exc.status_code
    return None


def dispatch(user: Member, job: Delivery) -> int | None:
    """Commit before HTTPS. A killed worker can safely replay the same key.

    A co-located contribution and its consent belong to one atomic transaction.
    For a remote destination, reacquire the owner lock and reread the latest
    intent after the commit, in case a withdrawal or unlink won the race.
    """
    if not user.link:
        return deliver(user, job)
    key = user.key(job.challenge_id, job.fingerprint, job.kind or "distance")
    user.db.commit()
    with Session(user.app.state.engine) as db, db.begin():
        current = member(user.app, db, user.owner)
        if current.profile.id != user.profile.id:
            return 403
        pending = db.get(Delivery, key)
        if not pending or pending.status == "withdrawn":
            return 410
        return deliver(current, pending)


def local_deliveries(db: Session, owner: UUID, server: str, profile: UUID,
                     link: Connection | None, *, statuses: tuple[str, ...] = PENDING) -> list[dict]:
    """Local, owner-only cancellation list usable without contacting the hub."""
    result = []
    jobs = db.execute(
        select(Delivery, Activity)
        .outerjoin(Activity, (Activity.id == Delivery.activity_id) & (Activity.owner_id == owner))
        .options(load_only(Activity.id, Activity.sport, Activity.start_at, Activity.distance_m))
        .where(Delivery.owner_id == owner, Delivery.server == server,
               Delivery.profile_id == profile, Delivery.kind == "distance",
               Delivery.status.in_(statuses))
        .order_by(Delivery.check_at)
    )
    for job, record in jobs:
        rule = link.rules.get(str(job.challenge_id), {}) if link else {}
        fact = projection(profile, record, job.timezone) if record and job.timezone else None
        if fact and digest(fact) != job.approved_digest:
            fact = None
        result.append({
            "challenge_id": job.challenge_id, "fingerprint": job.fingerprint,
            "club": rule.get("club"), "name": rule.get("name"), "status": job.status,
            "start_at": record.start_at if record and fact else None,
            "sport": fact.sport if fact else None, "day": fact.day if fact else None,
            "distance_m": fact.distance_m if fact else None,
        })
    return result


def run_due(app: FastAPI, stop: threading.Event) -> None:
    """Audit sent entries locally. Only unsent facts and withdrawals need HTTP."""
    server = destination(app.state.settings)
    if app.state.settings.community_hub:
        with Session(app.state.engine) as db, db.begin():
            records.expire(db)
    for _ in range(40):
        if stop.is_set():
            break
        with Session(app.state.engine) as db, db.begin():
            item = db.execute(
                select(Delivery.owner_id, Delivery.profile_id, Delivery.challenge_id,
                       Delivery.fingerprint, Delivery.kind)
                .where(Delivery.server == server, Delivery.status.in_(ACTIVE),
                       Delivery.check_at <= func.now())
                .order_by(Delivery.check_at).limit(1)
            ).first()
            if not item:
                break
            owner, profile_id, challenge, key, kind = item
            lock(db, f"community:{owner}")
            job = db.get(Delivery, (owner, server, profile_id, challenge, key, kind))
            if not job or job.check_at > datetime.now(UTC):
                continue
            try:
                active = member(app, db, owner)
                if active.profile.id == profile_id:
                    deliver(active, job)
                else:
                    job.check_at = datetime.now(UTC) + timedelta(hours=1)
            except HTTPException:
                job.check_at = datetime.now(UTC) + timedelta(hours=1)


def worker(app: FastAPI, stop: threading.Event) -> None:
    while not stop.wait(30):
        try:
            run_due(app, stop)
        except Exception:
            logging.getLogger(__name__).error("Community delivery check failed")
