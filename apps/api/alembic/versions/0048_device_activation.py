"""Expire device grants whose one-time exchange response was lost."""

from alembic import op

revision = "0048"
down_revision = "0047"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE community.devices ADD COLUMN activate_by timestamptz")


def downgrade() -> None:
    op.execute("DELETE FROM community.devices WHERE activate_by IS NOT NULL")
    op.execute("ALTER TABLE community.devices DROP COLUMN activate_by")
