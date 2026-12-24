"""Allow private workout imports through a linked Open Wearables user."""

from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def _constraints(include_wearables: bool) -> None:
    table = "activity_source_links"
    extra = ", 'open_wearables'" if include_wearables else ""
    for name, rule in {
        "source_check": f"source IN ('file', 'intervals_icu', 'strava_api'{extra})",
        "check": f"NOT private OR source IN ('intervals_icu', 'strava_api'{extra})",
        "check1": f"source NOT IN ('strava_api'{extra}) OR private",
    }.items():
        op.drop_constraint(f"{table}_{name}", table, type_="check")
        op.create_check_constraint(f"{table}_{name}", table, rule)


def upgrade() -> None:
    _constraints(True)


def downgrade() -> None:
    # PostgreSQL rejects the downgrade if it would lose an existing source's identity.
    _constraints(False)
