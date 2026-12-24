"""Owner-scoped storage and compact MCP projection of athlete facts."""

import re
from datetime import UTC, datetime
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.models.athlete_facts import AthleteFact


def list_facts(db: Session, owner_id: UUID) -> list[AthleteFact]:
    return list(
        db.scalars(
            select(AthleteFact)
            .where(AthleteFact.owner_id == owner_id)
            .order_by(AthleteFact.created_at, AthleteFact.id)
        ).all()
    )


def active_facts(db: Session, owner_id: UUID) -> list[dict[str, str]]:
    return [
        {"category": row.category, "content": row.content}
        for row in db.scalars(
            select(AthleteFact)
            .where(AthleteFact.owner_id == owner_id, AthleteFact.active.is_(True))
            .order_by(AthleteFact.created_at, AthleteFact.id)
        ).all()
    ]


# Numbers are split from letters ("6км" -> "6", "км") so units never hide them.
_TOKEN_RE = re.compile(r"\d+|[^\W\d_]+", re.UNICODE)


def fact_tokens(content: str) -> tuple[str, ...]:
    """Lower-cased words and numbers of a fact in their original order."""
    return tuple(_TOKEN_RE.findall(content.lower().replace("ё", "е")))


def is_duplicate_fact(left: str, right: str) -> bool:
    """True when two fact texts state exactly the same thing.

    Case, punctuation and spacing are ignored. Without numbers the same words in
    any order match («Сейчас основной вид спорта» = «Основной вид спорта
    сейчас»). With numbers the word order must match too, so «бег 5 км,
    плавание 1 км» never collapses into «плавание 5 км, бег 1 км». Any changed,
    added or removed word (including «можно»/«нельзя») keeps facts distinct.
    """
    a, b = fact_tokens(left), fact_tokens(right)
    if not a or not b:
        return False
    if any(token.isdigit() for token in a):
        return a == b
    return sorted(a) == sorted(b)


def find_duplicate(
    db: Session,
    owner_id: UUID,
    category: str,
    content: str,
    *,
    exclude_id: UUID | None = None,
) -> AthleteFact | None:
    """Existing fact of the same owner and category that repeats ``content``.

    Active facts win over hidden ones; a hidden match is still returned so the
    coach never re-creates a fact the athlete deliberately hid.
    """
    query = select(AthleteFact).where(
        AthleteFact.owner_id == owner_id, AthleteFact.category == category
    )
    if exclude_id is not None:
        query = query.where(AthleteFact.id != exclude_id)
    rows = db.scalars(
        query.order_by(AthleteFact.active.desc(), AthleteFact.created_at, AthleteFact.id)
    ).all()
    return next((row for row in rows if is_duplicate_fact(row.content, content)), None)


def get_fact(db: Session, owner_id: UUID, fact_id: UUID) -> AthleteFact | None:
    return db.scalar(
        select(AthleteFact).where(
            AthleteFact.owner_id == owner_id, AthleteFact.id == fact_id
        )
    )


def create_fact(
    db: Session,
    owner_id: UUID,
    category: str,
    content: str,
    *,
    active: bool = True,
) -> AthleteFact:
    row = AthleteFact(
        owner_id=owner_id, category=category, content=content, active=active
    )
    db.add(row)
    db.flush()
    db.refresh(row)
    return row


def update_fact(
    db: Session,
    owner_id: UUID,
    fact_id: UUID,
    updates: dict[str, object],
) -> AthleteFact | None:
    row = get_fact(db, owner_id, fact_id)
    if row is None:
        return None
    for field in ("category", "content", "active"):
        if field in updates:
            value = updates[field]
            if value is None:
                raise ValueError("Fact fields cannot be null")
            setattr(row, field, value)
    row.updated_at = datetime.now(UTC)
    db.flush()
    db.refresh(row)
    return row


def delete_fact(db: Session, owner_id: UUID, fact_id: UUID) -> bool:
    row = get_fact(db, owner_id, fact_id)
    if row is None:
        return False
    db.delete(row)
    db.flush()
    return True
