"""Saved encrypted Intervals.icu API keys and workout delivery receipts."""

from alembic import op

revision = "0030"
down_revision = "0029"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        """
        CREATE TABLE intervals_configs (
            owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            encrypted_api_key bytea NOT NULL,
            key_hint varchar(16) NOT NULL,
            updated_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE intervals_workout_deliveries (
            workout_id uuid PRIMARY KEY REFERENCES planned_workouts(id) ON DELETE CASCADE,
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            event_id bigint,
            delivered_version timestamptz,
            status varchar(16) NOT NULL,
            error_message varchar(255),
            updated_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )


def downgrade():
    op.execute("DROP TABLE IF EXISTS intervals_workout_deliveries")
    op.execute("DROP TABLE IF EXISTS intervals_configs")
