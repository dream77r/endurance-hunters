"""Allow a club to score measured ascent in one sport."""

from alembic import op

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def _set_modes(single_sport: str) -> None:
    op.drop_constraint("challenges_mode_check", "challenges", type_="check")
    op.drop_constraint("challenges_check1", "challenges", type_="check")
    op.create_check_constraint(
        "challenges_mode_check",
        "challenges",
        f"mode IN ('moving_time','normalized_load','plan_adherence',{single_sport})",
    )
    op.create_check_constraint(
        "challenges_check1",
        "challenges",
        f"mode NOT IN ({single_sport}) OR sport_filter IS NOT NULL",
    )


def upgrade() -> None:
    _set_modes("'mono_sport_distance','mono_sport_elevation'")


def downgrade() -> None:
    # The previous schema cannot represent an existing elevation challenge.
    _set_modes("'mono_sport_distance'")
