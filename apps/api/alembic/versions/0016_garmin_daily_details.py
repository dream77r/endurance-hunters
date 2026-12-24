"""Allow additional measured daily summaries in the existing owner-scoped metric table."""

from alembic import op

revision = "0016"
down_revision = "0015"
branch_labels = None
depends_on = None

ORIGINAL = {
    "sleep_duration_minutes": "minutes",
    "sleep_awake_minutes": "minutes",
    "sleep_light_minutes": "minutes",
    "sleep_deep_minutes": "minutes",
    "sleep_rem_minutes": "minutes",
    "hrv_rmssd_ms": "ms",
    "hrv_sdnn_ms": "ms",
    "resting_heart_rate_bpm": "bpm",
    "steps": "count",
    "daytime_stress": "score",
}
ADDITIONAL = {
    "min_heart_rate_bpm": "bpm",
    "max_heart_rate_bpm": "bpm",
    "body_battery_at_wake": "score",
    "avg_spo2_pct": "percent",
    "awake_respiration_rate": "breaths/min",
    "sleep_score": "score",
}


def _restrict(units: dict[str, str]) -> None:
    table = "daily_wellness_logs"
    cases = " ".join(f"WHEN '{key}' THEN '{unit}'" for key, unit in units.items())
    names = ", ".join(f"'{key}'" for key in units)
    for suffix, rule in [
        ("metric_check", f"metric IN ({names})"),
        ("check3", f"unit = CASE metric {cases} END"),
    ]:
        constraint = table + "_" + suffix
        op.drop_constraint(constraint, table, type_="check")
        op.create_check_constraint(constraint, table, rule)


def upgrade() -> None:
    _restrict(ORIGINAL | ADDITIONAL)


def downgrade() -> None:
    _restrict(ORIGINAL)
