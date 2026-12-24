"""Keep the provider event identity across repeat imports and calendar edits."""

import sqlalchemy as sa

from alembic import op

revision = "0007"
down_revision = "0006"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("planned_workouts", sa.Column("intervals_event_ref", sa.Text(), nullable=True))
    op.create_unique_constraint(
        "workouts_intervals_ref", "planned_workouts", ["owner_id", "intervals_event_ref"]
    )


def downgrade() -> None:
    op.drop_constraint("workouts_intervals_ref", "planned_workouts", type_="unique")
    op.drop_column("planned_workouts", "intervals_event_ref")
