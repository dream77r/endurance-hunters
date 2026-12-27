"""Local links, approved activity references and durable withdrawal queue."""

from alembic import op

revision = "0045"
down_revision = "0044"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE community_links (
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            server text NOT NULL,
            secret bytea NOT NULL,
            expires_at timestamptz,
            profile_id uuid,
            alias text,
            rules jsonb NOT NULL DEFAULT '{}',
            PRIMARY KEY (owner_id, server),
            CHECK ((profile_id IS NULL) = (expires_at IS NOT NULL))
        )
    """)
    # A missing activity must still be withdrawn. Never cascade from activities.
    op.execute("""
        CREATE TABLE community_outbox (
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            server text NOT NULL,
            profile_id uuid NOT NULL,
            challenge_id uuid NOT NULL,
            fingerprint varchar(64) NOT NULL,
            activity_id uuid,
            timezone text,
            approved_digest varchar(64),
            status text NOT NULL CHECK (status IN
                ('queued', 'sent', 'withdrawing', 'withdrawn', 'rejected')),
            check_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (owner_id, server, profile_id, challenge_id, fingerprint)
        )
    """)
    op.execute("""
        CREATE INDEX community_outbox_due ON community_outbox(server, check_at)
        WHERE status IN ('queued', 'sent', 'withdrawing')
    """)


def downgrade() -> None:
    op.drop_table("community_outbox")
    op.drop_table("community_links")
