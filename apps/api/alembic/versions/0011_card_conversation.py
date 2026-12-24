"""Authenticated club-card photos, reactions and comments."""

from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE card_photos (
            card_id uuid PRIMARY KEY REFERENCES public_activity_cards(id) ON DELETE CASCADE,
            jpeg bytea NOT NULL CHECK (octet_length(jpeg) BETWEEN 1 AND 2097152)
        )
    """)
    op.execute("""
        CREATE TABLE card_reactions (
            card_id uuid REFERENCES public_activity_cards(id) ON DELETE CASCADE,
            actor_id uuid REFERENCES users(id) ON DELETE CASCADE,
            PRIMARY KEY(card_id, actor_id)
        )
    """)
    op.execute("""
        CREATE TABLE card_comments (
            card_id uuid REFERENCES public_activity_cards(id) ON DELETE CASCADE,
            actor_id uuid REFERENCES users(id) ON DELETE CASCADE,
            id uuid NOT NULL,
            body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 500),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            PRIMARY KEY(card_id, actor_id, id)
        )
    """)
    op.execute("CREATE INDEX card_comments_recent ON card_comments(card_id, created_at DESC, id)")


def downgrade() -> None:
    op.drop_table("card_comments")
    op.drop_table("card_reactions")
    op.drop_table("card_photos")
