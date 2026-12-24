"""Store an Intervals.icu OAuth token or API key plus the athlete ID."""

import sqlalchemy as sa

from alembic import op

revision = "0035"
down_revision = "0034"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column(
        "intervals_configs",
        sa.Column("athlete_id", sa.String(length=64), nullable=True),
    )
    op.add_column(
        "intervals_configs",
        sa.Column("encrypted_oauth_token", sa.LargeBinary(), nullable=True),
    )
    op.add_column(
        "intervals_configs",
        sa.Column(
            "auth_mode",
            sa.String(length=16),
            nullable=False,
            server_default="api_key",
        ),
    )
    op.alter_column(
        "intervals_configs", "encrypted_api_key", existing_type=sa.LargeBinary(), nullable=True
    )
    op.alter_column(
        "intervals_configs", "key_hint", existing_type=sa.String(length=16), nullable=True
    )


def downgrade():
    op.execute(
        "UPDATE intervals_configs SET encrypted_api_key = "
        "COALESCE(encrypted_api_key, decode('', 'hex')), "
        "key_hint = COALESCE(key_hint, '')"
    )
    op.alter_column(
        "intervals_configs", "key_hint", existing_type=sa.String(length=16), nullable=False
    )
    op.alter_column(
        "intervals_configs", "encrypted_api_key", existing_type=sa.LargeBinary(), nullable=False
    )
    op.drop_column("intervals_configs", "auth_mode")
    op.drop_column("intervals_configs", "encrypted_oauth_token")
    op.drop_column("intervals_configs", "athlete_id")
