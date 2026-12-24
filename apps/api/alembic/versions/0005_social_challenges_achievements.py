"""Social graph: public cards, privacy zones, clubs, challenges, achievements.

Builds on ``0004``.  ``0001``-``0004`` are untouched.  Every table gets an
``eh_uuidv7()`` row default.  Owner-scoped parents carry ``UNIQUE (id, owner_id)``
so children can only reference rows of the same owner through composite foreign
keys; a cross-owner card, entry, survey or feedback message is impossible even
if the API layer is bypassed.  A card's club link references ``club_memberships``
``(club_id, member_id)``, so any member may share there but a non-member cannot.
``activities`` gains one nullable ``moving_time_sec`` column; elapsed
``duration_sec`` stays the dedup key.  Downgrade drops the new tables and that
column, leaving every pre-``0005`` row intact.
"""

from alembic import op

revision = "0005"
down_revision = "0004"


def upgrade() -> None:
    op.execute("""
        ALTER TABLE activities
            ADD COLUMN moving_time_sec double precision
            CHECK (moving_time_sec IS NULL OR moving_time_sec >= 0)
    """)
    op.execute("""
        CREATE TABLE privacy_zones (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 80),
            lat double precision NOT NULL CHECK (lat BETWEEN -90 AND 90),
            lon double precision NOT NULL CHECK (lon BETWEEN -180 AND 180),
            radius_m double precision NOT NULL CHECK (radius_m > 0),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id)
        )
    """)
    op.execute("""
        CREATE TABLE clubs (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
            name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
            timezone text NOT NULL CHECK (char_length(timezone) BETWEEN 1 AND 64),
            description text CHECK (description IS NULL OR char_length(description) <= 500),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id)
        )
    """)
    op.execute("""
        CREATE TABLE club_memberships (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL,
            club_id uuid NOT NULL,
            member_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'member')),
            joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            UNIQUE (club_id, member_id),
            FOREIGN KEY (club_id, owner_id)
                REFERENCES clubs (id, owner_id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE INDEX club_memberships_member ON club_memberships (member_id)
    """)
    op.execute("""
        CREATE TABLE challenges (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL,
            club_id uuid NOT NULL,
            slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
            name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
            description text CHECK (description IS NULL OR char_length(description) <= 1000),
            mode text NOT NULL CHECK (
                mode IN (
                    'moving_time', 'normalized_load', 'plan_adherence',
                    'mono_sport_distance'
                )
            ),
            sport_filter text CHECK (
                sport_filter IS NULL
                OR sport_filter IN ('running', 'cycling', 'swimming')
            ),
            indoor_allowed boolean NOT NULL DEFAULT true,
            target_value double precision NOT NULL CHECK (target_value > 0),
            require_device_file boolean NOT NULL DEFAULT false,
            reward_type text CHECK (
                reward_type IS NULL OR reward_type IN ('promo_code', 'certificate')
            ),
            reward_code_template text
                CHECK (reward_code_template IS NULL
                       OR char_length(reward_code_template) <= 120),
            draw_date timestamptz,
            starts_on date NOT NULL,
            ends_on date NOT NULL,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            FOREIGN KEY (club_id, owner_id)
                REFERENCES clubs (id, owner_id) ON DELETE CASCADE,
            CHECK (ends_on >= starts_on),
            CHECK (mode <> 'mono_sport_distance' OR sport_filter IS NOT NULL),
            CHECK (reward_type <> 'promo_code' OR reward_code_template IS NOT NULL)
        )
    """)
    op.execute("""
        CREATE TABLE public_activity_cards (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL,
            activity_id uuid NOT NULL,
            club_id uuid,
            caption text CHECK (caption IS NULL OR char_length(caption) <= 280),
            clipped_track jsonb NOT NULL DEFAULT '[]'::jsonb,
            published_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            UNIQUE (activity_id, owner_id),
            FOREIGN KEY (activity_id, owner_id)
                REFERENCES activities (id, owner_id) ON DELETE CASCADE,
            FOREIGN KEY (club_id, owner_id)
                REFERENCES club_memberships (club_id, member_id)
                ON DELETE SET NULL (club_id)
        )
    """)
    op.execute("""
        CREATE INDEX public_activity_cards_feed
            ON public_activity_cards (club_id, published_at DESC)
    """)
    op.execute("""
        CREATE INDEX public_activity_cards_owner
            ON public_activity_cards (owner_id, published_at DESC)
    """)
    op.execute("""
        CREATE TABLE challenge_entries (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL,
            challenge_id uuid NOT NULL,
            athlete_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            sponsor_consent boolean NOT NULL DEFAULT false,
            progress_value double precision NOT NULL DEFAULT 0 CHECK (progress_value >= 0),
            completed boolean NOT NULL DEFAULT false,
            unlocked_promo_code text,
            unlocked_certificate_id uuid,
            joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            UNIQUE (challenge_id, athlete_id),
            FOREIGN KEY (challenge_id, owner_id)
                REFERENCES challenges (id, owner_id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE INDEX challenge_entries_leaderboard
            ON challenge_entries (challenge_id, progress_value DESC)
    """)
    op.execute("""
        CREATE TABLE user_achievements (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            achievement_key text NOT NULL CHECK (achievement_key ~ '^[a-z0-9_]{3,64}$'),
            category text NOT NULL CHECK (
                category IN ('competition', 'milestone', 'smart_discipline')
            ),
            awarded_on date NOT NULL,
            details jsonb NOT NULL DEFAULT '{}'::jsonb,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            UNIQUE (owner_id, achievement_key, awarded_on)
        )
    """)
    op.execute("""
        CREATE TABLE post_workout_surveys (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL,
            activity_id uuid NOT NULL,
            rpe smallint NOT NULL CHECK (rpe BETWEEN 1 AND 10),
            feel smallint NOT NULL CHECK (feel BETWEEN 1 AND 5),
            pain_flag boolean NOT NULL DEFAULT false,
            note text CHECK (note IS NULL OR char_length(note) <= 500),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            UNIQUE (activity_id, owner_id),
            FOREIGN KEY (activity_id, owner_id)
                REFERENCES activities (id, owner_id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE TABLE workout_feedback_messages (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL,
            activity_id uuid NOT NULL,
            sender_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            FOREIGN KEY (activity_id, owner_id)
                REFERENCES activities (id, owner_id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE INDEX workout_feedback_activity
            ON workout_feedback_messages (activity_id, created_at)
    """)
    op.execute("""
        CREATE TABLE coach_showcase_entries (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            athlete_id uuid NOT NULL,
            coach_id uuid NOT NULL,
            headline text NOT NULL CHECK (char_length(headline) BETWEEN 1 AND 160),
            metric_label text NOT NULL CHECK (
                metric_label IN (
                    'plan_adherence_pct', 'challenge_completions', 'training_hours_12w'
                )
            ),
            anonymized boolean NOT NULL DEFAULT true,
            consent_showcase boolean NOT NULL DEFAULT false,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, athlete_id),
            UNIQUE (athlete_id, coach_id, metric_label),
            FOREIGN KEY (athlete_id, coach_id)
                REFERENCES coach_athlete_links (athlete_id, coach_id) ON DELETE CASCADE
        )
    """)


def downgrade() -> None:
    op.execute("DROP TABLE coach_showcase_entries")
    op.execute("DROP TABLE workout_feedback_messages")
    op.execute("DROP TABLE post_workout_surveys")
    op.execute("DROP TABLE user_achievements")
    op.execute("DROP TABLE challenge_entries")
    op.execute("DROP TABLE public_activity_cards")
    op.execute("DROP TABLE challenges")
    op.execute("DROP TABLE club_memberships")
    op.execute("DROP TABLE clubs")
    op.execute("DROP TABLE privacy_zones")
    op.execute("ALTER TABLE activities DROP COLUMN moving_time_sec")
