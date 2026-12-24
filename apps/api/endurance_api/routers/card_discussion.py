"""Public-card interactions share the feed's membership and source checks."""

from io import BytesIO
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response, UploadFile
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, Field
from sqlalchemy import text

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.services.challenges import alias

router = APIRouter(prefix="/social/cards/{card_id}")


def _owner(db: DB, card_id: UUID, actor: UUID) -> UUID:
    row = db.scalar(
        text("""
        SELECT c.owner_id FROM public_activity_cards c JOIN activities a ON a.id=c.activity_id
        WHERE c.id=:card AND NOT a.auto_share_blocked AND
          (c.owner_id=:actor OR EXISTS (SELECT 1 FROM club_memberships m
           WHERE m.club_id=c.club_id AND m.member_id=:actor))
        FOR SHARE OF c, a
    """),
        {"card": card_id, "actor": actor},
    )
    if row is None:
        raise HTTPException(404, "Card not found")
    return row


@router.get("/discussion")
def discussion(card_id: UUID, actor: Actor, db: DB):
    owner = _owner(db, card_id, actor)
    params = {"card": card_id, "actor": actor}
    state = (
        db.execute(
            text("""
        SELECT EXISTS(SELECT 1 FROM card_photos WHERE card_id=:card) AS has_photo,
               count(*) AS reactions, count(*) FILTER (WHERE actor_id=:actor)>0 AS reacted
        FROM card_reactions WHERE card_id=:card
    """),
            params,
        )
        .mappings()
        .one()
    )
    comments = db.execute(
        text("""
        SELECT id, actor_id, body, created_at FROM card_comments WHERE card_id=:card
        ORDER BY created_at DESC, id DESC LIMIT 50
    """),
        params,
    )
    return {
        **state,
        "own": owner == actor,
        "comments": [
            {
                "id": row.id,
                "author": alias(row.actor_id),
                "text": row.body,
                "created_at": row.created_at,
            }
            for row in comments
        ],
    }


@router.put("/reaction", status_code=204)
def react(card_id: UUID, actor: Actor, db: DB) -> Response:
    _owner(db, card_id, actor)
    db.execute(
        text("""INSERT INTO card_reactions(card_id,actor_id) VALUES (:card,:actor)
        ON CONFLICT DO NOTHING"""),
        {"card": card_id, "actor": actor},
    )
    return Response(status_code=204)


@router.delete("/reaction", status_code=204)
def remove_reaction(card_id: UUID, actor: Actor, db: DB) -> Response:
    _owner(db, card_id, actor)
    db.execute(
        text("DELETE FROM card_reactions WHERE card_id=:card AND actor_id=:actor"),
        {"card": card_id, "actor": actor},
    )
    return Response(status_code=204)


class Comment(BaseModel):
    id: UUID
    text: str = Field(min_length=1, max_length=500)


@router.post("/comments", status_code=204)
def comment(card_id: UUID, body: Comment, actor: Actor, db: DB) -> Response:
    _owner(db, card_id, actor)
    cleaned = body.text.strip()
    if not cleaned:
        raise HTTPException(422, "Empty comment")
    db.execute(
        text("""INSERT INTO card_comments(card_id,actor_id,id,body)
        VALUES (:card,:actor,:id,:body) ON CONFLICT DO NOTHING"""),
        {"card": card_id, "actor": actor, "id": body.id, "body": cleaned},
    )
    return Response(status_code=204)


@router.put("/photo", status_code=204)
def upload_photo(card_id: UUID, file: UploadFile, actor: Actor, db: DB) -> Response:
    if _owner(db, card_id, actor) != actor:
        raise HTTPException(403, "Only the author may change this photo")
    if file.size is None or file.size > 8 * 1024 * 1024:
        raise HTTPException(413, "Photo too large")
    try:
        with Image.open(file.file, formats=("JPEG", "PNG")) as image:
            if image.width * image.height > 14_000_000:
                raise HTTPException(413, "Photo too large")
            image.thumbnail((1200, 1200))
            upright = ImageOps.exif_transpose(image).convert("RGB")
            upright.info.clear()
            output = BytesIO()
            upright.save(output, format="JPEG", quality=82)
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        raise HTTPException(422, "Invalid photo") from None
    db.execute(
        text("""INSERT INTO card_photos(card_id,jpeg) VALUES(:card,:jpeg)
        ON CONFLICT(card_id) DO UPDATE SET jpeg=excluded.jpeg"""),
        {"card": card_id, "jpeg": output.getvalue()},
    )
    return Response(status_code=204)


@router.get("/photo")
def photo(card_id: UUID, actor: Actor, db: DB) -> Response:
    _owner(db, card_id, actor)
    jpeg = db.scalar(text("SELECT jpeg FROM card_photos WHERE card_id=:card"), {"card": card_id})
    if jpeg is None:
        raise HTTPException(404, "Photo not found")
    return Response(bytes(jpeg), media_type="image/jpeg", headers={"Cache-Control": "no-store"})
