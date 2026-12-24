"""Owner decisions for the weekly calendar."""

from alembic import op

revision = "0021"
down_revision = "0020"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE workout_matches (
            workout_id uuid PRIMARY KEY,
            owner_id uuid NOT NULL,
            activity_id uuid UNIQUE,
            revision uuid NOT NULL,
            mode text NOT NULL CHECK (mode IN ('auto', 'manual', 'unlinked')),
            timezone text NOT NULL,
            CHECK ((mode = 'manual') = (activity_id IS NOT NULL)),
            FOREIGN KEY (workout_id, owner_id)
                REFERENCES planned_workouts(id, owner_id) ON DELETE CASCADE,
            FOREIGN KEY (activity_id, owner_id)
                REFERENCES activities(id, owner_id) ON DELETE CASCADE
        )
    """)


def downgrade():
    op.drop_table("workout_matches")
