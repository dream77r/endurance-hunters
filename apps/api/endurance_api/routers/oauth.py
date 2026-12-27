"""Discovery, public-client registration, interactive consent and PKCE exchange."""

import base64
import hmac
import re
import secrets
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from urllib.parse import parse_qsl, urlencode, urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, RedirectResponse
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import func, select

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.models.api_tokens import AuthorizationCode, OAuthClient
from endurance_api.services.scoped_tokens import MCP_METADATA, METADATA, SCOPES, digest, issue

router = APIRouter()
OAUTH = "/api/v1/oauth"
Uri = Annotated[str, Field(min_length=1, max_length=2048)]
# RFC 8252 §7.3 allows the listening port to change on literal HTTP loopback callbacks.
LOOPBACK_PORT = re.compile(r"^(http://(?:127\.0\.0\.1|\[::1\])):[0-9]+(?=[/?]|$)", re.I)


def issuer(request: Request) -> str:
    settings = request.app.state.settings
    return (settings.public_origin or settings.origin).rstrip("/")


@router.get(METADATA)
@router.get(MCP_METADATA)
def protected_resource(request: Request):
    base = issuer(request)
    return {
        "resource": base + "/api/mcp",
        "authorization_servers": [base],
        "scopes_supported": SCOPES,
        "bearer_methods_supported": ["header"],
    }


@router.get("/.well-known/oauth-authorization-server")
def metadata(request: Request):
    base = issuer(request)
    return {
        "issuer": base,
        "authorization_endpoint": base + OAUTH + "/authorize",
        "registration_endpoint": base + OAUTH + "/register",
        "token_endpoint": base + OAUTH + "/token",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code"],
        "token_endpoint_auth_methods_supported": ["none"],
        "code_challenge_methods_supported": ["S256"],
        "scopes_supported": SCOPES,
    }


class Registration(BaseModel):
    client_name: str = Field(default="MCP client", min_length=1, max_length=120)
    redirect_uris: list[Uri] = Field(min_length=1, max_length=10)
    token_endpoint_auth_method: Literal["none"] = "none"


def valid_redirect(uri: str) -> bool:
    if (
        not uri.isascii()
        or any(ord(c) <= 32 or ord(c) == 127 for c in uri)
        or any(c in uri for c in ("\\", "#"))
    ):
        return False
    try:
        parts = urlsplit(uri)
        _ = parts.port  # validate the numeric port
        loopback = parts.hostname in ("127.0.0.1", "::1", "localhost")
        return bool(
            parts.hostname
            and parts.username is None
            and (parts.scheme == "https" or (parts.scheme == "http" and loopback))
            and not ({"code", "state", "error"} & dict(parse_qsl(parts.query)).keys())
        )
    except ValueError:
        return False


@router.post(OAUTH + "/register", status_code=201)
def register(body: Registration, db: DB):
    if not all(valid_redirect(uri) for uri in body.redirect_uris):
        return JSONResponse({"error": "invalid_redirect_uri"}, status_code=400)
    client = OAuthClient(name=body.client_name, redirect_uris=body.redirect_uris)
    db.add(client)
    db.flush()
    return {"client_id": client.id, **body.model_dump()}


class Consent(BaseModel):
    client_id: UUID
    redirect_uri: Uri
    response_type: Literal["code"]
    code_challenge_method: Literal["S256"]
    code_challenge: str = Field(pattern=r"^[A-Za-z0-9_-]{43}$")
    scope: str = Field(default="read:wellness", max_length=128)
    state: str | None = Field(default=None, max_length=2048)
    resource: Uri | None = None


def registered_redirect(uri: str, allowed: list[str]) -> bool:
    if not valid_redirect(uri):
        return False
    # Compare the original spelling of every component except the loopback port.
    target = LOOPBACK_PORT.sub(r"\1", uri)
    return any(LOOPBACK_PORT.sub(r"\1", callback) == target for callback in allowed)


def check_consent(body: Consent, db: DB, request: Request):
    client = db.get(OAuthClient, body.client_id)
    scopes = body.scope.split()
    if (
        client is None
        or not registered_redirect(body.redirect_uri, client.redirect_uris)
        or not scopes
        or not set(scopes) <= set(SCOPES)
        or body.resource not in (None, issuer(request) + "/api/mcp")
    ):
        raise HTTPException(400, "Invalid authorization request")
    return client, sorted(set(scopes))


@router.get(OAUTH + "/authorize")
def consent_page(request: Request, db: DB):
    try:
        body = Consent.model_validate(dict(request.query_params))
    except ValidationError:
        raise HTTPException(422, "Invalid authorization input") from None
    client, scopes = check_consent(body, db, request)
    parameters = body.model_dump(mode="json", exclude_none=True)
    if request.headers.get("accept") == "application/json":
        return {"client_name": client.name, "scopes": scopes, "parameters": parameters}
    query = urlencode(parameters)
    return RedirectResponse("/oauth/consent?" + query, status_code=303)


@router.post(OAUTH + "/authorize")
def authorize(body: Consent, actor: Actor, db: DB, request: Request):
    client, scopes = check_consent(body, db, request)
    raw = secrets.token_urlsafe(32)
    db.add(
        AuthorizationCode(
            owner_id=actor,
            client_id=client.id,
            code_hash=digest(raw),
            code_challenge=body.code_challenge,
            code_challenge_method="S256",
            scopes=scopes,
            redirect_uri=body.redirect_uri,
            expires_at=datetime.now(UTC) + timedelta(minutes=5),
        )
    )
    return {"code": raw, "state": body.state}


class Exchange(BaseModel):
    grant_type: Literal["authorization_code"]
    client_id: UUID
    redirect_uri: Uri
    code: str = Field(min_length=1, max_length=128)
    code_verifier: str = Field(pattern=r"^[A-Za-z0-9._~-]{43,128}$")
    resource: Uri | None = None


async def exchange_input(request: Request) -> Exchange:
    try:
        if (
            request.headers.get("content-type", "").split(";")[0]
            == "application/x-www-form-urlencoded"
        ):
            return Exchange.model_validate(dict(await request.form()))
        return Exchange.model_validate(await request.json())
    except ValueError:
        raise HTTPException(422, "Invalid exchange input") from None


@router.post(OAUTH + "/token")
def exchange(request: Request, db: DB, body: Annotated[Exchange, Depends(exchange_input)]):
    row = db.scalar(
        select(AuthorizationCode)
        .where(
            AuthorizationCode.code_hash == digest(body.code),
            AuthorizationCode.client_id == body.client_id,
            AuthorizationCode.redirect_uri == body.redirect_uri,
            AuthorizationCode.used_at.is_(None),
            AuthorizationCode.expires_at > func.clock_timestamp(),
        )
        .with_for_update()
    )
    challenge = base64.urlsafe_b64encode(digest(body.code_verifier)).rstrip(b"=").decode()
    if (
        row is None
        or not hmac.compare_digest(challenge, row.code_challenge)
        or body.resource not in (None, issuer(request) + "/api/mcp")
    ):
        return JSONResponse({"error": "invalid_grant"}, status_code=400)
    now = datetime.now(UTC)
    row.used_at = now
    client = db.get_one(OAuthClient, row.client_id)
    _, raw = issue(
        db, row.owner_id, client.name, row.scopes, now + timedelta(hours=1), oauth=True
    )
    return {
        "access_token": raw,
        "token_type": "Bearer",
        "expires_in": 3600,
        "scope": " ".join(row.scopes),
    }
