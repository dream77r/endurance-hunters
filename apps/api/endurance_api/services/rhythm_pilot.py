"""Seasonal pilot «Войти в ритм»: one active-day mode, dates and future metrics.

This module contains no automatic activation or delivery.  ``ensure_pilot``
is an explicit owner-approved operation; its default is a dry run.
"""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.models.social import Challenge, ChallengeLevel, Club
from endurance_api.services import challenges as challenge_service

PILOT_SLUG = "vojti-v-ritm-2027"
PILOT_NAME = "Войти в ритм"
PILOT_MODE = "active_days"
PILOT_STARTS_ON = date(2027, 1, 1)
PILOT_ENDS_ON = date(2027, 1, 10)
PILOT_LEVELS = (3, 5, 7)
PILOT_TARGET = 7
PILOT_DESCRIPTION = (
    "Сезонный челлендж для любого уровня: выберите 3, 5 или 7 дней в своём ритме. "
    "Часы не важны, дни отдыха — часть плана."
)
PILOT_EN_DESCRIPTION = (
    "A seasonal challenge for every level: choose 3, 5 or 7 days at your own rhythm. "
    "Hours do not matter, rest days are part of the plan."
)


def pilot_title(locale: str) -> str:
    return "Find your rhythm" if locale == "en" else PILOT_NAME


def is_pilot_shape(mode: str, levels: list[int] | tuple[int, ...]) -> bool:
    return mode == PILOT_MODE and tuple(sorted(set(levels))) == PILOT_LEVELS


def pilot_payload(
    *,
    name: str = PILOT_NAME,
    description: str = PILOT_DESCRIPTION,
    slug: str = PILOT_SLUG,
    scope: str = "group",
    club_id: UUID | None = None,
    timezone: str = "UTC",
) -> dict[str, Any]:
    return {
        "name": name,
        "description": description,
        "slug": slug,
        "mode": PILOT_MODE,
        "scope": scope,
        "scoring": "individual",
        "club_id": club_id,
        "timezone": timezone,
        "starts_on": PILOT_STARTS_ON.isoformat(),
        "ends_on": PILOT_ENDS_ON.isoformat(),
        "target_value": PILOT_TARGET,
        "levels": list(PILOT_LEVELS),
        "sport_filter": None,
        "indoor_allowed": True,
        "require_device_file": False,
        "reward_type": None,
        "reward_code_template": None,
        "draw_date": None,
    }


def ensure_pilot(
    db: Session,
    owner_id: UUID,
    *,
    club_id: UUID | None = None,
    timezone: str = "UTC",
    name: str = PILOT_NAME,
    description: str = PILOT_DESCRIPTION,
    dry_run: bool = True,
) -> dict[str, Any]:
    """Prepare the pilot idempotently; never runs by itself.

    A past end date is refused instead of backdating the campaign.  Existing
    rows are never modified.
    """
    scope = "club" if club_id is not None else "group"
    payload = pilot_payload(
        name=name, description=description, scope=scope, club_id=club_id, timezone=timezone,
    )
    today = datetime.now(UTC).date()
    if today > PILOT_ENDS_ON:
        return {
            "action": "date-unavailable",
            "payload": payload,
            "message": "Pilot dates are already in the past; nothing was created.",
        }
    existing = db.scalar(select(Challenge).where(Challenge.slug == PILOT_SLUG))
    if existing is not None:
        return {
            "action": "existing",
            "id": str(existing.id),
            "slug": existing.slug,
            "payload": payload,
        }
    if dry_run:
        return {"action": "dry-run", "payload": payload}
    if club_id is not None:
        club = db.get(Club, club_id)
        if club is None:
            raise ValueError("Club not found")
        if club.owner_id != owner_id:
            raise PermissionError("Only the club owner can activate the pilot there")
        timezone = timezone or club.timezone
    challenge = Challenge(
        id=uuid4() if club_id is None else None,
        owner_id=owner_id,
        club_id=club_id,
        scope=scope,
        scoring="individual",
        timezone=timezone,
        slug=PILOT_SLUG,
        name=name,
        description=description,
        mode=PILOT_MODE,
        sport_filter=None,
        indoor_allowed=True,
        target_value=PILOT_TARGET,
        require_device_file=False,
        reward_type=None,
        reward_code_template=None,
        draw_date=None,
        starts_on=PILOT_STARTS_ON,
        ends_on=PILOT_ENDS_ON,
    )
    db.add(challenge)
    db.flush()
    for days in PILOT_LEVELS:
        db.add(ChallengeLevel(owner_id=owner_id, challenge_id=challenge.id, days=days))
    db.flush()
    return {
        "action": "created",
        "id": str(challenge.id),
        "slug": challenge.slug,
        "payload": payload,
    }


def challenge_metrics(db: Session, challenge: Challenge) -> dict[str, object]:
    """Owner-facing pilot funnel. Views are never participation: only entries count."""
    athletes = challenge_service.participants(db, challenge)
    scores = challenge_service.current_scores(db, challenge, athletes) if athletes else {}
    joined = len(athletes)
    activated = sum(1 for score in scores.values() if score.value >= 1)
    completed = sum(1 for score in scores.values() if score.value >= challenge.target_value)
    returned = sum(1 for score in scores.values() if score.value >= 2)
    levels = challenge_service.level_days(db, challenge)
    reached = {
        str(day): sum(1 for score in scores.values() if score.value >= day)
        for day in levels
    }
    return {
        "challenge_id": str(challenge.id),
        "joined": joined,
        "activated_one_day": activated,
        "levels": reached,
        "completed": completed,
        "completion_rate": round(completed / joined, 4) if joined else None,
        "returned": returned,
        "views_counted": False,
        "note": "Returned = joined athletes active on at least two distinct local days.",
    }
