"""Idempotently ensure Pro analytics hygiene columns exist on databases already at 0039."""

from alembic import op

revision = "0040"
down_revision = "0039"
branch_labels = None
depends_on = None

_EXTENDED = (
    "'ftp_watts', 'threshold_hr_bpm', 'css_mps', 'threshold_pace_sec_km', "
    "'running_cp_watts', 'cycling_cp_watts', 'max_hr_bpm', 'tte_sec', 'weight_kg'"
)


def upgrade() -> None:
    op.execute("""
        ALTER TABLE activities
            ADD COLUMN IF NOT EXISTS exclude_from_analytics boolean NOT NULL DEFAULT false,
            ADD COLUMN IF NOT EXISTS analytics_threshold_date date
    """)
    op.execute("""
        ALTER TABLE threshold_versions
            ADD COLUMN IF NOT EXISTS source text,
            ADD COLUMN IF NOT EXISTS basis text
    """)
    op.execute(f"""
        ALTER TABLE threshold_versions
            DROP CONSTRAINT IF EXISTS threshold_versions_metric_check,
            ADD CONSTRAINT threshold_versions_metric_check CHECK (metric IN ({_EXTENDED}))
    """)


def downgrade() -> None:
    # Columns and constraint belong to revision 0039 on fresh installs;
    # keep 0039 intact here so 0039's own downgrade handles cleanup.
    pass
