"""Keep a coach-athlete discussion with its scheduled session."""

from alembic import op

revision = "0014"
down_revision = "0013"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The session ID survives remove/undo. The season owns the conversation.
    op.execute("""
        CREATE TABLE plan_workout_feedback (
            plan_id uuid NOT NULL, owner_id uuid NOT NULL, workout_id uuid NOT NULL,
            sender_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            id uuid NOT NULL, body text NOT NULL CHECK (length(trim(body)) BETWEEN 1 AND 2000),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            PRIMARY KEY (workout_id, sender_id, id),
            FOREIGN KEY (plan_id, owner_id) REFERENCES macro_cycles(id, owner_id) ON DELETE CASCADE
        )
    """)


def downgrade() -> None:
    op.drop_table("plan_workout_feedback")
