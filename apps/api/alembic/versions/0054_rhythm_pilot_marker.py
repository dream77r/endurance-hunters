"""Explicit seasonal pilot marker, distinct from custom active-days challenges."""

from alembic import op

revision = "0054"
down_revision = "0053"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        ALTER TABLE challenges
            ADD COLUMN pilot_key text
                CHECK (pilot_key IS NULL OR pilot_key ~ '^[a-z0-9_]{2,64}$')
    """)
    # Backfill only an unambiguous, exact existing pilot; never pick a
    # lookalike or create a duplicate when several candidates match.
    op.execute("""
        DO $$
        DECLARE
            candidate uuid;
            candidate_count integer;
        BEGIN
            IF NOT EXISTS (SELECT 1 FROM challenges WHERE pilot_key = 'ritm_2027') THEN
                SELECT count(*), (array_agg(c.id ORDER BY c.created_at, c.id))[1]
                INTO candidate_count, candidate
                FROM challenges c
                WHERE c.pilot_key IS NULL
                  AND c.mode = 'active_days'
                  AND c.scoring = 'individual'
                  AND c.scope = 'group'
                  AND c.club_id IS NULL
                  AND c.target_value = 7
                  AND c.starts_on = DATE '2027-01-01'
                  AND c.ends_on = DATE '2027-01-10'
                  AND c.name IN ('Войти в ритм', 'Find your rhythm')
                  AND c.sport_filter IS NULL
                  AND c.indoor_allowed = true
                  AND c.require_device_file = false
                  AND c.reward_type IS NULL
                  AND (
                      SELECT array_agg(l.days ORDER BY l.days)
                      FROM challenge_levels l
                      WHERE l.challenge_id = c.id
                  ) = ARRAY[3, 5, 7];
                IF candidate_count = 1 THEN
                    UPDATE challenges SET pilot_key = 'ritm_2027' WHERE id = candidate;
                ELSIF candidate_count > 1 THEN
                    RAISE NOTICE 'Seasonal pilot backfill skipped: ambiguous candidates';
                END IF;
            END IF;
        END $$
    """)
    op.execute("""
        CREATE UNIQUE INDEX challenges_pilot_key_unique
            ON challenges (pilot_key) WHERE pilot_key IS NOT NULL
    """)


def downgrade() -> None:
    op.execute("DROP INDEX challenges_pilot_key_unique")
    op.execute("ALTER TABLE challenges DROP COLUMN pilot_key")
