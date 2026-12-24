"""Schedule frequent Garmin activity polling separately from full wellness refresh."""

import sqlalchemy as sa

from alembic import op

revision = "0036"
down_revision = "0035"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "garmin_keys",
        sa.Column("next_activity_sync", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column("garmin_keys", sa.Column("activity_synced_through", sa.Date(), nullable=True))
    op.add_column("garmin_keys", sa.Column("full_synced_through", sa.Date(), nullable=True))
    op.add_column(
        "garmin_keys",
        sa.Column("rate_limited_until", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "garmin_keys",
        sa.Column("key_version", sa.BigInteger(), nullable=False, server_default="0"),
    )
    op.execute("""
        UPDATE garmin_keys
        SET next_activity_sync = now(),
            activity_synced_through = COALESCE(
                activity_synced_through,
                (now() AT TIME ZONE timezone)::date - 1
            ),
            full_synced_through = COALESCE(
                full_synced_through,
                (now() AT TIME ZONE timezone)::date - 1
            ),
            detailed_day = COALESCE(
                detailed_day,
                (now() AT TIME ZONE timezone)::date - 2
            )
        WHERE auto_sync
    """)


def downgrade():
    op.drop_column("garmin_keys", "key_version")
    op.drop_column("garmin_keys", "rate_limited_until")
    op.drop_column("garmin_keys", "full_synced_through")
    op.drop_column("garmin_keys", "activity_synced_through")
    op.drop_column("garmin_keys", "next_activity_sync")
