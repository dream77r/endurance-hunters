"""Personal credentials, PKCE consent and buffered AI plan proposals."""

from alembic import op

revision = "0006"
down_revision = "0005"
branch_labels = None
depends_on = None

_SCOPES = """text[] NOT NULL CHECK (
    cardinality(scopes) BETWEEN 1 AND 4 AND array_position(scopes, NULL) IS NULL
    AND scopes <@ ARRAY['read:activities','read:wellness','read:plan','propose:plan']
)"""
_OLD_OPS = "'apply_shift','undo','manual'"
_AI_OPS = "'ai_proposal_shift','ai_proposal_add_workout'"


def snapshot_operations(allowed: str) -> None:
    op.execute(
        "ALTER TABLE plan_revision_snapshots DROP CONSTRAINT "
        "plan_revision_snapshots_operation_check"
    )
    op.execute(
        f"ALTER TABLE plan_revision_snapshots ADD CONSTRAINT "
        f"plan_revision_snapshots_operation_check CHECK (operation IN ({allowed}))"
    )


def upgrade() -> None:
    snapshot_operations(f"{_OLD_OPS},{_AI_OPS}")
    op.execute("""ALTER TABLE plan_revision_snapshots ADD CONSTRAINT snapshot_plan_owner
                  UNIQUE (id, plan_id, owner_id)""")
    op.execute(f"""CREATE TABLE api_tokens (
        id uuid PRIMARY KEY DEFAULT eh_uuidv7(),
        owner_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
        name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
        token_prefix text NOT NULL, token_hash bytea NOT NULL UNIQUE CHECK (length(token_hash)=32),
        scopes {_SCOPES}, expires_at timestamptz, revoked_at timestamptz, last_used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(id, owner_id)
    )""")
    op.execute("""CREATE TABLE oauth_clients (
        id uuid PRIMARY KEY DEFAULT eh_uuidv7(), name text NOT NULL,
        redirect_uris text[] NOT NULL CHECK (cardinality(redirect_uris) BETWEEN 1 AND 10),
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )""")
    op.execute(f"""CREATE TABLE oauth_authorization_codes (
        id uuid PRIMARY KEY DEFAULT eh_uuidv7(), owner_id uuid NOT NULL REFERENCES users
            ON DELETE CASCADE, client_id uuid NOT NULL REFERENCES oauth_clients ON DELETE CASCADE,
        code_hash bytea NOT NULL UNIQUE CHECK (length(code_hash)=32),
        code_challenge text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{{43}}$'),
        code_challenge_method text NOT NULL CHECK (code_challenge_method='S256'),
        scopes {_SCOPES}, redirect_uri text NOT NULL, expires_at timestamptz NOT NULL,
        used_at timestamptz, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
    )""")
    op.execute("""CREATE TABLE ai_plan_proposals (
        id uuid PRIMARY KEY DEFAULT eh_uuidv7(), owner_id uuid NOT NULL, plan_id uuid NOT NULL,
        token_id uuid, applied_snapshot_id uuid,
        status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','rejected')),
        operation text NOT NULL CHECK (operation IN ('shift_plan','add_workout')),
        summary text NOT NULL, diff_payload jsonb NOT NULL, guardrail_warnings jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(), decided_at timestamptz,
        FOREIGN KEY (plan_id,owner_id) REFERENCES macro_cycles(id,owner_id) ON DELETE CASCADE,
        FOREIGN KEY (token_id,owner_id) REFERENCES api_tokens(id,owner_id)
            ON DELETE SET NULL (token_id),
        FOREIGN KEY (applied_snapshot_id,plan_id,owner_id)
            REFERENCES plan_revision_snapshots(id,plan_id,owner_id)
            ON DELETE SET NULL (applied_snapshot_id)
    )""")
    op.execute("CREATE INDEX ai_proposals_owner ON ai_plan_proposals(owner_id, created_at DESC)")
    op.execute("CREATE INDEX api_tokens_owner ON api_tokens(owner_id)")


def downgrade() -> None:
    for table in ("ai_plan_proposals", "oauth_authorization_codes", "oauth_clients", "api_tokens"):
        op.drop_table(table)
    op.execute("ALTER TABLE plan_revision_snapshots DROP CONSTRAINT snapshot_plan_owner")
    # Preserve historical rows and payloads using the operation vocabulary of 0005.
    op.execute("""UPDATE plan_revision_snapshots SET operation='apply_shift'
                  WHERE operation='ai_proposal_shift'""")
    op.execute("""UPDATE plan_revision_snapshots SET operation='manual'
                  WHERE operation='ai_proposal_add_workout'""")
    snapshot_operations(_OLD_OPS)
