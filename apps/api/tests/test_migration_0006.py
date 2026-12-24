"""Exercise the actual FK actions and preserve existing data across a downgrade."""

from uuid import uuid4

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError
from test_migration_0005 import run_alembic, tables


def test_gateway_migration_roundtrip(database):
    name = "eh_mig6_" + uuid4().hex
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as db:
        db.execute(text(f'CREATE DATABASE "{name}"'))
    engine = create_engine(database.url.set(database=name), hide_parameters=True)
    url = engine.url.render_as_string(hide_password=False)
    added = {"api_tokens", "oauth_clients", "oauth_authorization_codes", "ai_plan_proposals"}
    try:
        run_alembic(url, "upgrade", "0005")
        original = tables(engine)
        with engine.begin() as db:
            assert db.scalar(text("SHOW server_version_num")).startswith("17")
            assert db.scalar(
                text("SELECT extversion FROM pg_extension WHERE extname='timescaledb'")
            )
            owners = db.scalars(
                text("""INSERT INTO users(email,password_hash) VALUES
                ('a@example.org','test'),('b@example.org','test') RETURNING id""")
            ).all()
            plans = [
                db.scalar(
                    text("""INSERT INTO macro_cycles(owner_id,name,goal,experience,
                season_structure,intensity_distribution,workout_focus,start_date,end_date)
                VALUES (:owner,'Test','endurance','beginner_lt_1y','pyramid','polarized_80_20',
                'endurance',current_date,current_date) RETURNING id"""),
                    {"owner": owner},
                )
                for owner in owners
            ]
        run_alembic(url, "upgrade", "0006")
        assert tables(engine) == original | added
        with engine.begin() as db:
            schema = inspect(db)
            for table in added:
                id_column = next(c for c in schema.get_columns(table) if c["name"] == "id")
                assert "eh_uuidv7()" in str(id_column["default"])
            credential = db.scalar(
                text("""INSERT INTO api_tokens(owner_id,name,token_prefix,
                token_hash,scopes) VALUES (:owner,'Test','prefix',sha256('test'::bytea),
                ARRAY['read:plan']) RETURNING id"""),
                {"owner": owners[0]},
            )
            snapshot = db.scalar(
                text("""INSERT INTO plan_revision_snapshots(owner_id,plan_id,
                operation,payload) VALUES (:owner,:plan,'ai_proposal_shift','{"workouts":[]}')
                RETURNING id"""),
                {"owner": owners[0], "plan": plans[0]},
            )
            insert_proposal = text("""INSERT INTO ai_plan_proposals(owner_id,plan_id,token_id,
                applied_snapshot_id,operation,summary,diff_payload,guardrail_warnings)
                VALUES (:owner,:plan,:token,:snapshot,'shift_plan','Test','{}','[]')
                RETURNING id""")
            for owner, plan, token, snap in (
                (owners[1], plans[0], None, None),
                (owners[1], plans[1], credential, None),
                (owners[1], plans[1], None, snapshot),
            ):
                with pytest.raises(IntegrityError), db.begin_nested():
                    db.execute(
                        insert_proposal,
                        {"owner": owner, "plan": plan, "token": token, "snapshot": snap},
                    )
            proposal = db.scalar(
                insert_proposal,
                {"owner": owners[0], "plan": plans[0], "token": credential, "snapshot": snapshot},
            )
            assert proposal.version == credential.version == 7
            db.execute(text("DELETE FROM api_tokens WHERE id=:id"), {"id": credential})
            assert db.execute(
                text("SELECT token_id,owner_id FROM ai_plan_proposals WHERE id=:id"),
                {"id": proposal},
            ).one() == (None, owners[0])
        run_alembic(url, "downgrade", "0005")
        assert tables(engine) == original
        with engine.begin() as db:
            assert (
                db.scalar(
                    text("SELECT operation FROM plan_revision_snapshots WHERE id=:id"),
                    {"id": snapshot},
                )
                == "apply_shift"
            )
            assert db.scalar(text("SELECT count(*) FROM macro_cycles")) == 2
        run_alembic(url, "upgrade", "0006")
        assert tables(engine) == original | added
    finally:
        engine.dispose()
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))
        admin.dispose()
