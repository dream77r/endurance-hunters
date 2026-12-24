"""Interactive owner controls and the scoped read-only REST gateway."""

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import AwareDatetime, BaseModel, Field
from sqlalchemy import func, select, update

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.mcp_server.tools import invoke
from endurance_api.models.api_tokens import ApiToken, PlanProposal
from endurance_api.routers.oauth import issuer
from endurance_api.services import (
    ai_proposals,
    ai_starter_kit,
    garmin_delivery,
    planning,
    scoped_tokens,
)
from endurance_api.services.methodology_catalog import Locale
from endurance_api.services.scoped_tokens import Scope, Scoped

router = APIRouter()


class TokenIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    scopes: list[Scope] = Field(min_length=1, max_length=4)
    expires_at: AwareDatetime | None = None
    subject_athlete_id: UUID | None = None


def token_info(row: ApiToken):
    return {
        k: getattr(row, k)
        for k in (
            "id",
            "subject_athlete_id",
            "name",
            "token_prefix",
            "scopes",
            "expires_at",
            "revoked_at",
            "last_used_at",
            "created_at",
        )
    }


@router.post("/tokens", status_code=201)
def create_token(body: TokenIn, actor: Actor, db: DB):
    token, raw = scoped_tokens.issue(
        db,
        actor,
        body.name,
        list(body.scopes),
        body.expires_at,
        subject_athlete_id=body.subject_athlete_id,
    )
    return {**token_info(token), "access_token": raw}


@router.get("/tokens")
def list_tokens(actor: Actor, db: DB):
    rows = db.scalars(
        select(ApiToken).where(ApiToken.owner_id == actor).order_by(ApiToken.created_at.desc())
    )
    return {"tokens": [token_info(row) for row in rows]}


@router.delete("/tokens/{token_id}", status_code=204)
def revoke_token(token_id: UUID, actor: Actor, db: DB):
    found = db.scalar(
        update(ApiToken)
        .where(ApiToken.owner_id == actor, ApiToken.id == token_id)
        .values(revoked_at=func.coalesce(ApiToken.revoked_at, func.clock_timestamp()))
        .returning(ApiToken.id)
    )
    if found is None:
        raise HTTPException(404, "Token not found")
    return Response(status_code=204)


@router.get("/ai/context/state-window")
def window(
    token: Scoped,
    db: DB,
    day: Annotated[date | None, Query(alias="date")] = None,
    zone_offset: str = "+00:00",
):
    try:
        return invoke(
            db, token, "get_state_window", {"date": day or date.today(), "zone_offset": zone_offset}
        )
    except (ValueError, OverflowError):
        raise HTTPException(422, "Invalid date or offset") from None


@router.get("/ai/context/history")
def history(
    token: Scoped,
    db: DB,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    return invoke(db, token, "get_training_history", {"limit": limit, "offset": offset})


@router.get("/ai/context/plans")
def plans(token: Scoped, db: DB, locale: Locale = "ru"):
    return invoke(db, token, "get_methodology_guide", {"locale": locale})


@router.get("/ai/starter-kit")
def kit(actor: Actor, db: DB, request: Request, locale: Locale | None = None):
    if locale is None:
        language = request.headers.get("accept-language", "").split(",")[0].lower()
        locale = "en" if language.startswith("en") else "ru"
    return ai_starter_kit.starter_kit(db, actor, locale, issuer(request))


@router.get("/ai/proposals")
def proposals(actor: Actor, db: DB):
    rows = db.scalars(
        select(PlanProposal)
        .where(PlanProposal.owner_id == actor)
        .order_by(PlanProposal.created_at.desc(), PlanProposal.id.desc())
    )
    return {"proposals": [ai_proposals.public_proposal(row) for row in rows]}


class ApplyProposalPayload(BaseModel):
    selected_dates: list[date] | None = Field(default=None, max_length=14)


@router.post("/ai/proposals/{proposal_id}/apply")
def apply_proposal(
    proposal_id: UUID,
    request: Request,
    actor: Actor,
    db: DB,
    body: ApplyProposalPayload | None = None,
):
    proposal = db.get(PlanProposal, proposal_id)
    before = None
    if proposal is not None and proposal.owner_id == actor:
        planning.lock_athlete(db, actor)
        before = garmin_delivery.capture_plan(request, db, actor, proposal.plan_id)
    try:
        result = ai_proposals.decide(
            db,
            actor,
            proposal_id,
            apply=True,
            selected_dates=body.selected_dates if body is not None else None,
        )
    except planning.GuardrailBlocked as exc:
        raise HTTPException(
            409, {"message": "Guardrail blocked", "violations": [v.code for v in exc.violations]}
        ) from exc
    except (ValueError, OverflowError):
        raise HTTPException(422, "Invalid proposal") from None
    if proposal is not None and before is not None:
        garmin_delivery.sync_plan_changes(request, db, actor, proposal.plan_id, before)
    return result


@router.post("/ai/proposals/{proposal_id}/reject")
def reject_proposal(proposal_id: UUID, actor: Actor, db: DB):
    return ai_proposals.decide(db, actor, proposal_id, apply=False)
