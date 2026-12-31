"""Unified achievement progression: stable awards, points and quiet settings.

Legacy ``user_achievements`` rows are preserved untouched. New columns are
nullable or carry neutral defaults; the service reconciles legacy duplicates
explicitly and never deletes historical medals. Downgrade removes only the new
columns and tables, leaving every pre-``0055`` row and award intact.
"""

from alembic import op

revision = "0055"
down_revision = "0054"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE user_achievements
            DROP CONSTRAINT IF EXISTS user_achievements_achievement_key_check,
            DROP CONSTRAINT IF EXISTS user_achievements_category_check
    """)
    op.execute("""
        ALTER TABLE user_achievements
            ADD CONSTRAINT user_achievements_achievement_key_check
                CHECK (achievement_key ~ '^[a-z0-9_.]{3,64}$'),
            ADD CONSTRAINT user_achievements_category_check
                CHECK (category IN (
                    'competition', 'milestone', 'smart_discipline',
                    'regular', 'seasonal', 'legacy'
                ))
    """)
    op.execute("""
        ALTER TABLE user_achievements
            ADD COLUMN occurrence_id text,
            ADD COLUMN points integer NOT NULL DEFAULT 0 CHECK (points >= 0),
            ADD COLUMN kind text NOT NULL DEFAULT 'legacy'
                CHECK (kind IN ('legacy', 'regular', 'one_time', 'seasonal')),
            ADD COLUMN source text NOT NULL DEFAULT 'legacy'
                CHECK (source IN ('legacy', 'live', 'backfill', 'migration')),
            ADD COLUMN updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    """)
    op.execute("""
        CREATE UNIQUE INDEX user_achievements_owner_occurrence
            ON user_achievements (owner_id, occurrence_id)
            WHERE occurrence_id IS NOT NULL
    """)
    op.execute("""
        CREATE INDEX user_achievements_owner_key
            ON user_achievements (owner_id, achievement_key)
    """)
    op.execute("""
        CREATE TABLE achievement_settings (
            owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            weekly_target_days smallint NOT NULL DEFAULT 2
                CHECK (weekly_target_days BETWEEN 2 AND 5),
            telegram_opt_in boolean NOT NULL DEFAULT false,
            in_app_enabled boolean NOT NULL DEFAULT true,
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
        )
    """)
    op.execute("""
        CREATE TABLE achievement_rest_days (
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            local_date date NOT NULL,
            confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            PRIMARY KEY (owner_id, local_date)
        )
    """)
    op.execute("""
        CREATE TABLE achievement_notifications (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            moment_key text NOT NULL,
            payload jsonb NOT NULL DEFAULT '{}'::jsonb,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            read_at timestamptz,
            UNIQUE (owner_id, moment_key),
            UNIQUE (id, owner_id)
        )
    """)
    op.execute("""
        CREATE INDEX achievement_notifications_owner_created
            ON achievement_notifications (owner_id, created_at DESC)
    """)


def downgrade() -> None:
    op.execute("DROP TABLE achievement_notifications")
    op.execute("DROP TABLE achievement_rest_days")
    op.execute("DROP TABLE achievement_settings")
    op.execute("DROP INDEX user_achievements_owner_key")
    op.execute("DROP INDEX user_achievements_owner_occurrence")
    op.execute("""
        ALTER TABLE user_achievements
            DROP CONSTRAINT IF EXISTS user_achievements_achievement_key_check,
            DROP CONSTRAINT IF EXISTS user_achievements_category_check
    """)
    op.execute("""
        DO $$
        BEGIN
            IF NOT EXISTS (
                SELECT 1 FROM user_achievements
                WHERE achievement_key !~ '^[a-z0-9_]{3,64}$'
            ) THEN
                ALTER TABLE user_achievements
                    ADD CONSTRAINT user_achievements_achievement_key_check
                    CHECK (achievement_key ~ '^[a-z0-9_]{3,64}$');
            END IF;
            IF NOT EXISTS (
                SELECT 1 FROM user_achievements
                WHERE category NOT IN ('competition', 'milestone', 'smart_discipline')
            ) THEN
                ALTER TABLE user_achievements
                    ADD CONSTRAINT user_achievements_category_check
                    CHECK (category IN ('competition', 'milestone', 'smart_discipline'));
            END IF;
        END $$
    """)
    op.execute("""
        ALTER TABLE user_achievements
            DROP COLUMN updated_at,
            DROP COLUMN source,
            DROP COLUMN kind,
            DROP COLUMN points,
            DROP COLUMN occurrence_id
    """)
