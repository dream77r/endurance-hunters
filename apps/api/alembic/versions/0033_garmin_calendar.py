"""Independent subscription to the personal owner's Garmin calendar."""

from alembic import op

revision = "0033"
down_revision = "0032"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE garmin_calendars (
            owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            ciphertext bytea NOT NULL,
            timezone text NOT NULL,
            events jsonb NOT NULL DEFAULT '[]',
            updated_at timestamptz,
            failed boolean NOT NULL DEFAULT false,
            next_sync timestamptz NOT NULL DEFAULT now()
        )
    """)


def downgrade():
    op.drop_table("garmin_calendars")
