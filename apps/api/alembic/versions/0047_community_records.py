"""Official segments and consent-bound record deliveries. No raw diary replication."""

from alembic import op

revision = "0047"
down_revision = "0046"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE community.pairing_limits (
            peer bytea PRIMARY KEY,
            expires_at timestamptz NOT NULL,
            requests integer NOT NULL
        )
    """)
    op.execute("CREATE INDEX pairing_expiry ON community.pairing_limits(expires_at)")
    op.execute("ALTER TABLE community_links ADD COLUMN courses jsonb NOT NULL DEFAULT '{}'")
    op.execute("ALTER TABLE community_links ADD COLUMN efforts jsonb NOT NULL DEFAULT '{}'")
    op.execute("""
        ALTER TABLE community_outbox
          ADD COLUMN kind text NOT NULL DEFAULT 'distance'
              CHECK (kind IN ('distance','segment','club_stats','global_stats')),
          ADD COLUMN segment jsonb,
          ADD COLUMN proof bytea,
          DROP CONSTRAINT community_outbox_pkey,
          ADD PRIMARY KEY (owner_id,server,profile_id,challenge_id,fingerprint,kind)
    """)
    op.execute("""
        CREATE TABLE community.segments (
            id uuid PRIMARY KEY,
            name text NOT NULL,
            sport text NOT NULL CHECK (sport IN ('running','cycling')),
            route jsonb NOT NULL,
            distance_m integer NOT NULL CHECK (distance_m BETWEEN 200 AND 50000),
            UNIQUE (sport,name)
        )
    """)
    op.execute("""
        CREATE TABLE community.attempts (
            id uuid PRIMARY KEY,
            segment_id uuid NOT NULL REFERENCES community.segments(id) ON DELETE CASCADE,
            profile_id uuid NOT NULL REFERENCES community.profiles(id) ON DELETE CASCADE,
            fingerprint varchar(64) NOT NULL,
            status text NOT NULL CHECK (status IN ('pending','approved','rejected','withdrawn')),
            category text CHECK (category IN ('open','men','women')),
            created_at timestamptz NOT NULL DEFAULT now(),
            day date,
            elapsed_ms integer CHECK (elapsed_ms > 0),
            track jsonb,
            evidence text,
            trace_key bytea,
            request_key bytea,
            reason text,
            reviewed_by uuid REFERENCES community.profiles(id) ON DELETE SET NULL,
            reviewed_at timestamptz,
            UNIQUE (segment_id,profile_id,fingerprint),
            CHECK (profile_id <> reviewed_by),
            CHECK ((status = 'pending') = (track IS NOT NULL AND evidence IS NOT NULL)),
            CHECK (status = 'withdrawn' OR
                   (category IS NOT NULL AND day IS NOT NULL AND elapsed_ms IS NOT NULL))
        )
    """)
    op.execute("""
        CREATE UNIQUE INDEX community_active_trace
        ON community.attempts (segment_id,trace_key) WHERE status IN ('pending','approved')
    """)
    op.execute("""
        CREATE INDEX community_attempts_athlete ON community.attempts(profile_id,status)
    """)


def downgrade() -> None:
    op.execute("ALTER TABLE community_links DROP COLUMN efforts")
    op.execute("DROP TABLE community.pairing_limits")
    op.execute("ALTER TABLE community_links DROP COLUMN courses")
    op.execute("DROP TABLE community.attempts")
    op.execute("DROP TABLE community.segments")
    op.execute("DELETE FROM community_outbox WHERE kind<>'distance'")
    op.execute("""
        ALTER TABLE community_outbox DROP CONSTRAINT community_outbox_pkey,
          DROP COLUMN kind, DROP COLUMN segment, DROP COLUMN proof,
          ADD PRIMARY KEY (owner_id,server,profile_id,challenge_id,fingerprint)
    """)
