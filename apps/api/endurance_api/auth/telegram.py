"""Telegram Login JS OIDC adapter (BotFather's default RS256)."""

import secrets
from typing import Annotated, Any
from uuid import UUID

import httpx
import jwt
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert

from endurance_api.auth.requests import consume, start_request
from endurance_api.core.db import DB
from endurance_api.core.security import AccessToken, issue_session, unauthorized
from endurance_api.models.user import User

ISSUER = "https://oauth.telegram.org"
JWKS_URI = ISSUER + "/.well-known/jwks.json"
router = APIRouter(prefix="/auth/telegram")


class TelegramJWKClient(jwt.PyJWKClient):
    """PyJWKClient backed by httpx so gzip-compressed JWKS responses decode cleanly."""

    def fetch_data(self) -> Any:
        try:
            with httpx.Client(timeout=self.timeout, follow_redirects=False) as client:
                response = client.get(self.uri, headers=self.headers)
                response.raise_for_status()
                return response.json()
        except httpx.HTTPError as exc:
            raise jwt.PyJWKClientConnectionError(
                f'Fail to fetch data from the url, err: "{exc}"'
            ) from exc
        except ValueError as exc:
            raise jwt.PyJWKClientError(
                f'Fail to decode JSON from the url, err: "{exc}"'
            ) from exc


class TelegramProof(BaseModel):
    request_id: UUID
    id_token: Annotated[str, Field(max_length=16384)]


def audience(request: Request) -> str:
    client_id: str = request.app.state.settings.telegram_client_id
    if not client_id:
        raise HTTPException(503, "Telegram Login is disabled")
    return client_id


@router.post("/start")
def start(db: DB, request: Request):
    client_id = audience(request)
    request_id, challenge = start_request(db, "telegram")
    return {"request_id": request_id, "nonce": challenge.hex(), "client_id": client_id}


@router.post("/finish")
def finish(body: TelegramProof, db: DB, request: Request) -> AccessToken:
    client_id = audience(request)
    nonce = consume(db, body.request_id, "telegram").hex()
    keys: jwt.PyJWKClient = request.app.state.telegram_keys
    try:
        key = keys.get_signing_key_from_jwt(body.id_token)
        claims = jwt.decode(
            body.id_token,
            key,
            algorithms=["RS256"],
            issuer=ISSUER,
            audience=client_id,
            options={"strict_aud": True, "require": ["sub", "iat", "exp", "aud", "iss", "nonce"]},
        )
        if not secrets.compare_digest(claims["nonce"], nonce) or not claims["sub"]:
            raise unauthorized()
    except jwt.PyJWKClientConnectionError as exc:
        raise HTTPException(503, "Telegram signing keys unavailable") from exc
    except (jwt.PyJWTError, ValueError, TypeError, OverflowError) as exc:
        raise unauthorized() from exc
    # Only the verified subject identifies a Telegram user. Other claims cannot link accounts.
    subject = claims["sub"]
    db.execute(
        insert(User)
        .values(telegram_subject=subject)
        .on_conflict_do_nothing(index_elements=[User.telegram_subject])
    )
    user_id = db.execute(select(User.id).where(User.telegram_subject == subject)).scalar_one()
    raw_username = claims.get("preferred_username")
    if isinstance(raw_username, str):
        cleaned = raw_username.strip().lstrip("@")[:64]
        if cleaned:
            db.execute(update(User).where(User.id == user_id).values(telegram_username=cleaned))
    raw_name = claims.get("name") or claims.get("given_name")
    if isinstance(raw_name, str):
        cleaned_name = raw_name.strip()[:80]
        if cleaned_name:
            db.execute(
                update(User)
                .where(User.id == user_id, User.display_name.is_(None))
                .values(display_name=cleaned_name)
            )
    return issue_session(user_id, request)
