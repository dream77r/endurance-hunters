"""Accounts, scoped coach grants and time-partitioned samples (PostgreSQL 17)."""

from alembic import op

revision = "0001"
down_revision = None


def upgrade() -> None:
    op.execute("CREATE EXTENSION IF NOT EXISTS timescaledb")
    # RFC 9562: 48 bits of Unix milliseconds, v7 nibble, random payload.
    # gen_random_uuid() already sets the RFC variant in the lower 64 bits.
    op.execute("""
        CREATE FUNCTION eh_uuidv7() RETURNS uuid LANGUAGE sql VOLATILE AS $$
            SELECT (lpad(to_hex(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint),
                         12, '0') || '7' || substr(replace(gen_random_uuid()::text, '-', ''), 14)
                   )::uuid
        $$
    """)
    op.execute("""
        CREATE TABLE users (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            email text UNIQUE,
            password_hash text,
            telegram_subject text UNIQUE,
            CHECK ((email IS NOT NULL AND password_hash IS NOT NULL AND telegram_subject IS NULL)
                OR (email IS NULL AND password_hash IS NULL AND telegram_subject IS NOT NULL))
        )
    """)
    op.execute("""
        CREATE TABLE email_confirmations (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(), token_hash bytea UNIQUE NOT NULL,
            email text UNIQUE NOT NULL, expires_at timestamptz NOT NULL
        )
    """)
    op.execute("CREATE INDEX email_confirmation_expiry ON email_confirmations(expires_at)")
    op.execute("""
        CREATE TABLE auth_requests (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            kind text NOT NULL CHECK (kind IN ('register', 'login', 'telegram')),
            user_id uuid REFERENCES users(id) ON DELETE CASCADE,
            challenge bytea NOT NULL,
            expires_at timestamptz NOT NULL,
            CHECK ((kind = 'register') = (user_id IS NOT NULL))
        )
    """)
    op.execute("CREATE INDEX auth_request_expiry ON auth_requests(expires_at)")
    op.execute("""
        CREATE TABLE passkeys (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(), credential_id bytea UNIQUE NOT NULL,
            user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            public_key bytea NOT NULL, sign_count bigint NOT NULL CHECK (sign_count >= 0)
        )
    """)
    op.execute("""
        CREATE TABLE coach_athlete_links (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            athlete_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            coach_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role text NOT NULL CHECK (role IN ('head', 'swimming')),
            can_read_health boolean NOT NULL,
            UNIQUE (athlete_id, coach_id), CHECK (athlete_id <> coach_id)
        )
    """)
    op.execute("""
        CREATE TABLE activity_samples (
            activity_id uuid NOT NULL, sampled_at timestamptz NOT NULL,
            power_w real, heart_rate_bpm real, speed_mps real,
            PRIMARY KEY (activity_id, sampled_at)
        )
    """)
    op.execute("""
        CREATE TABLE health_samples (
            athlete_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            sampled_at timestamptz NOT NULL, hrv_ms real, resting_hr_bpm real,
            PRIMARY KEY (athlete_id, sampled_at)
        )
    """)
    for table in ("activity_samples", "health_samples"):
        op.execute(f"SELECT create_hypertable('{table}', by_range('sampled_at'))")


def downgrade() -> None:
    for table in (
        "health_samples",
        "activity_samples",
        "coach_athlete_links",
        "passkeys",
        "auth_requests",
        "email_confirmations",
        "users",
    ):
        op.execute(f"DROP TABLE {table}")
    op.execute("DROP FUNCTION eh_uuidv7()")
