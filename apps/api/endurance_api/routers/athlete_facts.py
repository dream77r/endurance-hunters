"""Private CRUD for durable athlete facts (never exposed on public surfaces)."""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, StringConstraints

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.models.athlete_facts import AthleteFact
from endurance_api.services import athlete_facts as service

router = APIRouter(prefix="/athlete-facts")

Category = Literal["health", "schedule", "life", "training", "communication", "other"]
Content = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class FactIn(BaseModel):
    category: Category
    content: Content
    active: bool = True


class FactPatchIn(BaseModel):
    category: Category | None = None
    content: Content | None = None
    active: bool | None = None


def _fact_out(row: AthleteFact) -> dict:
    return {
        "id": row.id,
        "category": row.category,
        "content": row.content,
        "active": row.active,
        "created_at": row.created_at,
        "updated_at": row.updated_at,
    }


@router.get("")
def list_facts(actor: Actor, db: DB):
    return {"facts": [_fact_out(row) for row in service.list_facts(db, actor)]}


@router.post("", status_code=201)
def create_fact(body: FactIn, actor: Actor, db: DB):
    row = service.create_fact(
        db, actor, body.category, body.content, active=body.active
    )
    return _fact_out(row)


@router.patch("/{fact_id}")
def update_fact(fact_id: UUID, body: FactPatchIn, actor: Actor, db: DB):
    updates = body.model_dump(exclude_unset=True)
    try:
        row = service.update_fact(db, actor, fact_id, updates)
    except ValueError as exc:
        raise HTTPException(422, "Invalid athlete facts input") from exc
    if row is None:
        raise HTTPException(404, "Fact not found")
    return _fact_out(row)


@router.delete("/{fact_id}", status_code=204)
def delete_fact(fact_id: UUID, actor: Actor, db: DB):
    if not service.delete_fact(db, actor, fact_id):
        raise HTTPException(404, "Fact not found")
    return Response(status_code=204)
