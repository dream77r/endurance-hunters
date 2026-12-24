"""Per-athlete scoped API tokens for coaches and athlete-owned AI proposals."""

from alembic import op

revision = "0024"
down_revision = "0023"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        "ALTER TABLE api_tokens "
        "ADD COLUMN subject_athlete_id uuid REFERENCES users(id) ON DELETE CASCADE"
    )
    # A coach's scoped token can create a proposal owned by the linked athlete.
    op.execute(
        "ALTER TABLE ai_plan_proposals "
        "DROP CONSTRAINT ai_plan_proposals_token_id_owner_id_fkey"
    )
    op.execute(
        "ALTER TABLE ai_plan_proposals ADD CONSTRAINT ai_plan_proposals_token_fk "
        "FOREIGN KEY (token_id) REFERENCES api_tokens(id) "
        "ON DELETE SET NULL (token_id)"
    )


def downgrade():
    # Preserve only proposals whose token belongs to the same owner before the
    # composite foreign key is restored.
    op.execute(
        "UPDATE ai_plan_proposals p SET token_id = NULL "
        "WHERE token_id IS NOT NULL AND EXISTS ("
        "SELECT 1 FROM api_tokens t "
        "WHERE t.id = p.token_id AND t.owner_id <> p.owner_id"
        ")"
    )
    op.execute("ALTER TABLE ai_plan_proposals DROP CONSTRAINT ai_plan_proposals_token_fk")
    op.execute(
        "ALTER TABLE ai_plan_proposals "
        "ADD CONSTRAINT ai_plan_proposals_token_id_owner_id_fkey "
        "FOREIGN KEY (token_id, owner_id) REFERENCES api_tokens(id, owner_id) "
        "ON DELETE SET NULL (token_id)"
    )
    op.execute("ALTER TABLE api_tokens DROP COLUMN subject_athlete_id")
