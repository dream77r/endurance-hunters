"""Only the athlete may change grants to their private diary."""

from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy import delete, select, text
from sqlalchemy.dialects.postgresql import insert

from endurance_api.core.db import DB
from endurance_api.core.security import DEMO_IDS, Actor
from endurance_api.models.coaching import CoachAthleteLink
from endurance_api.models.user import User

router = APIRouter(prefix="/athletes")


class CoachGrant(BaseModel):
    role: Literal["head", "swimming", "running", "cycling", "strength", "assistant"]
    can_read_health: bool


def require_owner(athlete_id: UUID, actor: UUID) -> None:
    if actor != athlete_id:
        raise HTTPException(403, "Only the athlete can manage access")


@router.put("/{athlete_id}/coaches/{coach_id}")
def grant(athlete_id: UUID, coach_id: UUID, body: CoachGrant, actor: Actor, db: DB) -> CoachGrant:
    require_owner(athlete_id, actor)
    if coach_id == athlete_id:
        raise HTTPException(422, "Choose a different coach")
    if coach_id in DEMO_IDS or db.get(User, coach_id) is None:
        raise HTTPException(404, "Coach not found")
    values = body.model_dump()
    db.execute(
        insert(CoachAthleteLink)
        .values(athlete_id=athlete_id, coach_id=coach_id, **values)
        .on_conflict_do_update(index_elements=["athlete_id", "coach_id"], set_=values)
    )
    return body


@router.delete("/{athlete_id}/coaches/{coach_id}", status_code=204)
def revoke(athlete_id: UUID, coach_id: UUID, actor: Actor, db: DB) -> Response:
    require_owner(athlete_id, actor)
    db.execute(
        delete(CoachAthleteLink).where(
            CoachAthleteLink.athlete_id == athlete_id, CoachAthleteLink.coach_id == coach_id
        )
    )
    return Response(status_code=204)


@router.get("/{athlete_id}/diary/health")
def health(athlete_id: UUID, actor: Actor, db: DB):
    if actor != athlete_id:
        # Hold this grant until the read completes. Revocation and diary reads serialize.
        grant_id = db.scalar(
            select(CoachAthleteLink.id)
            .where(
                CoachAthleteLink.athlete_id == athlete_id,
                CoachAthleteLink.coach_id == actor,
                CoachAthleteLink.can_read_health.is_(True),
            )
            .with_for_update(read=True)
        )
        if grant_id is None:
            raise HTTPException(403, "Private diary")
    samples = db.execute(
        text("""
        SELECT sampled_at, hrv_ms, resting_hr_bpm FROM health_samples
        WHERE athlete_id = :athlete ORDER BY sampled_at DESC LIMIT 100
    """),
        {"athlete": athlete_id},
    )
    return {"samples": [dict(row) for row in samples.mappings()]}
