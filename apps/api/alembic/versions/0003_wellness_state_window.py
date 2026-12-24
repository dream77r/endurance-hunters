"""Wellness aggregation: device priorities, daily metric rows and check-ins.

Builds on 0002.  ``0001`` and ``0002`` are untouched.  One row per
``(owner, local_date, metric, provider)`` keeps sleep, recovery, steps and
daytime stress from overwriting each other; the aggregator picks one source per
metric instead of summing providers.
"""

from alembic import op

revision = "0003"
down_revision = "0002"

METRIC_CHECK = (
    "('sleep_duration_minutes', 'sleep_awake_minutes', 'sleep_light_minutes', "
    "'sleep_deep_minutes', 'sleep_rem_minutes', 'hrv_rmssd_ms', 'hrv_sdnn_ms', "
    "'resting_heart_rate_bpm', 'steps', 'daytime_stress')"
)


def upgrade() -> None:
    op.execute("""
        CREATE TABLE device_source_priorities (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            provider text NOT NULL CHECK (provider ~ '^[a-z0-9][a-z0-9_]{0,31}$'),
            position integer NOT NULL CHECK (position >= 0),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            UNIQUE (owner_id, provider),
            UNIQUE (owner_id, position)
        )
    """)
    op.execute(f"""
        CREATE TABLE daily_wellness_logs (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            local_date date NOT NULL,
            metric text NOT NULL CHECK (metric IN {METRIC_CHECK}),
            provider text NOT NULL CHECK (provider ~ '^[a-z0-9][a-z0-9_]{{0,31}}$'),
            source_app text,
            device text,
            device_id text,
            value double precision NOT NULL,
            unit text NOT NULL,
            recorded_at timestamptz,
            zone_offset text
                CHECK (zone_offset IS NULL OR zone_offset ~ '^[+-][0-9]{{2}}:[0-9]{{2}}$'),
            origin text NOT NULL CHECK (
                origin IN ('sleep_summary', 'recovery_summary', 'health_score', 'timeseries')
            ),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            UNIQUE (owner_id, local_date, metric, provider),
            CHECK (value >= 0),
            CHECK (metric <> 'daytime_stress' OR value <= 100),
            CHECK (
                metric NOT IN (
                    'sleep_duration_minutes', 'sleep_awake_minutes',
                    'sleep_light_minutes', 'sleep_deep_minutes',
                    'sleep_rem_minutes'
                )
                OR value <= 1440
            ),
            CHECK (
                metric NOT IN (
                    'sleep_duration_minutes', 'hrv_rmssd_ms', 'hrv_sdnn_ms',
                    'resting_heart_rate_bpm'
                )
                OR value > 0
            ),
            CHECK (
                unit = CASE metric
                    WHEN 'sleep_duration_minutes' THEN 'minutes'
                    WHEN 'sleep_awake_minutes' THEN 'minutes'
                    WHEN 'sleep_light_minutes' THEN 'minutes'
                    WHEN 'sleep_deep_minutes' THEN 'minutes'
                    WHEN 'sleep_rem_minutes' THEN 'minutes'
                    WHEN 'hrv_rmssd_ms' THEN 'ms'
                    WHEN 'hrv_sdnn_ms' THEN 'ms'
                    WHEN 'resting_heart_rate_bpm' THEN 'bpm'
                    WHEN 'steps' THEN 'count'
                    WHEN 'daytime_stress' THEN 'score'
                END
            )
        )
    """)
    op.execute("""
        CREATE TABLE subjective_checkins (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            local_date date NOT NULL,
            fatigue smallint NOT NULL CHECK (fatigue BETWEEN 1 AND 5),
            sleep_quality smallint CHECK (sleep_quality BETWEEN 1 AND 5),
            note text CHECK (note IS NULL OR char_length(note) <= 280),
            created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
            UNIQUE (id, owner_id),
            UNIQUE (owner_id, local_date)
        )
    """)


def downgrade() -> None:
    op.execute("DROP TABLE subjective_checkins")
    op.execute("DROP TABLE daily_wellness_logs")
    op.execute("DROP TABLE device_source_priorities")
