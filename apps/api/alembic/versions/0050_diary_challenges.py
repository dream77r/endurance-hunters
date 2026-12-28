"""Local goals, club-compatible scoring and participant-owned daily marks."""

from alembic import op

revision = "0050"
down_revision = "0049"
branch_labels = None
depends_on = None

CLUB_MODES = (
    "'moving_time','normalized_load','plan_adherence','mono_sport_distance','mono_sport_elevation'"
)


def upgrade() -> None:
    op.execute(f"""
        ALTER TABLE challenges
            ALTER COLUMN club_id DROP NOT NULL,
            ADD CONSTRAINT challenge_owner FOREIGN KEY (owner_id)
                REFERENCES users(id) ON DELETE CASCADE,
            ADD COLUMN scope text NOT NULL DEFAULT 'club'
                CHECK (scope IN ('personal','group','club')),
            ADD COLUMN scoring text NOT NULL DEFAULT 'individual'
                CHECK (scoring IN ('individual','team')),
            ADD COLUMN timezone text,
            ADD COLUMN daily_target double precision CHECK (daily_target > 0),
            DROP CONSTRAINT challenges_mode_check,
            ADD CONSTRAINT challenges_mode_check CHECK (
                mode IN ({CLUB_MODES},'workouts') OR
                (scope <> 'club' AND mode IN ('steps','step_days','sleep','habit'))
            ),
            ADD CONSTRAINT challenge_scope_club CHECK ((scope = 'club') = (club_id IS NOT NULL)),
            ADD CONSTRAINT challenge_scoring CHECK (
                scoring = 'individual' OR (scope <> 'personal' AND mode <> 'plan_adherence')
            ),
            ADD CONSTRAINT challenge_prize CHECK (
                reward_type IS NULL OR (scope = 'club' AND scoring = 'individual')
            ),
            ADD CONSTRAINT challenge_threshold CHECK (
                (mode IN ('sleep','step_days')) = (daily_target IS NOT NULL)
                AND (mode <> 'sleep' OR daily_target <= 1440)
            )
    """)
    op.execute("""
        UPDATE challenges c SET timezone = clubs.timezone FROM clubs WHERE clubs.id = c.club_id
    """)
    op.execute("ALTER TABLE challenges ALTER COLUMN timezone SET NOT NULL")
    op.execute("CREATE INDEX challenges_owner ON challenges (owner_id)")
    op.execute("CREATE INDEX challenge_entries_athlete ON challenge_entries (athlete_id)")
    op.execute("""
        CREATE TABLE challenge_marks (
            challenge_id uuid NOT NULL,
            athlete_id uuid NOT NULL,
            day date NOT NULL,
            value double precision NOT NULL CHECK (value BETWEEN 0 AND 10000000),
            PRIMARY KEY (challenge_id, athlete_id, day),
            FOREIGN KEY (challenge_id, athlete_id)
                REFERENCES challenge_entries (challenge_id, athlete_id) ON DELETE CASCADE
        )
    """)


def downgrade() -> None:
    # Refuse to drop local data or silently reinterpret team scores as individual.
    op.execute("""
        DO $$ BEGIN
            IF EXISTS (SELECT 1 FROM challenges c JOIN clubs b ON b.id = c.club_id
                       WHERE c.scoring <> 'individual' OR c.timezone <> b.timezone) THEN
                RAISE EXCEPTION 'Club scoring or timezone requires schema 0050';
            END IF;
        END $$
    """)
    op.execute(f"""
        ALTER TABLE challenges
            ALTER COLUMN club_id SET NOT NULL,
            DROP CONSTRAINT challenges_mode_check,
            ADD CONSTRAINT challenges_mode_check CHECK (mode IN ({CLUB_MODES})),
            DROP CONSTRAINT challenge_owner,
            DROP COLUMN scope, DROP COLUMN scoring, DROP COLUMN timezone, DROP COLUMN daily_target
    """)
    op.execute("DROP TABLE challenge_marks")
    op.execute("DROP INDEX challenge_entries_athlete")
    op.execute("DROP INDEX challenges_owner")
