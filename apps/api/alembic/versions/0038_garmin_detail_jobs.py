"""Track background Garmin FIT downloads separately from activity polling."""

from alembic import op

revision = "0038"
down_revision = "0037"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE garmin_detail_jobs (
            link_id uuid PRIMARY KEY REFERENCES activity_source_links(id) ON DELETE CASCADE,
            owner_id uuid NOT NULL REFERENCES garmin_keys(owner_id) ON DELETE CASCADE,
            key_version bigint NOT NULL,
            attempts integer NOT NULL DEFAULT 0,
            due_at timestamptz DEFAULT now()
        )
    """)
    op.execute("""
        CREATE INDEX garmin_detail_due ON garmin_detail_jobs(due_at)
        WHERE due_at IS NOT NULL
    """)


def downgrade():
    op.drop_table("garmin_detail_jobs")
