"""Remove athlete facts the AI coach saved repeatedly during onboarding.

Only facts of the same owner and category that state exactly the same thing
are collapsed: case, punctuation and spacing are ignored, word order only for
facts without numbers; the earliest active
copy survives, otherwise the earliest one. Rephrased facts are left to the
athlete. The migration is self-contained on purpose: it must not depend on the
current application code.
"""

import re
from collections.abc import Iterable
from typing import Any

import sqlalchemy as sa

from alembic import op

revision = "0032"
down_revision = "0031"
branch_labels = None
depends_on = None

_TOKEN_RE = re.compile(r"\d+|[^\W\d_]+", re.UNICODE)


def _key(content: str) -> tuple[str, ...]:
    tokens = tuple(_TOKEN_RE.findall(content.lower().replace("ё", "е")))
    if any(token.isdigit() for token in tokens):
        return tokens
    return tuple(sorted(tokens))


def duplicate_ids(rows: Iterable[Any]) -> list[Any]:
    """Ids to delete from rows ordered by ``created_at, id``.

    Each row exposes ``id, owner_id, category, content, active``.
    """
    groups: dict[tuple[Any, str, tuple[str, ...]], list[Any]] = {}
    for row in rows:
        key = _key(row.content)
        if key:
            groups.setdefault((row.owner_id, row.category, key), []).append(row)
    doomed: list[Any] = []
    for members in groups.values():
        keep = next((row for row in members if row.active), members[0])
        doomed.extend(row.id for row in members if row.id != keep.id)
    return doomed


def upgrade():
    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            "SELECT id, owner_id, category, content, active FROM athlete_facts "
            "ORDER BY created_at, id"
        )
    ).all()
    doomed = duplicate_ids(rows)
    if doomed:
        bind.execute(
            sa.text("DELETE FROM athlete_facts WHERE id = ANY(:ids)"), {"ids": doomed}
        )


def downgrade():
    # Deleted rows repeated a surviving fact word for word; nothing to restore.
    pass
