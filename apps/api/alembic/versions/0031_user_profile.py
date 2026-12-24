"""Add optional display_name and telegram_username columns to users."""

from alembic import op

revision = "0031"
down_revision = "0030"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        """
        ALTER TABLE users
            ADD COLUMN IF NOT EXISTS display_name text,
            ADD COLUMN IF NOT EXISTS telegram_username text
        """
    )


def downgrade():
    op.execute(
        """
        ALTER TABLE users
            DROP COLUMN IF EXISTS telegram_username,
            DROP COLUMN IF EXISTS display_name
        """
    )
