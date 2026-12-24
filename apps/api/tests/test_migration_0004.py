"""0004 adds planning tables and extended coach roles reversibly on PG 17."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import IntegrityError

ROOT = Path(__file__).resolve().parents[3]
NEW_TABLES = {
    "macro_cycles",
    "meso_blocks",
    "planned_workouts",
    "threshold_versions",
    "plan_revision_snapshots",
}


def run_alembic(database_url: str, *args: str) -> None:
    subprocess.run(
        [sys.executable, "-m", "alembic", "-c", "apps/api/alembic.ini", *args],
        cwd=ROOT,
        check=True,
        env={**os.environ, "DATABASE_URL": database_url},
        stdout=subprocess.DEVNULL,
    )


def tables(engine: Engine) -> set[str]:
    with engine.connect() as db:
        return set(
            db.scalars(
                text(
                    "SELECT table_name FROM information_schema.tables "
                    "WHERE table_schema = 'public'"
                )
            ).all()
        )


def test_upgrade_from_0003_adds_planning_and_reverses(database: Engine) -> None:
    name = "eh_mig4_" + uuid4().hex[:12]
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as db:
        db.execute(text(f'CREATE DATABASE "{name}"'))
    target = database.url.set(database=name).render_as_string(hide_password=False)
    engine = create_engine(target, hide_parameters=True)
    try:
        run_alembic(target, "upgrade", "0003")
        with engine.begin() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0003"
            assert NEW_TABLES.isdisjoint(tables(engine))
            athlete = db.scalar(
                text(
                    "INSERT INTO users (email, password_hash) "
                    "VALUES (:email, '$argon2id$stub') RETURNING id"
                ),
                {"email": "mig4-athlete@example.org"},
            )
            coach = db.scalar(
                text(
                    "INSERT INTO users (email, password_hash) "
                    "VALUES (:email, '$argon2id$stub') RETURNING id"
                ),
                {"email": "mig4-coach@example.org"},
            )
            db.execute(
                text(
                    "INSERT INTO coach_athlete_links (athlete_id, coach_id, role, "
                    "can_read_health) VALUES (:athlete, :coach, 'head', true)"
                ),
                {"athlete": athlete, "coach": coach},
            )

        run_alembic(target, "upgrade", "0004")
        with engine.begin() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0004"
            assert tables(engine) >= NEW_TABLES
            plan = db.scalar(
                text("""
                    INSERT INTO macro_cycles (
                        owner_id, name, goal, experience, season_structure,
                        intensity_distribution, workout_focus, start_date, end_date
                    ) VALUES (
                        :owner, 'Season', 'endurance', 'amateur_1_3y', 'pyramid',
                        'polarized_80_20', 'endurance', '2026-11-01', '2027-02-01'
                    ) RETURNING id
                """),
                {"owner": athlete},
            )
            assert plan.version == 7
            block = db.scalar(
                text("""
                    INSERT INTO meso_blocks (
                        owner_id, plan_id, position, name, focus, start_date, end_date
                    ) VALUES (
                        :owner, :plan, 0, 'Base', 'base', '2026-11-01', '2026-12-01'
                    ) RETURNING id
                """),
                {"owner": athlete, "plan": plan},
            )
            assert block.version == 7
            workout = db.scalar(
                text("""
                    INSERT INTO planned_workouts (
                        owner_id, plan_id, meso_block_id, scheduled_date, sport,
                        name, workout_dsl, duration_sec
                    ) VALUES (
                        :owner, :plan, :block, '2026-11-05', 'cycling',
                        'Threshold', '- 15m Z2', 900
                    ) RETURNING id
                """),
                {"owner": athlete, "plan": plan, "block": block},
            )
            assert workout.version == 7
            threshold = db.scalar(
                text("""
                    INSERT INTO threshold_versions (
                        owner_id, metric, value, effective_from
                    ) VALUES (:owner, 'ftp_watts', 250, '2026-12-01') RETURNING id
                """),
                {"owner": athlete},
            )
            assert threshold.version == 7
            snapshot = db.scalar(
                text("""
                    INSERT INTO plan_revision_snapshots (
                        owner_id, plan_id, operation, payload
                    ) VALUES (:owner, :plan, 'apply_shift', '{"workouts": []}')
                    RETURNING id
                """),
                {"owner": athlete, "plan": plan},
            )
            assert snapshot.version == 7
            db.execute(
                text(
                    "INSERT INTO coach_athlete_links (athlete_id, coach_id, role, "
                    "can_read_health) VALUES (:athlete, :coach, 'running', true)"
                ),
                {"athlete": coach, "coach": athlete},
            )
            for statement, params in (
                (
                    "INSERT INTO meso_blocks (owner_id, plan_id, position, name, "
                    "focus, start_date, end_date) VALUES "
                    "(:other, :plan, 1, 'Cross-owner', 'base', '2026-11-01', "
                    "'2026-12-01')",
                    {"other": coach, "plan": plan},
                ),
                (
                    "INSERT INTO planned_workouts (owner_id, plan_id, scheduled_date, "
                    "sport, name, workout_dsl) VALUES "
                    "(:other, :plan, '2026-11-06', 'running', 'Cross', '- 10m Z1')",
                    {"other": coach, "plan": plan},
                ),
                (
                    "INSERT INTO plan_revision_snapshots (owner_id, plan_id, operation, "
                    'payload) VALUES (:other, :plan, \'manual\', \'{}\')',
                    {"other": coach, "plan": plan},
                ),
                (
                    "INSERT INTO coach_athlete_links (athlete_id, coach_id, role, "
                    "can_read_health) VALUES (:athlete, :coach, 'unsupported', true)",
                    {"athlete": coach, "coach": athlete},
                ),
            ):
                with pytest.raises(IntegrityError), db.begin_nested():
                    db.execute(text(statement), params)

        run_alembic(target, "downgrade", "0003")
        with engine.begin() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0003"
            assert NEW_TABLES.isdisjoint(tables(engine))
            roles = list(
                db.scalars(text("SELECT role FROM coach_athlete_links ORDER BY role")).all()
            )
            assert roles == ["head"]
            with pytest.raises(IntegrityError), db.begin_nested():
                db.execute(
                    text(
                        "INSERT INTO coach_athlete_links (athlete_id, coach_id, role, "
                        "can_read_health) VALUES (:athlete, :coach, 'running', true)"
                    ),
                    {"athlete": athlete, "coach": coach},
                )

        run_alembic(target, "upgrade", "0004")
        with engine.begin() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0004"
            assert tables(engine) >= NEW_TABLES
            assert UUID(str(plan)) == plan
    finally:
        engine.dispose()
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()
