"""Saved Intervals.icu connections: OAuth bearer token or personal API key."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlencode
from uuid import UUID

import httpx
import jwt
from fastapi import HTTPException
from sqlalchemy.orm import Session

from endurance_api.core.config import Settings
from endurance_api.core.security import AUDIENCE, ISSUER
from endurance_api.models.intervals import IntervalsConfig
from endurance_api.services import ai_coach_llm

API_KEY_USER = "API_KEY"

INTERVALS_BASE = "https://intervals.icu"
AUTHORIZE_URL = INTERVALS_BASE + "/oauth/authorize"
TOKEN_URL = INTERVALS_BASE + "/api/oauth/token"
DISCONNECT_URL = INTERVALS_BASE + "/api/v1/disconnect-app"
SCOPES = "ACTIVITY:WRITE,WELLNESS:READ,CALENDAR:WRITE,SETTINGS:READ"
STATE_PURPOSE = "intervals_oauth"


@dataclass(frozen=True)
class Credential:
    api_key: str | None = None
    access_token: str | None = None
    athlete_id: str | None = None

    def request_kwargs(self) -> dict[str, Any]:
        if self.access_token:
            return {"headers": {"Authorization": f"Bearer {self.access_token}"}}
        return {"auth": httpx.BasicAuth(API_KEY_USER, self.api_key or "")}


def oauth_available(settings: Settings) -> bool:
    return bool(settings.intervals_client_id and settings.intervals_client_secret)


def redirect_uri(settings: Settings) -> str:
    if settings.intervals_redirect_uri:
        return settings.intervals_redirect_uri
    base = (settings.public_origin or settings.origin).rstrip("/")
    return base + "/api/v1/integrations/intervals/oauth/callback"


def issue_state(settings: Settings, actor: UUID) -> str:
    now = datetime.now(UTC)
    return jwt.encode(
        {
            "sub": str(actor),
            "iss": ISSUER,
            "aud": AUDIENCE,
            "purpose": STATE_PURPOSE,
            "iat": now,
            "exp": now + timedelta(minutes=15),
        },
        settings.secret_key,
        algorithm="HS256",
    )


def decode_state(settings: Settings, state: str) -> UUID | None:
    try:
        claims = jwt.decode(
            state,
            settings.secret_key,
            algorithms=["HS256"],
            issuer=ISSUER,
            audience=AUDIENCE,
            options={"require": ["sub", "iss", "aud", "purpose", "iat", "exp"]},
        )
        if claims.get("purpose") != STATE_PURPOSE:
            return None
        return UUID(claims["sub"])
    except (jwt.InvalidTokenError, ValueError, TypeError, OverflowError):
        return None


def authorize_url(settings: Settings, state: str) -> str:
    query = urlencode(
        {
            "client_id": settings.intervals_client_id,
            "redirect_uri": redirect_uri(settings),
            "response_type": "code",
            "scope": SCOPES,
            "state": state,
        }
    )
    return AUTHORIZE_URL + "?" + query


def connection_response(row: IntervalsConfig | None, settings: Settings) -> dict[str, object]:
    return {
        "configured": row is not None,
        "key_hint": row.key_hint if row is not None else None,
        "athlete_id": row.athlete_id if row is not None else None,
        "auth_mode": row.auth_mode if row is not None else None,
        "oauth_available": oauth_available(settings),
        "updated_at": row.updated_at.isoformat() if row is not None else None,
    }


def resolve(
    db: Session,
    settings: Settings,
    owner: UUID,
    supplied_key: str | None = None,
) -> Credential:
    row = db.get(IntervalsConfig, owner)
    if supplied_key and supplied_key.strip():
        return Credential(
            api_key=supplied_key.strip(),
            athlete_id=row.athlete_id if row is not None else None,
        )
    if row is None:
        raise HTTPException(422, "Intervals.icu API key is not configured")
    if row.encrypted_oauth_token:
        token = ai_coach_llm.decrypt_api_key(settings, row.encrypted_oauth_token)
        return Credential(access_token=token, athlete_id=row.athlete_id)
    if row.encrypted_api_key:
        api_key = ai_coach_llm.decrypt_api_key(settings, row.encrypted_api_key)
        return Credential(api_key=api_key, athlete_id=row.athlete_id)
    raise HTTPException(422, "Intervals.icu API key is not configured")


def encrypt_token(settings: Settings, token: str) -> bytes:
    encrypted, _ = ai_coach_llm.encrypt_api_key(settings, token)
    return encrypted


def revoke_oauth(
    settings: Settings, row: IntervalsConfig | None, transport: httpx.BaseTransport | None
) -> None:
    if row is None or not row.encrypted_oauth_token:
        return
    try:
        token = ai_coach_llm.decrypt_api_key(settings, row.encrypted_oauth_token)
        with httpx.Client(transport=transport, timeout=10.0, follow_redirects=False) as client:
            client.delete(
                DISCONNECT_URL,
                headers={"Authorization": f"Bearer {token}"},
            )
    except (httpx.HTTPError, HTTPException):
        # The local connection is still removed when the provider is unreachable.
        pass
