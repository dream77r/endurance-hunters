"""0054 marks only one unambiguous existing pilot, never an arbitrary lookalike."""

from __future__ import annotations

from uuid import uuid4

from sqlalchemy import create_engine, text
from test_migration_0005 import run_alembic


def _candidate(db, owner, slug: str, name: str = "Войти в ритм") -> None:
    challenge = db.scalar(text("""
        INSERT INTO challenges (
            owner_id, scope, scoring, timezone, slug, name, mode,
            indoor_allowed, target_value, require_device_file, starts_on, ends_on
        ) VALUES (
            :owner, 'group', 'individual', 'Europe/Moscow', :slug, :name, 'active_days',
            true, 7, false, '2027-01-01', '2027-01-10'
        )
        RETURNING id
    """), {"owner": owner, "slug": slug, "name": name})
    for days in (3, 5, 7):
        db.execute(text("""
            INSERT INTO challenge_levels (challenge_id, owner_id, days)
            VALUES (:challenge, :owner, :days)
        """), {"challenge": challenge, "owner": owner, "days": days})


def test_0054_backfill_requires_exactly_one_exact_candidate(database) -> None:
    name = "eh_mig54_" + uuid4().hex[:12]
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    target = database.url.set(database=name)
    engine = create_engine(target, hide_parameters=True)
    url = engine.url.render_as_string(hide_password=False)
    try:
        with admin.connect() as conn:
            conn.execute(text(f'CREATE DATABASE "{name}"'))
        run_alembic(url, "upgrade", "0053")
        with engine.begin() as db:
            owner = db.scalar(text("""
                INSERT INTO users (email, password_hash)
                VALUES ('mig54@example.org', 'stub') RETURNING id
            """))
            _candidate(db, owner, "first-lookalike")
            _candidate(db, owner, "second-lookalike")
        run_alembic(url, "upgrade", "0054")
        with engine.connect() as db:
            assert db.execute(text(
                "SELECT count(*), count(pilot_key) FROM challenges"
            )).one() == (2, 0)
        run_alembic(url, "downgrade", "0053")
        with engine.begin() as db:
            db.execute(text("DELETE FROM challenges WHERE slug='second-lookalike'"))
        run_alembic(url, "upgrade", "0054")
        with engine.connect() as db:
            row = db.execute(text(
                "SELECT slug, pilot_key FROM challenges"
            )).one()
            assert row == ("first-lookalike", "ritm_2027")
    finally:
        engine.dispose()
        with admin.connect() as conn:
            conn.execute(text(f'DROP DATABASE IF EXISTS "{name}"'))
        admin.dispose()
