"""Personal workout templates and retry-safe calendar insertions."""

from alembic import op

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE calendar_templates (
            owner_id uuid REFERENCES users ON DELETE CASCADE,
            id uuid DEFAULT eh_uuidv7(), name text NOT NULL, sport text NOT NULL, dsl text NOT NULL,
            PRIMARY KEY(owner_id, id)
        )
    """)
    op.execute("""
        CREATE TABLE calendar_insertions (
            owner_id uuid NOT NULL, plan_id uuid NOT NULL,
            actor_id uuid REFERENCES users ON DELETE CASCADE, request_id uuid NOT NULL,
            digest text NOT NULL, inserted jsonb NOT NULL, undone boolean NOT NULL DEFAULT false,
            PRIMARY KEY(owner_id, plan_id, actor_id, request_id),
            FOREIGN KEY(plan_id, owner_id) REFERENCES macro_cycles(id, owner_id) ON DELETE CASCADE
        )
    """)


def downgrade() -> None:
    op.drop_table("calendar_insertions")
    op.drop_table("calendar_templates")
