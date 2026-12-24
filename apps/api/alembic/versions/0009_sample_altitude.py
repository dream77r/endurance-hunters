"""Keep measured elevation with the sample on the same clock."""

import sqlalchemy as sa

from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("activity_samples", sa.Column("altitude_m", sa.Double(), nullable=True))


def downgrade() -> None:
    op.drop_column("activity_samples", "altitude_m")
