"""Cloud v0.2 early-access waitlist storage."""

from alembic import op

revision = "0020"
down_revision = "0019"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE cloud_waitlist (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            email text NOT NULL UNIQUE,
            role text NOT NULL CHECK (role IN ('athlete', 'coach')),
            locale text NOT NULL DEFAULT 'en' CHECK (locale IN ('ru', 'en')),
            note text CHECK (note IS NULL OR char_length(note) <= 280),
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now()
        )
    """)


def downgrade():
    op.drop_table("cloud_waitlist")
