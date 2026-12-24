"""Training Pods (2-6 athletes): invite-only plan-adherence accountability."""

from alembic import op

revision = "0018"
down_revision = "0017"
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        CREATE TABLE training_pods (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            invite_code text NOT NULL UNIQUE,
            name text NOT NULL,
            goal_label text NOT NULL,
            target_race_date date,
            timezone text NOT NULL,
            max_members smallint NOT NULL DEFAULT 6
                CHECK (max_members BETWEEN 2 AND 6),
            created_at timestamptz NOT NULL DEFAULT now()
        )
    """)
    op.execute("""
        CREATE TABLE training_pod_members (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            pod_id uuid NOT NULL REFERENCES training_pods(id) ON DELETE CASCADE,
            member_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            display_name text NOT NULL,
            role text NOT NULL DEFAULT 'member'
                CHECK (role IN ('owner', 'member')),
            joined_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE (pod_id, member_id)
        )
    """)
    op.execute("""
        CREATE TABLE training_pod_notes (
            id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
            pod_id uuid NOT NULL REFERENCES training_pods(id) ON DELETE CASCADE,
            author_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            local_date date NOT NULL,
            body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 280),
            created_at timestamptz NOT NULL DEFAULT now()
        )
    """)
    op.execute(
        "CREATE INDEX training_pod_members_member_idx ON training_pod_members (member_id, pod_id)"
    )
    op.execute(
        "CREATE INDEX training_pod_notes_pod_day_idx "
        "ON training_pod_notes (pod_id, local_date, created_at)"
    )


def downgrade():
    op.drop_table("training_pod_notes")
    op.drop_table("training_pod_members")
    op.drop_table("training_pods")
