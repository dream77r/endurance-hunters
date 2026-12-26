"""Group AI coach chat history into persistent threads with soft-archive support."""

from __future__ import annotations

from collections import defaultdict
from collections.abc import Iterable
from typing import Any
from uuid import uuid4

import sqlalchemy as sa

from alembic import op

revision = "0042"
down_revision = "0041"
branch_labels = None
depends_on = None

_TITLE_MAX_LEN = 120


def _derive_title(text: str) -> str:
    collapsed = " ".join(text.split())
    if len(collapsed) <= _TITLE_MAX_LEN:
        return collapsed
    return collapsed[: _TITLE_MAX_LEN - 1].rstrip() + "…"


def _backfill_plan(rows: Iterable[Any]) -> list[dict[str, Any]]:
    """Build one thread row per owner from existing unthreaded messages."""
    by_owner: dict[Any, list[Any]] = defaultdict(list)
    for row in rows:
        by_owner[row.owner_id].append(row)

    threads: list[dict[str, Any]] = []
    for owner_id, owner_rows in by_owner.items():
        first_user = next((r.content for r in owner_rows if r.role == "user" and r.content), "")
        threads.append(
            {
                "id": uuid4(),
                "owner_id": owner_id,
                "title": _derive_title(first_user),
                "created_at": owner_rows[0].created_at,
                "updated_at": owner_rows[-1].created_at,
            }
        )
    return threads


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS ai_coach_threads (
            id uuid PRIMARY KEY,
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            title varchar(120) NOT NULL DEFAULT '',
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            archived_at timestamptz NULL
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_ai_coach_threads_owner_active_updated "
        "ON ai_coach_threads (owner_id, archived_at, updated_at DESC)"
    )
    op.execute(
        """
        ALTER TABLE ai_coach_messages
            ADD COLUMN IF NOT EXISTS thread_id uuid NULL
            REFERENCES ai_coach_threads(id) ON DELETE CASCADE
        """
    )

    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            "SELECT owner_id, role, content, created_at "
            "FROM ai_coach_messages "
            "WHERE thread_id IS NULL "
            "ORDER BY owner_id, created_at, id"
        )
    ).all()
    for thread in _backfill_plan(rows):
        bind.execute(
            sa.text(
                "INSERT INTO ai_coach_threads (id, owner_id, title, created_at, updated_at) "
                "VALUES (:id, :owner_id, :title, :created_at, :updated_at)"
            ),
            thread,
        )
        bind.execute(
            sa.text(
                "UPDATE ai_coach_messages "
                "SET thread_id = :thread_id "
                "WHERE owner_id = :owner_id AND thread_id IS NULL"
            ),
            {"thread_id": thread["id"], "owner_id": thread["owner_id"]},
        )

    op.execute("ALTER TABLE ai_coach_messages ALTER COLUMN thread_id SET NOT NULL")
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_ai_coach_messages_thread_created "
        "ON ai_coach_messages (thread_id, created_at, id)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_ai_coach_messages_thread_created")
    op.execute("ALTER TABLE ai_coach_messages DROP COLUMN IF EXISTS thread_id")
    op.execute("DROP INDEX IF EXISTS idx_ai_coach_threads_owner_active_updated")
    op.execute("DROP TABLE IF EXISTS ai_coach_threads")
