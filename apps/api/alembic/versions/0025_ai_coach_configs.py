"""Built-in AI coach provider configs and server-key daily token usage."""

from alembic import op

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        """
        CREATE TABLE ai_coach_configs (
            owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            provider varchar(32) NOT NULL,
            base_url varchar(512),
            model varchar(128) NOT NULL,
            encrypted_api_key bytea NOT NULL,
            key_hint varchar(16) NOT NULL,
            auth_mode varchar(24) NOT NULL DEFAULT 'api_key',
            updated_at timestamptz NOT NULL DEFAULT now()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE ai_coach_token_usage (
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            usage_date date NOT NULL,
            prompt_tokens integer NOT NULL DEFAULT 0,
            completion_tokens integer NOT NULL DEFAULT 0,
            total_tokens integer NOT NULL DEFAULT 0,
            requests_count integer NOT NULL DEFAULT 0,
            PRIMARY KEY (owner_id, usage_date)
        )
        """
    )


def downgrade():
    op.execute("DROP TABLE IF EXISTS ai_coach_token_usage")
    op.execute("DROP TABLE IF EXISTS ai_coach_configs")
