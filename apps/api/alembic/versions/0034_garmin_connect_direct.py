"""Direct Garmin Connect token storage and workout delivery receipts."""

from alembic import op

revision = "0034"
down_revision = "0033"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE garmin_connect_tokens (
            owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            ciphertext bytea NOT NULL,
            updated_at timestamptz NOT NULL DEFAULT now()
        )
    """)
    op.execute("""
        CREATE TABLE garmin_connect_deliveries (
            workout_id uuid PRIMARY KEY REFERENCES planned_workouts(id) ON DELETE CASCADE,
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            garmin_workout_id bigint,
            scheduled_workout_id bigint,
            scheduled_date date,
            delivered_version timestamptz,
            status text NOT NULL,
            error_message text,
            updated_at timestamptz NOT NULL DEFAULT now()
        )
    """)


def downgrade():
    op.drop_table("garmin_connect_deliveries")
    op.drop_table("garmin_connect_tokens")
