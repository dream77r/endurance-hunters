"""Persist short-lived challenges across workers and consume them atomically."""

import secrets
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session

from endurance_api.core.security import unauthorized


def start_request(db: Session, kind: str, user_id: UUID | None = None) -> tuple[UUID, bytes]:
    challenge = secrets.token_bytes(32)
    db.execute(text("DELETE FROM auth_requests WHERE expires_at <= now()"))
    request_id = db.execute(
        text("""
        INSERT INTO auth_requests (kind, user_id, challenge, expires_at)
        VALUES (:kind, :user, :challenge, now() + interval '5 minutes') RETURNING id
    """),
        {"kind": kind, "user": user_id, "challenge": challenge},
    ).scalar_one()
    return request_id, challenge


def consume(db: Session, request_id: UUID, kind: str, user_id: UUID | None = None) -> bytes:
    challenge = db.scalar(
        text("""
        DELETE FROM auth_requests WHERE id = :id AND kind = :kind
          AND user_id IS NOT DISTINCT FROM CAST(:user AS uuid) AND expires_at > clock_timestamp()
        RETURNING challenge
    """),
        {"id": request_id, "kind": kind, "user": user_id},
    )
    if challenge is None:
        raise unauthorized()
    return bytes(challenge)
