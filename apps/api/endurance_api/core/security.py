"""Local bearer sessions contain identity only. Grants stay in PostgreSQL."""

from datetime import UTC, datetime, timedelta
from typing import Annotated
from uuid import NAMESPACE_URL, UUID, uuid5

import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel

from endurance_api.core.db import DB
from endurance_api.models.user import User

ISSUER = "endurance-hunters"
AUDIENCE = "endurance-api"

# Reserved seed identities, independent of mailbox ownership and login method.
DEMO_OWNER = uuid5(NAMESPACE_URL, "urn:endurance-hunters:demo:alex")
DEMO_PARTNER = uuid5(NAMESPACE_URL, "urn:endurance-hunters:demo:maya")
DEMO_IDS = frozenset({DEMO_OWNER, DEMO_PARTNER})


def unauthorized() -> HTTPException:
    return HTTPException(
        401, "Invalid or expired credentials", headers={"WWW-Authenticate": "Bearer"}
    )


def signing_key(request: Request) -> str:
    key: str = request.app.state.settings.secret_key
    if len(key.encode()) < 32:
        raise HTTPException(503, "Configure SECRET_KEY")
    return key


class AccessToken(BaseModel):
    user_id: UUID
    access_token: str
    token_type: str = "bearer"


def issue_session(user_id: UUID, request: Request) -> AccessToken:
    now = datetime.now(UTC)
    ttl_days = getattr(request.app.state.settings, "session_ttl_days", 30)
    token = jwt.encode(
        {
            "sub": str(user_id),
            "iss": ISSUER,
            "aud": AUDIENCE,
            "iat": now,
            "exp": now + timedelta(days=ttl_days),
        },
        signing_key(request),
        algorithm="HS256",
    )
    return AccessToken(user_id=user_id, access_token=token)


def decode_bearer_token(token: str, secret_key: str) -> UUID:
    """Decode and validate a local session JWT without leaking token details."""
    if len(secret_key.encode()) < 32:
        raise HTTPException(503, "Configure SECRET_KEY")
    try:
        claims = jwt.decode(
            token,
            secret_key,
            algorithms=["HS256"],
            issuer=ISSUER,
            audience=AUDIENCE,
            options={"require": ["sub", "iss", "aud", "iat", "exp"]},
        )
        return UUID(claims["sub"])
    except (jwt.InvalidTokenError, ValueError, TypeError, OverflowError) as exc:
        raise unauthorized() from exc


def current_user(
    request: Request,
    db: DB,
    bearer: Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))],
) -> UUID:
    if bearer is None:
        raise unauthorized()
    user_id = decode_bearer_token(bearer.credentials, signing_key(request))
    if user_id in DEMO_IDS:
        if not request.app.state.settings.demo_mode or user_id != DEMO_OWNER:
            raise unauthorized()
        if request.method not in {"GET", "HEAD"}:
            raise HTTPException(403, "Demo is read-only")
    if db.get(User, user_id) is None:
        raise unauthorized()
    return user_id


Actor = Annotated[UUID, Depends(current_user)]
