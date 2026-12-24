"""Allow dated running and cycling critical power thresholds."""

from alembic import op

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None

_PREVIOUS = "'ftp_watts', 'threshold_hr_bpm', 'css_mps', 'threshold_pace_sec_km'"


def _set_metrics(metrics: str) -> None:
    name = "threshold_versions_metric_check"
    op.drop_constraint(name, "threshold_versions", type_="check")
    op.create_check_constraint(name, "threshold_versions", f"metric IN ({metrics})")


def upgrade() -> None:
    _set_metrics(_PREVIOUS + ", 'running_cp_watts', 'cycling_cp_watts'")


def downgrade() -> None:
    # If CP values exist, PostgreSQL rejects the downgrade and preserves them.
    _set_metrics(_PREVIOUS)
