"""Persist private links created by athletes in Open Wearables."""

from alembic import op

revision = "0015"
down_revision = "0014"
branch_labels = None
depends_on = None


def _source_constraints(personal: bool) -> None:
    table = "activity_source_links"
    private = "'strava_api', 'open_wearables'" + (", 'garmin_personal'" if personal else "")
    for suffix, rule in {
        "source_check": f"source IN ('file', 'intervals_icu', {private})",
        "check": f"NOT private OR source IN ('intervals_icu', {private})",
        "check1": f"source NOT IN ({private}) OR private",
    }.items():
        name = f"{table}_{suffix}"
        op.drop_constraint(name, table, type_="check")
        op.create_check_constraint(name, table, rule)


def upgrade() -> None:
    _source_constraints(True)
    op.execute("""
        CREATE TABLE wearables_links (
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            upstream text NOT NULL,
            remote_id uuid NOT NULL,
            PRIMARY KEY (owner_id, upstream),
            UNIQUE (upstream, remote_id)
        )
    """)


def downgrade() -> None:
    _source_constraints(False)
    op.drop_table("wearables_links")
