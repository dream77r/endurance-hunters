"""Public beta entrypoints: opt-in 1-click Demo sign-in and Cloud v0.2 waitlist."""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy import text

from endurance_api.auth.email import email_configured
from endurance_api.core.db import DB
from endurance_api.core.security import AccessToken, issue_session, signing_key
from endurance_api.seed_demo import seed_session

router = APIRouter()


class WaitlistIn(BaseModel):
    email: EmailStr
    role: Literal["athlete", "coach"] = "athlete"
    locale: Literal["ru", "en"] = "ru"
    note: str | None = Field(default=None, max_length=280)


class WaitlistOut(BaseModel):
    joined: bool
    role: Literal["athlete", "coach"]


@router.get("/public/status")
def public_status(request: Request) -> dict[str, bool]:
    settings = request.app.state.settings
    return {
        "demo_enabled": bool(settings.demo_mode),
        "email_registration_enabled": email_configured(settings),
        "telegram_enabled": bool(settings.telegram_client_id),
        "passkey_enabled": bool(settings.rp_id and settings.origin),
    }


@router.post("/auth/demo", dependencies=[Depends(signing_key)])
def demo_login(request: Request, db: DB) -> AccessToken:
    if not request.app.state.settings.demo_mode:
        raise HTTPException(status_code=404, detail="Demo mode is disabled")
    user = seed_session(db)
    return issue_session(user.id, request)


@router.post("/waitlist", status_code=201)
def join_waitlist(body: WaitlistIn, db: DB) -> WaitlistOut:
    normalized_email = str(body.email).strip().lower()
    note = body.note.strip() if body.note and body.note.strip() else None
    db.execute(
        text("""
            INSERT INTO cloud_waitlist (email, role, locale, note)
            VALUES (:email, :role, :locale, :note)
            ON CONFLICT (email) DO UPDATE
            SET role = EXCLUDED.role,
                locale = EXCLUDED.locale,
                note = COALESCE(EXCLUDED.note, cloud_waitlist.note),
                updated_at = now()
        """),
        {
            "email": normalized_email,
            "role": body.role,
            "locale": body.locale,
            "note": note,
        },
    )
    return WaitlistOut(joined=True, role=body.role)
