"""Extend AI proposal and revision snapshot checks for week batches and workout edits."""

from alembic import op

revision = "0019"
down_revision = "0018"
branch_labels = None
depends_on = None

_OLD_SNAPSHOT_OPS = "'apply_shift','undo','manual','ai_proposal_shift','ai_proposal_add_workout'"
_NEW_SNAPSHOT_OPS = (
    _OLD_SNAPSHOT_OPS + ",'ai_proposal_edit_workout','ai_proposal_plan_week'"
)
_OLD_PROPOSAL_OPS = "'shift_plan','add_workout'"
_NEW_PROPOSAL_OPS = _OLD_PROPOSAL_OPS + ",'edit_workout','plan_week'"


def _set_checks(snapshot_ops: str, proposal_ops: str) -> None:
    op.execute(
        "ALTER TABLE plan_revision_snapshots DROP CONSTRAINT "
        "plan_revision_snapshots_operation_check"
    )
    op.execute(
        "ALTER TABLE plan_revision_snapshots ADD CONSTRAINT "
        f"plan_revision_snapshots_operation_check CHECK (operation IN ({snapshot_ops}))"
    )
    op.execute(
        "ALTER TABLE ai_plan_proposals DROP CONSTRAINT ai_plan_proposals_operation_check"
    )
    op.execute(
        "ALTER TABLE ai_plan_proposals ADD CONSTRAINT "
        f"ai_plan_proposals_operation_check CHECK (operation IN ({proposal_ops}))"
    )


def upgrade() -> None:
    _set_checks(_NEW_SNAPSHOT_OPS, _NEW_PROPOSAL_OPS)


def downgrade() -> None:
    op.execute(
        "UPDATE plan_revision_snapshots SET operation='manual' "
        "WHERE operation IN ('ai_proposal_edit_workout','ai_proposal_plan_week')"
    )
    op.execute(
        "DELETE FROM ai_plan_proposals WHERE operation IN ('edit_workout','plan_week')"
    )
    _set_checks(_OLD_SNAPSHOT_OPS, _OLD_PROPOSAL_OPS)
