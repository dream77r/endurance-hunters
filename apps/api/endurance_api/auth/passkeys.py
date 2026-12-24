"""Authenticated enrollment and discoverable, user-verified WebAuthn login."""

import json
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy import text
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import (
    parse_authentication_credential_json,
    parse_client_data_json,
    parse_registration_credential_json,
)
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from endurance_api.auth.requests import consume, start_request
from endurance_api.core.db import DB
from endurance_api.core.security import AccessToken, Actor, issue_session, unauthorized

router = APIRouter(prefix="/auth/passkeys")
UV = UserVerificationRequirement.REQUIRED


class PasskeyProof(BaseModel):
    request_id: UUID
    credential: dict


@router.post("/register/start")
def register_start(actor: Actor, db: DB, request: Request):
    settings = request.app.state.settings
    request_id, challenge = start_request(db, "register", actor)
    options = generate_registration_options(
        rp_id=settings.rp_id,
        rp_name="Endurance Hunters",
        user_id=actor.bytes,
        user_name=str(actor),
        challenge=challenge,
        authenticator_selection=AuthenticatorSelectionCriteria(
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UV,
        ),
    )
    return {"request_id": request_id, "options": json.loads(options_to_json(options))}


@router.post("/register/finish", status_code=201)
def register_finish(body: PasskeyProof, actor: Actor, db: DB, request: Request):
    settings = request.app.state.settings
    challenge = consume(db, body.request_id, "register", actor)
    try:
        credential = parse_registration_credential_json(body.credential)
        if parse_client_data_json(credential.response.client_data_json).cross_origin:
            raise unauthorized()
        verified = verify_registration_response(
            credential=credential,
            expected_challenge=challenge,
            expected_origin=settings.origin,
            expected_rp_id=settings.rp_id,
            require_user_verification=True,
        )
        if verified.credential_id != credential.raw_id or len(credential.raw_id) > 1023:
            raise unauthorized()
    except (WebAuthnException, ValueError, TypeError, KeyError) as exc:
        raise unauthorized() from exc
    inserted = db.scalar(
        text("""
        INSERT INTO passkeys (credential_id, user_id, public_key, sign_count)
        VALUES (:id, :user, :key, :count) ON CONFLICT DO NOTHING RETURNING credential_id
    """),
        {
            "id": verified.credential_id,
            "user": actor,
            "key": verified.credential_public_key,
            "count": verified.sign_count,
        },
    )
    if inserted is None:
        raise HTTPException(409, "Credential already registered")
    return Response(status_code=201)


@router.post("/login/start")
def login_start(db: DB, request: Request):
    request_id, challenge = start_request(db, "login")
    options = generate_authentication_options(
        rp_id=request.app.state.settings.rp_id, challenge=challenge, user_verification=UV
    )
    return {"request_id": request_id, "options": json.loads(options_to_json(options))}


@router.post("/login/finish")
def login_finish(body: PasskeyProof, db: DB, request: Request) -> AccessToken:
    settings = request.app.state.settings
    challenge = consume(db, body.request_id, "login")
    try:
        assertion = parse_authentication_credential_json(body.credential)
        if parse_client_data_json(assertion.response.client_data_json).cross_origin:
            raise unauthorized()
        key = (
            db.execute(
                text("""
            SELECT user_id, public_key, sign_count FROM passkeys
            WHERE credential_id = :id FOR UPDATE
        """),
                {"id": assertion.raw_id},
            )
            .mappings()
            .one_or_none()
        )
        if key is None or assertion.response.user_handle != key["user_id"].bytes:
            raise unauthorized()
        verified = verify_authentication_response(
            credential=assertion,
            expected_challenge=challenge,
            expected_origin=settings.origin,
            expected_rp_id=settings.rp_id,
            credential_public_key=bytes(key["public_key"]),
            credential_current_sign_count=key["sign_count"],
            require_user_verification=True,
        )
    except (WebAuthnException, ValueError, TypeError, KeyError) as exc:
        raise unauthorized() from exc
    db.execute(
        text("UPDATE passkeys SET sign_count = :count WHERE credential_id = :id"),
        {"count": verified.new_sign_count, "id": verified.credential_id},
    )
    return issue_session(key["user_id"], request)
