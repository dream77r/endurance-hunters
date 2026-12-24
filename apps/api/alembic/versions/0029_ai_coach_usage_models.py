"""Track AI coach token and request usage per model, provider, and key mode."""

from alembic import op

revision = "0029"
down_revision = "0028"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        """
        CREATE TABLE ai_coach_model_usage (
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            usage_date date NOT NULL,
            provider varchar(32) NOT NULL,
            model varchar(128) NOT NULL,
            using_server_key boolean NOT NULL DEFAULT true,
            prompt_tokens integer NOT NULL DEFAULT 0,
            completion_tokens integer NOT NULL DEFAULT 0,
            total_tokens integer NOT NULL DEFAULT 0,
            requests_count integer NOT NULL DEFAULT 0,
            PRIMARY KEY (owner_id, usage_date, provider, model, using_server_key)
        )
        """
    )
    op.execute(
        "CREATE INDEX idx_ai_coach_model_usage_date "
        "ON ai_coach_model_usage (usage_date DESC)"
    )


def downgrade():
    op.execute("DROP TABLE IF EXISTS ai_coach_model_usage")
