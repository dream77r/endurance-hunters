"""Add user_feedback table for in-app bug reports and feature ideas with screenshots."""

from __future__ import annotations

from alembic import op

revision = "0043"
down_revision = "0042"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS user_feedback (
            id uuid PRIMARY KEY,
            user_id uuid NULL REFERENCES users(id) ON DELETE SET NULL,
            kind varchar(16) NOT NULL,
            status varchar(24) NOT NULL DEFAULT 'new',
            message text NOT NULL,
            page_url varchar(500) NOT NULL DEFAULT '',
            user_agent varchar(300) NOT NULL DEFAULT '',
            viewport varchar(40) NOT NULL DEFAULT '',
            locale varchar(16) NOT NULL DEFAULT 'ru',
            contact_email varchar(255) NULL,
            screenshot_bytes bytea NULL,
            screenshot_mime varchar(32) NULL,
            admin_note text NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_user_feedback_status_created "
        "ON user_feedback (status, created_at DESC)"
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_user_feedback_created "
        "ON user_feedback (created_at DESC)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_user_feedback_created")
    op.execute("DROP INDEX IF EXISTS idx_user_feedback_status_created")
    op.execute("DROP TABLE IF EXISTS user_feedback")
