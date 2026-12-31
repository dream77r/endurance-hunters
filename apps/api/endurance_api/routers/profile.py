"""Private athlete profile endpoints (identity, display name, target preferences)."""

from __future__ import annotations

from typing import Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.models.user import User
from endurance_api.services import garmin_delivery, planning, workout_dsl

router = APIRouter(prefix="/profile")


class TargetPreferencesOut(BaseModel):
    running: workout_dsl.RunningTargetPref = "auto"
    cycling: workout_dsl.CyclingTargetPref = "auto"
    swimming: workout_dsl.SwimmingTargetPref = "auto"


class TargetPreferencesPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    running: workout_dsl.RunningTargetPref | None = None
    cycling: workout_dsl.CyclingTargetPref | None = None
    swimming: workout_dsl.SwimmingTargetPref | None = None


class ProfileOut(BaseModel):
    id: UUID
    auth_method: Literal["email", "telegram"]
    email: str | None = None
    telegram_subject: str | None = None
    telegram_username: str | None = None
    display_name: str | None = None
    timezone: str | None = None
    target_preferences: TargetPreferencesOut = Field(default_factory=TargetPreferencesOut)


class ProfilePatchIn(BaseModel):
    display_name: str | None = Field(default=None, max_length=80)
    timezone: str | None = Field(default=None, max_length=64)
    target_preferences: TargetPreferencesPatch | None = None

    @field_validator("timezone")
    @classmethod
    def _known_timezone(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        if not cleaned:
            return None
        if "\x00" in cleaned or "/" in cleaned and cleaned.startswith("/"):
            raise ValueError("Unknown timezone")
        try:
            ZoneInfo(cleaned)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise ValueError("Unknown timezone") from exc
        return cleaned


def _profile_out(user: User) -> ProfileOut:
    auth_method: Literal["email", "telegram"] = "telegram" if user.telegram_subject else "email"
    prefs = workout_dsl.normalize_target_preferences(user.target_preferences)
    return ProfileOut(
        id=user.id,
        auth_method=auth_method,
        email=user.email,
        telegram_subject=user.telegram_subject,
        telegram_username=user.telegram_username,
        display_name=user.display_name,
        timezone=user.timezone,
        target_preferences=TargetPreferencesOut(
            running=prefs.running,
            cycling=prefs.cycling,
            swimming=prefs.swimming,
        ),
    )


@router.get("", response_model=ProfileOut)
def get_profile(actor: Actor, db: DB) -> ProfileOut:
    user = db.get(User, actor)
    if user is None:
        raise HTTPException(404, "User not found")
    return _profile_out(user)


@router.patch("", response_model=ProfileOut)
def update_profile(
    body: ProfilePatchIn, request: Request, actor: Actor, db: DB
) -> ProfileOut:
    if body.target_preferences is not None:
        planning.lock_athlete(db, actor)
    user = db.get(User, actor, populate_existing=body.target_preferences is not None)
    if user is None:
        raise HTTPException(404, "User not found")
    if "display_name" in body.model_fields_set:
        raw = body.display_name
        cleaned = raw.strip() if isinstance(raw, str) else None
        user.display_name = cleaned or None
    if "timezone" in body.model_fields_set:
        user.timezone = body.timezone
    prefs_changed = False
    before: dict[UUID, dict[str, Any]] = {}
    if body.target_preferences is not None:
        current = workout_dsl.normalize_target_preferences(user.target_preferences)
        updated = {
            "running": body.target_preferences.running or current.running,
            "cycling": body.target_preferences.cycling or current.cycling,
            "swimming": body.target_preferences.swimming or current.swimming,
        }
        if updated != {
            "running": current.running,
            "cycling": current.cycling,
            "swimming": current.swimming,
        }:
            for plan in planning.list_plans(db, actor):
                snapshot = garmin_delivery.capture_plan(request, db, actor, plan.id)
                if snapshot is not None:
                    before[plan.id] = snapshot
            user.target_preferences = updated
            prefs_changed = True
    db.flush()
    if prefs_changed:
        planning.recalculate_planned_workouts(db, actor)
        for plan_id, snapshot in before.items():
            garmin_delivery.sync_plan_changes(request, db, actor, plan_id, snapshot)
    return _profile_out(user)
