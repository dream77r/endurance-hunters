"""Private athlete profile endpoints (identity + optional display name)."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.models.user import User

router = APIRouter(prefix="/profile")


class ProfileOut(BaseModel):
    id: UUID
    auth_method: Literal["email", "telegram"]
    email: str | None = None
    telegram_subject: str | None = None
    telegram_username: str | None = None
    display_name: str | None = None


class ProfilePatchIn(BaseModel):
    display_name: str | None = Field(default=None, max_length=80)


def _profile_out(user: User) -> ProfileOut:
    auth_method: Literal["email", "telegram"] = "telegram" if user.telegram_subject else "email"
    return ProfileOut(
        id=user.id,
        auth_method=auth_method,
        email=user.email,
        telegram_subject=user.telegram_subject,
        telegram_username=user.telegram_username,
        display_name=user.display_name,
    )


@router.get("", response_model=ProfileOut)
def get_profile(actor: Actor, db: DB) -> ProfileOut:
    user = db.get(User, actor)
    if user is None:
        raise HTTPException(404, "User not found")
    return _profile_out(user)


@router.patch("", response_model=ProfileOut)
def update_profile(body: ProfilePatchIn, actor: Actor, db: DB) -> ProfileOut:
    user = db.get(User, actor)
    if user is None:
        raise HTTPException(404, "User not found")
    if "display_name" in body.model_fields_set:
        raw = body.display_name
        cleaned = raw.strip() if isinstance(raw, str) else None
        user.display_name = cleaned or None
        db.flush()
    return _profile_out(user)
