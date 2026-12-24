"""Owner-scoped Garmin credentials and dated provider health reports."""

from alembic import op

revision = "0017"
down_revision = "0016"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE garmin_keys (
            owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            ciphertext bytea NOT NULL,
            auto_sync boolean NOT NULL DEFAULT false,
            timezone text NOT NULL DEFAULT 'UTC',
            next_sync timestamptz,
            detailed_day date
        )
    """)
    op.execute("""
        CREATE TABLE garmin_health_reports (
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            day date NOT NULL, kind text NOT NULL, payload jsonb NOT NULL,
            PRIMARY KEY (owner_id, day, kind)
        )
    """)


def downgrade():
    op.drop_table("garmin_health_reports")
    op.drop_table("garmin_keys")
