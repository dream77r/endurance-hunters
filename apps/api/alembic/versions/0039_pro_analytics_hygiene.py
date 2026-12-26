"""Add activity analytics hygiene flags and threshold provenance columns."""

from alembic import op

revision = "0039"
down_revision = "0038"
branch_labels = None
depends_on = None

_PREVIOUS = (
    "'ftp_watts', 'threshold_hr_bpm', 'css_mps', 'threshold_pace_sec_km', "
    "'running_cp_watts', 'cycling_cp_watts'"
)
_EXTENDED = _PREVIOUS + ", 'max_hr_bpm', 'tte_sec', 'weight_kg'"


def _set_metrics(metrics: str) -> None:
    name = "threshold_versions_metric_check"
    op.drop_constraint(name, "threshold_versions", type_="check")
    op.create_check_constraint(name, "threshold_versions", f"metric IN ({metrics})")


def upgrade() -> None:
    op.execute("""
        ALTER TABLE activities
            ADD COLUMN exclude_from_analytics boolean NOT NULL DEFAULT false,
            ADD COLUMN analytics_threshold_date date
    """)
    op.execute("""
        ALTER TABLE threshold_versions
            ADD COLUMN source text,
            ADD COLUMN basis text
    """)
    _set_metrics(_EXTENDED)


def downgrade() -> None:
    _set_metrics(_PREVIOUS)
    op.execute("""
        ALTER TABLE threshold_versions
            DROP COLUMN IF EXISTS basis,
            DROP COLUMN IF EXISTS source
    """)
    op.execute("""
        ALTER TABLE activities
            DROP COLUMN IF EXISTS analytics_threshold_date,
            DROP COLUMN IF EXISTS exclude_from_analytics
    """)
