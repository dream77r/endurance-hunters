"""Distinct active-day scoring with optional levels and one-time digital awards.

The existing ``workouts`` mode counts recordings, so two sessions on one local
date count twice.  ``active_days`` is a separate, deliberately small mode that
counts canonical local dates.  Levels and awards are separate tables so old
challenges keep their exact behaviour and payloads.
"""

from alembic import op

revision = "0053"
down_revision = "0052"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE challenges DROP CONSTRAINT challenges_mode_check")
    op.execute("""
        ALTER TABLE challenges
            ADD CONSTRAINT challenges_mode_check CHECK (
                mode IN (
                    'moving_time', 'normalized_load', 'plan_adherence',
                    'mono_sport_distance', 'mono_sport_elevation',
                    'workouts', 'active_days'
                )
                OR (
                    scope <> 'club'
                    AND mode IN ('steps', 'step_days', 'sleep', 'habit')
                )
            )
    """)
    op.execute("""
        CREATE TABLE challenge_levels (
            challenge_id uuid NOT NULL,
            owner_id uuid NOT NULL,
            days integer NOT NULL CHECK (days BETWEEN 1 AND 3660),
            PRIMARY KEY (challenge_id, days),
            FOREIGN KEY (challenge_id, owner_id)
                REFERENCES challenges (id, owner_id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE TABLE challenge_awards (
            challenge_id uuid NOT NULL,
            owner_id uuid NOT NULL,
            athlete_id uuid NOT NULL,
            days integer NOT NULL,
            awarded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            PRIMARY KEY (challenge_id, athlete_id, days),
            FOREIGN KEY (challenge_id, athlete_id)
                REFERENCES challenge_entries (challenge_id, athlete_id) ON DELETE CASCADE,
            FOREIGN KEY (challenge_id, days)
                REFERENCES challenge_levels (challenge_id, days) ON DELETE CASCADE,
            FOREIGN KEY (challenge_id, owner_id)
                REFERENCES challenges (id, owner_id) ON DELETE CASCADE
        )
    """)
    op.execute("CREATE INDEX challenge_awards_athlete ON challenge_awards (athlete_id)")


def downgrade() -> None:
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM challenges WHERE mode = 'active_days') THEN
                RAISE EXCEPTION 'Active-days challenges require schema 0053';
            END IF;
        END $$
    """)
    op.execute("DROP TABLE challenge_awards")
    op.execute("DROP TABLE challenge_levels")
    op.execute("ALTER TABLE challenges DROP CONSTRAINT challenges_mode_check")
    op.execute("""
        ALTER TABLE challenges
            ADD CONSTRAINT challenges_mode_check CHECK (
                mode IN (
                    'moving_time', 'normalized_load', 'plan_adherence',
                    'mono_sport_distance', 'mono_sport_elevation', 'workouts'
                )
                OR (
                    scope <> 'club'
                    AND mode IN ('steps', 'step_days', 'sleep', 'habit')
                )
            )
    """)
