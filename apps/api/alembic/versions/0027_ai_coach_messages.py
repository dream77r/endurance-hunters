"""Persistent AI coach chat history per user."""

from alembic import op

revision = "0027"
down_revision = "0026"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        """
        CREATE TABLE ai_coach_messages (
            id uuid PRIMARY KEY,
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role varchar(16) NOT NULL,
            content text NOT NULL,
            proposals_json jsonb NOT NULL DEFAULT '[]'::jsonb,
            created_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        "CREATE INDEX idx_ai_coach_messages_owner_created "
        "ON ai_coach_messages (owner_id, created_at)"
    )


def downgrade():
    op.execute("DROP TABLE IF EXISTS ai_coach_messages")
