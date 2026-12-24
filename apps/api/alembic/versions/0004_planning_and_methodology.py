"""Planning cycles, threshold versions, plan snapshots and extended coach roles.

Builds on ``0003``.  ``0001``-``0003`` are untouched.  Every owner-scoped table
has a composite unique key ``(id, owner_id)`` so child rows can only reference
parents of the same athlete inside PostgreSQL.  Cycles, blocks, planned
workouts and revision snapshots use ``eh_uuidv7()`` as the row default.
"""

from alembic import op

revision = "0004"
down_revision = "0003"

LEGACY_ROLES = "('head', 'swimming')"
EXTENDED_ROLES = "('head', 'swimming', 'running', 'cycling', 'strength', 'assistant')"


def upgrade() -> None:
    op.execute("""
        CREATE TABLE macro_cycles (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
            goal text NOT NULL CHECK (goal IN ('endurance', 'speed', 'strength_power')),
            experience text NOT NULL CHECK (
                experience IN ('beginner_lt_1y', 'amateur_1_3y', 'experienced_5y_plus')
            ),
            season_structure text NOT NULL CHECK (
                season_structure IN ('linear', 'block', 'reverse', 'pyramid')
            ),
            intensity_distribution text NOT NULL CHECK (
                intensity_distribution IN (
                    'polarized_80_20', 'pyramidal', 'sweet_spot', 'norwegian_threshold'
                )
            ),
            workout_focus text NOT NULL CHECK (
                workout_focus IN ('endurance', 'speed', 'strength_power')
            ),
            start_date date NOT NULL,
            end_date date NOT NULL,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            CHECK (end_date >= start_date)
        )
    """)
    op.execute("""
        CREATE TABLE meso_blocks (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            plan_id uuid NOT NULL,
            position integer NOT NULL CHECK (position >= 0),
            name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
            focus text NOT NULL CHECK (focus IN ('base', 'build', 'peak', 'taper')),
            start_date date NOT NULL,
            end_date date NOT NULL,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            UNIQUE (plan_id, position),
            FOREIGN KEY (plan_id, owner_id)
                REFERENCES macro_cycles (id, owner_id) ON DELETE CASCADE,
            CHECK (end_date >= start_date)
        )
    """)
    op.execute("""
        CREATE TABLE planned_workouts (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            plan_id uuid NOT NULL,
            meso_block_id uuid,
            scheduled_date date NOT NULL,
            sport text NOT NULL CHECK (sport IN ('running', 'cycling', 'swimming', 'strength')),
            name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
            workout_dsl text NOT NULL CHECK (char_length(workout_dsl) BETWEEN 1 AND 4000),
            duration_sec double precision CHECK (duration_sec IS NULL OR duration_sec >= 0),
            distance_m double precision CHECK (distance_m IS NULL OR distance_m >= 0),
            target_power_watts double precision
                CHECK (target_power_watts IS NULL OR target_power_watts > 0),
            target_pace_sec_km double precision
                CHECK (target_pace_sec_km IS NULL OR target_pace_sec_km > 0),
            target_hr_bpm double precision
                CHECK (target_hr_bpm IS NULL OR target_hr_bpm > 0),
            status text NOT NULL DEFAULT 'planned' CHECK (
                status IN ('planned', 'completed', 'skipped')
            ),
            load_override_reason text
                CHECK (load_override_reason IS NULL OR char_length(load_override_reason) <= 280),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            FOREIGN KEY (plan_id, owner_id)
                REFERENCES macro_cycles (id, owner_id) ON DELETE CASCADE,
            FOREIGN KEY (meso_block_id, owner_id)
                REFERENCES meso_blocks (id, owner_id) ON DELETE SET NULL (meso_block_id)
        )
    """)
    op.execute("""
        CREATE INDEX planned_workouts_owner_date
            ON planned_workouts (owner_id, scheduled_date)
    """)
    op.execute("""
        CREATE INDEX planned_workouts_plan_date
            ON planned_workouts (plan_id, scheduled_date)
    """)
    op.execute("""
        CREATE TABLE threshold_versions (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            metric text NOT NULL CHECK (
                metric IN (
                    'ftp_watts', 'threshold_hr_bpm', 'css_mps', 'threshold_pace_sec_km'
                )
            ),
            value double precision NOT NULL CHECK (value > 0),
            effective_from date NOT NULL,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            UNIQUE (owner_id, metric, effective_from)
        )
    """)
    op.execute("""
        CREATE TABLE plan_revision_snapshots (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            plan_id uuid NOT NULL,
            operation text NOT NULL CHECK (
                operation IN ('apply_shift', 'undo', 'manual')
            ),
            payload jsonb NOT NULL,
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            FOREIGN KEY (plan_id, owner_id)
                REFERENCES macro_cycles (id, owner_id) ON DELETE CASCADE
        )
    """)
    op.execute("""
        CREATE INDEX plan_revision_snapshots_plan
            ON plan_revision_snapshots (owner_id, plan_id, created_at DESC)
    """)
    op.execute(
        "ALTER TABLE coach_athlete_links "
        "DROP CONSTRAINT coach_athlete_links_role_check"
    )
    op.execute(
        "ALTER TABLE coach_athlete_links ADD CONSTRAINT coach_athlete_links_role_check "
        f"CHECK (role IN {EXTENDED_ROLES})"
    )


def downgrade() -> None:
    # Roles that did not exist in 0001 have no legacy equivalent; drop them so the
    # narrower constraint can be restored without losing legacy grants.
    op.execute(
        "DELETE FROM coach_athlete_links WHERE role NOT IN ('head', 'swimming')"
    )
    op.execute(
        "ALTER TABLE coach_athlete_links "
        "DROP CONSTRAINT coach_athlete_links_role_check"
    )
    op.execute(
        "ALTER TABLE coach_athlete_links ADD CONSTRAINT coach_athlete_links_role_check "
        f"CHECK (role IN {LEGACY_ROLES})"
    )
    op.execute("DROP TABLE plan_revision_snapshots")
    op.execute("DROP TABLE threshold_versions")
    op.execute("DROP TABLE planned_workouts")
    op.execute("DROP TABLE meso_blocks")
    op.execute("DROP TABLE macro_cycles")
