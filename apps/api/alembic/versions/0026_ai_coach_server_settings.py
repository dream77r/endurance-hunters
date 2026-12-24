"""Singleton server-wide AI coach settings managed via admin panel."""

from alembic import op

revision = "0026"
down_revision = "0025"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        """
        CREATE TABLE ai_coach_server_settings (
            id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
            enabled boolean NOT NULL DEFAULT true,
            provider varchar(32) NOT NULL,
            base_url varchar(512),
            model varchar(128) NOT NULL,
            encrypted_api_key bytea NOT NULL,
            key_hint varchar(16) NOT NULL,
            daily_token_limit integer NOT NULL DEFAULT 50000,
            updated_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )


def downgrade():
    op.execute("DROP TABLE IF EXISTS ai_coach_server_settings")
