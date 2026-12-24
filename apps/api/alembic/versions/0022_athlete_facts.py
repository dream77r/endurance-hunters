"""Private athlete profile facts for the owner's AI coach and MCP context."""

from alembic import op

revision = "0022"
down_revision = "0021"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE athlete_facts (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            category text NOT NULL CHECK (category IN (
                'health', 'schedule', 'life', 'training', 'communication', 'other'
            )),
            content text NOT NULL CHECK (char_length(content) BETWEEN 1 AND 500),
            active boolean NOT NULL DEFAULT true,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
        )
    """)
    op.execute(
        "CREATE INDEX athlete_facts_owner_idx ON athlete_facts (owner_id, created_at)"
    )


def downgrade():
    op.drop_index("athlete_facts_owner_idx", table_name="athlete_facts")
    op.drop_table("athlete_facts")
