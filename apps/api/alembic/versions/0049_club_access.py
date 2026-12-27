"""Club admission policies. Existing clubs retain their public access."""

from alembic import op

revision = "0049"
down_revision = "0048"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE community.clubs ADD COLUMN access text NOT NULL DEFAULT 'open'
            CHECK (access IN ('open', 'approval', 'invite'))
    """)
    op.execute("""
        CREATE TABLE community.join_requests (
            id uuid PRIMARY KEY,
            club_id uuid NOT NULL REFERENCES community.clubs ON DELETE CASCADE,
            profile_id uuid NOT NULL REFERENCES community.profiles ON DELETE CASCADE,
            UNIQUE (club_id, profile_id)
        )
    """)
    op.execute("""
        CREATE TABLE community.club_invites (
            club_id uuid PRIMARY KEY REFERENCES community.clubs ON DELETE CASCADE,
            code_hash bytea UNIQUE NOT NULL,
            expires_at timestamptz NOT NULL
        )
    """)
    op.execute("""
        ALTER TABLE community.entries ADD COLUMN active boolean NOT NULL DEFAULT true
    """)


def downgrade() -> None:
    # Older versions would publish restricted clubs and their challenges.
    op.execute("""
        DO $$ BEGIN
          IF EXISTS (SELECT 1 FROM community.clubs WHERE access <> 'open') THEN
            RAISE EXCEPTION 'Restricted clubs require community schema 0049';
          END IF;
        END $$
    """)
    op.execute("ALTER TABLE community.entries DROP COLUMN active")
    op.execute("DROP TABLE community.club_invites")
    op.execute("DROP TABLE community.join_requests")
    op.execute("ALTER TABLE community.clubs DROP COLUMN access")
