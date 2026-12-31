"""Add sport-specific HR thresholds and per-sport target preferences."""

from alembic import op

revision = "0041"
down_revision = "0040"
branch_labels = None
depends_on = None

_PREVIOUS = (
    "'ftp_watts', 'threshold_hr_bpm', 'css_mps', 'threshold_pace_sec_km', "
    "'running_cp_watts', 'cycling_cp_watts', 'max_hr_bpm', 'tte_sec', 'weight_kg'"
)
_EXTENDED = (
    _PREVIOUS
    + ", 'running_threshold_hr_bpm', 'running_max_hr_bpm'"
    + ", 'cycling_threshold_hr_bpm', 'cycling_max_hr_bpm'"
    + ", 'swimming_threshold_hr_bpm', 'swimming_max_hr_bpm'"
)


def _replace_metric_check(metrics: str) -> None:
    name = "threshold_versions_metric_check"
    op.drop_constraint(name, "threshold_versions", type_="check")
    op.create_check_constraint(name, "threshold_versions", f"metric IN ({metrics})")


def upgrade() -> None:
    _replace_metric_check(_EXTENDED)
    op.execute(
        "ALTER TABLE users "
        "ADD COLUMN IF NOT EXISTS target_preferences jsonb NOT NULL DEFAULT '{}'::jsonb"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE users DROP COLUMN IF EXISTS target_preferences")
    op.execute(
        "DELETE FROM threshold_versions WHERE metric IN ("
        "'running_threshold_hr_bpm', 'running_max_hr_bpm', "
        "'cycling_threshold_hr_bpm', 'cycling_max_hr_bpm', "
        "'swimming_threshold_hr_bpm', 'swimming_max_hr_bpm')"
    )
    _replace_metric_check(_PREVIOUS)
