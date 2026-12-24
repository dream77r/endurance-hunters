"""Opaque credentials are checked against the current row on every request."""

import hashlib
import secrets
from datetime import datetime
from typing import Annotated, Literal, get_args
from uuid import UUID

from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import func, or_, select, update
from sqlalchemy.orm import Session

from endurance_api.core.db import DB
from endurance_api.models.api_tokens import ApiToken
from endurance_api.models.coaching import CoachAthleteLink

Scope = Literal["read:activities", "read:wellness", "read:plan", "propose:plan"]
SCOPES = list(get_args(Scope))
METADATA = "/.well-known/oauth-protected-resource"


def digest(secret: str) -> bytes:
    return hashlib.sha256(secret.encode()).digest()


def issue(
    db: Session,
    owner: UUID,
    name: str,
    scopes: list[str],
    expires: datetime | None,
    subject_athlete_id: UUID | None = None,
    *,
    oauth: bool = False,
) -> tuple[ApiToken, str]:
    if subject_athlete_id == owner:
        subject_athlete_id = None
    if subject_athlete_id is not None:
        link = db.scalar(
            select(CoachAthleteLink.id)
            .where(
                CoachAthleteLink.athlete_id == subject_athlete_id,
                CoachAthleteLink.coach_id == owner,
            )
            .with_for_update(read=True)
        )
        if link is None:
            raise HTTPException(403, "Coach access required")
    prefix = ("eh_oauth_" if oauth else "eh_pat_") + secrets.token_hex(4)
    raw = prefix + "_" + secrets.token_urlsafe(32)
    row = ApiToken(
        owner_id=owner,
        subject_athlete_id=subject_athlete_id,
        name=name,
        scopes=sorted(set(scopes)),
        expires_at=expires,
        token_prefix=prefix,
        token_hash=digest(raw),
    )
    db.add(row)
    db.flush()
    return row, raw


def authenticate(db: Session, raw: str | None) -> ApiToken:
    if raw and raw.startswith(("eh_pat_", "eh_oauth_")) and len(raw) <= 128:
        row = db.scalar(
            update(ApiToken)
            .where(
                ApiToken.token_hash == digest(raw),
                ApiToken.revoked_at.is_(None),
                or_(ApiToken.expires_at.is_(None), ApiToken.expires_at > func.clock_timestamp()),
            )
            .values(last_used_at=func.clock_timestamp())
            .returning(ApiToken)
        )
        if row is not None:
            return row
    raise HTTPException(
        401,
        "Invalid or expired credentials",
        headers={"WWW-Authenticate": f'Bearer resource_metadata="{METADATA}"'},
    )


def scoped_bearer(
    db: DB,
    bearer: Annotated[HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))],
) -> ApiToken:
    return authenticate(db, bearer.credentials if bearer else None)


Scoped = Annotated[ApiToken, Depends(scoped_bearer)]


def require(token: ApiToken, scope: Scope) -> None:
    if scope not in token.scopes:
        raise HTTPException(
            403,
            "Insufficient scope",
            headers={
                "WWW-Authenticate": (
                    f'Bearer error="insufficient_scope", scope="{scope}", '
                    f'resource_metadata="{METADATA}"'
                )
            },
        )
