"""Condition tags for check-ins and activities, plus optional session and interval RPE."""

from alembic import op

revision = "0023"
down_revision = "0022"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        "ALTER TABLE subjective_checkins "
        "ADD COLUMN tags jsonb NOT NULL DEFAULT '[]'::jsonb "
        "CHECK (jsonb_typeof(tags) = 'array')"
    )
    op.execute(
        "ALTER TABLE activities "
        "ADD COLUMN tags jsonb NOT NULL DEFAULT '[]'::jsonb "
        "CHECK (jsonb_typeof(tags) = 'array')"
    )
    op.execute(
        "ALTER TABLE activities "
        "ADD COLUMN rpe smallint CHECK (rpe IS NULL OR rpe BETWEEN 1 AND 10)"
    )
    op.execute("ALTER TABLE activities ADD COLUMN interval_rpe jsonb")


def downgrade():
    op.execute("ALTER TABLE activities DROP COLUMN interval_rpe")
    op.execute("ALTER TABLE activities DROP COLUMN rpe")
    op.execute("ALTER TABLE activities DROP COLUMN tags")
    op.execute("ALTER TABLE subjective_checkins DROP COLUMN tags")
