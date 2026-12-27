"""Opt-in community host. The account link is the only reference outside this schema."""

from alembic import op

revision = "0044"
down_revision = "0043"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE SCHEMA community")
    op.execute("""
        CREATE TABLE community.profiles (
            id uuid PRIMARY KEY,
            owner_id uuid UNIQUE NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
            alias varchar(32) NOT NULL,
            alias_key text UNIQUE NOT NULL
        )
    """)
    op.execute("""
        CREATE TABLE community.devices (
            id uuid PRIMARY KEY,
            label varchar(64) NOT NULL,
            profile_id uuid REFERENCES community.profiles(id) ON DELETE CASCADE,
            created_at timestamptz NOT NULL DEFAULT now(),
            peer_hash bytea,
            user_hash bytea UNIQUE,
            device_hash bytea UNIQUE,
            expires_at timestamptz,
            token_hash bytea UNIQUE,
            CHECK (
                (token_hash IS NULL AND expires_at IS NOT NULL AND device_hash IS NOT NULL
                 AND ((user_hash IS NULL) = (profile_id IS NOT NULL)))
                OR
                (token_hash IS NOT NULL AND expires_at IS NULL AND profile_id IS NOT NULL
                 AND user_hash IS NULL AND device_hash IS NULL)
            )
        )
    """)
    op.execute("CREATE INDEX community_devices_profile ON community.devices(profile_id)")
    op.execute("CREATE INDEX community_devices_peer ON community.devices(peer_hash)")
    op.execute("CREATE INDEX community_devices_expiry ON community.devices(expires_at)")
    op.execute("""
        CREATE TABLE community.clubs (
            id uuid PRIMARY KEY,
            name varchar(64) NOT NULL,
            name_key text UNIQUE NOT NULL,
            owner_id uuid REFERENCES community.profiles(id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        INSERT INTO community.clubs(id, name, name_key)
        VALUES (gen_random_uuid(), 'Endurance Hunters', 'endurance hunters')
    """)
    op.execute("""
        CREATE TABLE community.challenges (
            id uuid PRIMARY KEY,
            club_id uuid NOT NULL REFERENCES community.clubs(id) ON DELETE CASCADE,
            name varchar(96) NOT NULL,
            sport text NOT NULL CHECK (sport IN ('running', 'cycling', 'swimming')),
            starts_on date NOT NULL,
            ends_on date NOT NULL CHECK (ends_on >= starts_on),
            timezone varchar(64) NOT NULL,
            target_m integer NOT NULL CHECK (target_m > 0),
            UNIQUE (club_id, name, starts_on, sport)
        )
    """)
    op.execute("""
        CREATE TABLE community.entries (
            profile_id uuid NOT NULL REFERENCES community.profiles(id) ON DELETE CASCADE,
            challenge_id uuid NOT NULL REFERENCES community.challenges(id) ON DELETE CASCADE,
            PRIMARY KEY (profile_id, challenge_id)
        )
    """)
    op.execute("""
        CREATE TABLE community.contributions (
            profile_id uuid NOT NULL,
            challenge_id uuid NOT NULL,
            fingerprint varchar(64) NOT NULL,
            day date,
            distance_m integer CHECK (distance_m > 0),
            CHECK ((day IS NULL) = (distance_m IS NULL)),
            PRIMARY KEY (profile_id, challenge_id, fingerprint),
            FOREIGN KEY (profile_id, challenge_id)
                REFERENCES community.entries(profile_id, challenge_id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE INDEX community_totals ON community.contributions(challenge_id, profile_id)
            WHERE distance_m IS NOT NULL
    """)


def downgrade() -> None:
    for table in ("contributions", "entries", "challenges", "clubs", "devices", "profiles"):
        op.execute(f"DROP TABLE community.{table}")
    op.execute("DROP SCHEMA community")
