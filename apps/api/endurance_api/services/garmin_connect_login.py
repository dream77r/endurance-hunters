"""Garmin Connect email/password login with optional MFA for direct delivery."""

from __future__ import annotations

import secrets
import time
from typing import Any
from uuid import UUID

from fastapi import HTTPException, Request
from garminconnect import (
    Garmin,
    GarminConnectAuthenticationError,
    GarminConnectConnectionError,
    GarminConnectTooManyRequestsError,
)

from endurance_api.integrations import garmin_connect

LOGIN_TTL_SECONDS = 600.0
MAX_PENDING_LOGINS = 100


def _pending(request: Request) -> dict[str, tuple[UUID, float, Any, Any]]:
    return request.app.state.garmin_login_pending


def _lock(request: Request) -> Any:
    return request.app.state.garmin_login_lock


def _cleanup(pending: dict[str, tuple[UUID, float, Any, Any]], now: float) -> None:
    for challenge in [
        key for key, value in pending.items() if value[1] <= now
    ]:
        pending.pop(challenge, None)


def _profile(garmin: Any) -> None:
    try:
        profile = garmin.client.connectapi("/userprofile-service/socialProfile")
    except Exception:
        raise HTTPException(502, "Garmin Connect connection failed") from None
    if not isinstance(profile, dict):
        raise HTTPException(422, "Invalid Garmin credentials")


def _map_login_error(exc: Exception) -> HTTPException:
    if isinstance(exc, GarminConnectAuthenticationError):
        return HTTPException(422, "Invalid Garmin credentials")
    if isinstance(exc, GarminConnectTooManyRequestsError):
        return HTTPException(429, "Garmin Connect rate limit")
    if isinstance(exc, GarminConnectConnectionError):
        return HTTPException(502, "Garmin Connect connection failed")
    return HTTPException(502, "Garmin Connect connection failed")


def begin(
    request: Request, actor: UUID, email: str, password: str
) -> tuple[str | None, str | None]:
    """Start Garmin login; return (challenge_id, token_json)."""
    try:
        garmin = Garmin(email=email, password=password, return_on_mfa=True)
        status, state = garmin.login()
    except Exception as exc:
        raise _map_login_error(exc) from None
    if status == "needs_mfa":
        challenge = secrets.token_urlsafe(24)
        now = time.monotonic()
        pending = _pending(request)
        with _lock(request):
            _cleanup(pending, now)
            for key in [k for k, value in pending.items() if value[0] == actor]:
                pending.pop(key, None)
            if len(pending) >= MAX_PENDING_LOGINS:
                oldest = min(pending, key=lambda key: pending[key][1])
                pending.pop(oldest, None)
            pending[challenge] = (
                actor,
                now + LOGIN_TTL_SECONDS,
                garmin,
                state,
            )
        return challenge, None
    _profile(garmin)
    try:
        return None, garmin_connect.parse_token(garmin.client.dumps())
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(502, "Garmin Connect connection failed") from None


def finish(request: Request, actor: UUID, challenge_id: str, code: str) -> str:
    """Complete an MFA login started by ``begin`` and return canonical token JSON."""
    pending = _pending(request)
    now = time.monotonic()
    with _lock(request):
        _cleanup(pending, now)
        entry = pending.pop(challenge_id, None)
    if entry is None:
        raise HTTPException(422, "Garmin MFA challenge expired")
    owner, expires, garmin, state = entry
    if owner != actor or expires <= now:
        raise HTTPException(422, "Garmin MFA challenge expired")
    try:
        garmin.resume_login(state, code)
    except Exception as exc:
        raise _map_login_error(exc) from None
    _profile(garmin)
    try:
        return garmin_connect.parse_token(garmin.client.dumps())
    except (ValueError, TypeError, AttributeError):
        raise HTTPException(502, "Garmin Connect connection failed") from None
