"""Public Community API. Link management always requires the hub's own login."""

import hashlib
import hmac
import secrets
from datetime import datetime
from ipaddress import ip_address
from typing import Annotated
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import text
from sqlalchemy.orm import Session

from endurance_api.core.db import DB
from endurance_api.core.security import DEMO_IDS, Actor, current_user, signing_key, unauthorized
from endurance_api.services import community_hub as hub

router = APIRouter(prefix="/community-hub", tags=["community-hub"])
Bearer = Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))]
_DEVICE_PREFIX = "eh_community_"
_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
_TTL = 600


class Device(BaseModel):
    id: UUID
    label: str
    created_at: datetime


class Account(BaseModel):
    profile: hub.Profile | None
    devices: list[Device]


class DeviceIn(hub.Input):
    label: str = Field(min_length=1, max_length=64)


class DeviceGrant(BaseModel):
    user_code: str
    device_code: str
    expires_in: int


class ApproveIn(hub.Input):
    model_config = ConfigDict(str_to_upper=True)
    user_code: str = Field(min_length=10, max_length=10)


class ExchangeIn(hub.Input):
    device_code: str = Field(min_length=32, max_length=128)


class Token(BaseModel):
    access_token: str
    profile: hub.Profile


def _digest(secret: str) -> bytes:
    return hashlib.sha256(secret.encode()).digest()


def _owner_profile(db: Session, owner: UUID) -> hub.Profile:
    profile = hub.get_profile(db, owner)
    if not profile:
        raise HTTPException(403, "Create a community profile first")
    return profile


def _member(request: Request, db: DB, bearer: Bearer) -> hub.Profile:
    if bearer and bearer.credentials.startswith(_DEVICE_PREFIX):
        token = _digest(bearer.credentials)
        # The exchange response may have been lost. Only a successful first use
        # makes the grant permanent. No code or token can be reissued.
        db.execute(text("""
            UPDATE community.devices SET activate_by=NULL
            WHERE token_hash=:token AND activate_by>clock_timestamp()
        """), {"token": token})
        row = db.execute(text("""
            SELECT p.id, p.alias FROM community.devices d
            JOIN community.profiles p ON p.id = d.profile_id
            WHERE d.token_hash = :token AND d.activate_by IS NULL FOR SHARE OF d
        """), {"token": token}).mappings().first()
        if not row:
            raise unauthorized()
        return hub.Profile.model_validate(row)
    return _owner_profile(db, current_user(request, db, bearer))


Member = Annotated[hub.Profile, Depends(_member)]


@router.get("/account")
def account(db: DB, actor: Actor) -> Account:
    if actor in DEMO_IDS:
        raise unauthorized()
    profile = hub.get_profile(db, actor)
    if not profile:
        return Account(profile=None, devices=[])
    devices = db.execute(text("""
        SELECT id, label, created_at FROM community.devices WHERE profile_id = :profile
          AND (token_hash IS NOT NULL OR expires_at > now())
          AND (activate_by IS NULL OR activate_by>now()) ORDER BY created_at DESC
    """), {"profile": profile.id}).mappings()
    return Account(profile=profile, devices=[Device.model_validate(d) for d in devices])


@router.post("/profile")
def set_profile(body: hub.ProfileIn, db: DB, actor: Actor) -> dict[str, bool]:
    hub.save_profile(db, actor, body)
    return {"ok": True}


def _peer_key(request: Request) -> bytes | None:
    # Only the dedicated edge overwrites this header. Plain deployments never
    # trust a client-supplied address or arbitrary forwarding headers.
    key = signing_key(request).encode()
    edge = request.app.state.settings.community_edge
    try:
        peer = ip_address(request.client.host if request.client else "")
        if edge:
            if not peer.is_private:
                raise HTTPException(403, "Expected private proxy")
            peer = ip_address(request.headers.get("X-EH-Community-Peer", ""))
    except ValueError:
        if edge:
            raise HTTPException(403, "Expected edge address") from None
        return None
    # A proxy without a dedicated edge gets one shared budget. Never trust forwarded IPs.
    return hmac.digest(key, b"community-pairing:" + peer.packed, "sha256")


def _throttle(request: Request) -> None:
    digest = _peer_key(request)
    if digest is None:
        return
    # Exhausting issuance never blocks approval or completion of an existing link.
    action = request.url.path.rstrip("/").rsplit("/", 1)[-1]
    digest = hmac.digest(digest, action.encode(), "sha256")
    # Failed code exchanges roll their transaction back. Count them too.
    with request.app.state.engine.begin() as conn:
        count = conn.scalar(text("""
            INSERT INTO community.pairing_limits(peer,expires_at,requests)
            VALUES (:peer, now()+interval '1 minute', 1)
            ON CONFLICT (peer) DO UPDATE SET
                requests=CASE WHEN pairing_limits.expires_at<=now() THEN 1
                              ELSE pairing_limits.requests+1 END,
                expires_at=CASE WHEN pairing_limits.expires_at<=now()
                                THEN excluded.expires_at ELSE pairing_limits.expires_at END
            RETURNING requests
        """), {"peer": digest})
    if count > 60:
        raise HTTPException(429, "Pairing rate exceeded")


def _pending_limit(request: Request, db: Session) -> bytes | None:
    digest = _peer_key(request)
    if not digest:
        return None
    db.execute(text("SELECT pg_advisory_xact_lock(:key)"),
               {"key": int.from_bytes(digest[:8], signed=True)})
    pending = db.scalar(text("""
        SELECT count(*) FROM community.devices WHERE peer_hash = :peer AND expires_at > now()
    """), {"peer": digest})
    if pending and pending >= 30:
        raise HTTPException(429, "Too many pending device requests")
    return digest


@router.post("/device", dependencies=[Depends(_throttle)])
def request_device(body: DeviceIn, db: DB, request: Request) -> DeviceGrant:
    """Start a short pairing request, without sending any credentials from a diary."""
    db.execute(text("DELETE FROM community.devices WHERE expires_at <= now()"))
    peer = _pending_limit(request, db)
    user_code = "".join(secrets.choice(_ALPHABET) for _ in range(10))
    device_code = secrets.token_urlsafe(32)
    created = db.scalar(text("""
        INSERT INTO community.devices(id, label, peer_hash, user_hash, device_hash, expires_at)
        VALUES (:id, :label, :peer, :user_hash, :device_hash, now() + :ttl * interval '1 second')
        ON CONFLICT DO NOTHING RETURNING id
    """), {
        "id": uuid4(), "label": body.label, "user_hash": _digest(user_code),
        "device_hash": _digest(device_code), "ttl": _TTL, "peer": peer,
    })
    if not created:
        raise HTTPException(503, "Could not create a pairing request")
    return DeviceGrant(user_code=user_code, device_code=device_code, expires_in=_TTL)


@router.post("/approve", dependencies=[Depends(_throttle)])
def approve(body: ApproveIn, db: DB, actor: Actor) -> dict[str, bool]:
    profile = _owner_profile(db, actor)
    approved = db.scalar(text("""
        UPDATE community.devices SET profile_id = :profile, user_hash = NULL
        WHERE user_hash = :code AND expires_at > now() AND profile_id IS NULL RETURNING id
    """), {"profile": profile.id, "code": _digest(body.user_code)})
    if not approved:
        raise HTTPException(404, "Unknown or expired pairing code")
    return {"ok": True}


@router.post("/token", dependencies=[Depends(_throttle)])
def exchange(body: ExchangeIn, db: DB) -> Token:
    """Consume the private device code once. A pending request is safe to poll."""
    grant = db.execute(text("""
        SELECT id, profile_id FROM community.devices
        WHERE device_hash = :code AND expires_at > now() FOR UPDATE
    """), {"code": _digest(body.device_code)}).mappings().first()
    if not grant:
        raise HTTPException(410, "Unknown or expired device code")
    if not grant["profile_id"]:
        raise HTTPException(409, "Approval pending")
    access_token = _DEVICE_PREFIX + secrets.token_urlsafe(32)
    db.execute(text("""
        UPDATE community.devices SET token_hash = :token, device_hash = NULL,
            expires_at = NULL, peer_hash = NULL, activate_by = now() + interval '24 hours'
        WHERE id = :id
    """), {"id": grant["id"], "token": _digest(access_token)})
    profile = db.execute(text("""
        SELECT id, alias FROM community.profiles WHERE id = :id
    """), {"id": grant["profile_id"]}).mappings().one()
    return Token(access_token=access_token, profile=hub.Profile.model_validate(profile))


@router.delete("/devices/{device_id}")
def revoke(device_id: UUID, db: DB, actor: Actor) -> dict[str, bool]:
    profile = _owner_profile(db, actor)
    removed = db.scalar(text("""
        DELETE FROM community.devices WHERE id = :id AND profile_id = :profile RETURNING id
    """), {"id": device_id, "profile": profile.id})
    if not removed:
        raise HTTPException(404, "Unknown device")
    return {"ok": True}


@router.delete("/device")
def disconnect(db: DB, bearer: Bearer) -> dict[str, bool]:
    if not bearer or not bearer.credentials.startswith(_DEVICE_PREFIX):
        raise unauthorized()
    removed = db.scalar(text("""
        DELETE FROM community.devices WHERE token_hash = :token RETURNING id
    """), {"token": _digest(bearer.credentials)})
    if not removed:
        raise unauthorized()
    return {"ok": True}


@router.get("/dashboard")
def dashboard(db: DB, profile: Member) -> hub.Dashboard:
    return hub.dashboard(db, profile)


@router.post("/challenges")
def create(body: hub.ChallengeIn, db: DB, actor: Actor) -> dict[str, bool]:
    hub.create_challenge(db, _owner_profile(db, actor), body)
    return {"ok": True}


@router.post("/challenges/{challenge_id}/join")
def join(challenge_id: UUID, db: DB, profile: Member) -> dict[str, bool]:
    hub.join(db, profile, challenge_id)
    return {"ok": True}


@router.post("/challenges/{challenge_id}/contributions")
def share(
    challenge_id: UUID, body: hub.ContributionIn, db: DB, profile: Member,
) -> dict[str, bool]:
    hub.share(db, profile, challenge_id, body)
    return {"ok": True}


@router.delete("/challenges/{challenge_id}/contributions/{fingerprint}")
def withdraw(
    challenge_id: UUID, fingerprint: hub.Fingerprint, db: DB, profile: Member,
) -> dict[str, bool]:
    hub.withdraw(db, profile, challenge_id, fingerprint)
    return {"ok": True}
