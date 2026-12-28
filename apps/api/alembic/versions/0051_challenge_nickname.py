"""Optional, challenge-specific participant nickname."""

from alembic import op

revision = "0051"
down_revision = "0050"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE challenge_entries ADD COLUMN nickname varchar(32)")


def downgrade() -> None:
    op.execute("ALTER TABLE challenge_entries DROP COLUMN nickname")
