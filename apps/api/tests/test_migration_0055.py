"""0055 adds progression columns/tables and preserves every legacy medal."""

from __future__ import annotations

from uuid import uuid4

from sqlalchemy import create_engine, text
from test_migration_0005 import run_alembic


def test_0055_upgrade_downgrade_upgrade_preserves_legacy_rows(database) -> None:
    name = "eh_mig55_" + uuid4().hex[:12]
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    target = database.url.set(database=name)
    engine = create_engine(target, hide_parameters=True)
    url = engine.url.render_as_string(hide_password=False)
    try:
        with admin.connect() as conn:
            conn.execute(text(f'CREATE DATABASE "{name}"'))
        run_alembic(url, "upgrade", "0054")
        with engine.begin() as db:
            owner = db.scalar(text("""
                INSERT INTO users (email, password_hash)
                VALUES ('mig55@example.org', 'stub') RETURNING id
            """))
            db.execute(text("""
                INSERT INTO user_achievements
                    (owner_id, achievement_key, category, awarded_on, details)
                VALUES (:owner, 'first_century_ride', 'milestone',
                        '2025-06-01', '{"distance_m": 100000}'::jsonb)
            """), {"owner": owner})
        run_alembic(url, "upgrade", "0055")
        with engine.begin() as db:
            row = db.execute(text("""
                SELECT achievement_key, category, awarded_on, occurrence_id,
                       points, kind, source
                FROM user_achievements WHERE owner_id=:owner
            """), {"owner": owner}).one()
            assert row == (
                "first_century_ride", "milestone", __import__("datetime").date(2025, 6, 1),
                None, 0, "legacy", "legacy",
            )
            tables = set(db.scalars(text("""
                SELECT table_name FROM information_schema.tables
                WHERE table_schema='public'
            """)).all())
            assert {
                "achievement_settings", "achievement_rest_days", "achievement_notifications",
            } <= tables
            # New decimal key and new category pass the widened checks.
            db.execute(text("""
                INSERT INTO user_achievements
                    (owner_id, achievement_key, category, awarded_on, details,
                     occurrence_id, points, kind, source)
                VALUES (:owner, 'run21097.5', 'regular', '2026-01-01',
                        '{}'::jsonb, 'run21097.5:lifetime', 3, 'one_time', 'backfill')
            """), {"owner": owner})
            db.execute(text("""
                INSERT INTO achievement_settings
                    (owner_id, weekly_target_days, telegram_opt_in)
                VALUES (:owner, 4, false)
            """), {"owner": owner})
        run_alembic(url, "downgrade", "0054")
        with engine.connect() as db:
            count = db.scalar(text(
                "SELECT count(*) FROM user_achievements WHERE owner_id=:owner"
            ), {"owner": owner})
            assert count == 2
            columns = set(db.scalars(text("""
                SELECT column_name FROM information_schema.columns
                WHERE table_name='user_achievements'
            """)).all())
            assert {"occurrence_id", "points", "kind", "source", "updated_at"}.isdisjoint(columns)
            tables = set(db.scalars(text("""
                SELECT table_name FROM information_schema.tables
                WHERE table_schema='public'
            """)).all())
            assert "achievement_settings" not in tables
        run_alembic(url, "upgrade", "0055")
        with engine.connect() as db:
            assert db.scalar(text(
                "SELECT count(*) FROM user_achievements WHERE owner_id=:owner"
            ), {"owner": owner}) == 2
    finally:
        engine.dispose()
        with admin.connect() as conn:
            conn.execute(text(f'DROP DATABASE IF EXISTS "{name}"'))
        admin.dispose()
