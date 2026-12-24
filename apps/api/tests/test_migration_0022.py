"""0022 adds private athlete facts and reverses cleanly from the current head."""

from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.exc import IntegrityError
from test_migration_0005 import run_alembic, tables


def test_athlete_facts_migration_roundtrip(database):
    name = "eh_mig22_" + uuid4().hex
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as db:
        db.execute(text(f'CREATE DATABASE "{name}"'))
    engine = create_engine(database.url.set(database=name), hide_parameters=True)
    url = engine.url.render_as_string(hide_password=False)
    try:
        run_alembic(url, "upgrade", "0021")
        assert "athlete_facts" not in tables(engine)
        run_alembic(url, "upgrade", "0022")
        assert "athlete_facts" in tables(engine)
        with engine.begin() as db:
            schema = inspect(db)
            id_column = next(
                c for c in schema.get_columns("athlete_facts") if c["name"] == "id"
            )
            assert "eh_uuidv7()" in str(id_column["default"])
            owner = db.scalar(
                text(
                    "INSERT INTO users(email,password_hash) "
                    "VALUES ('mig22@example.org','test') RETURNING id"
                )
            )
            fact = db.execute(
                text(
                    "INSERT INTO athlete_facts(owner_id,category,content) "
                    "VALUES (:owner,'schedule','Плавающий график') RETURNING id, active"
                ),
                {"owner": owner},
            ).one()
            assert UUID(str(fact.id)).version == 7 and fact.active is True
            with pytest.raises(IntegrityError), db.begin_nested():
                db.execute(
                    text(
                        "INSERT INTO athlete_facts(owner_id,category,content) "
                        "VALUES (:owner,'unknown','Bad')"
                    ),
                    {"owner": owner},
                )
            with pytest.raises(IntegrityError), db.begin_nested():
                db.execute(
                    text(
                        "INSERT INTO athlete_facts(owner_id,category,content) "
                        "VALUES (:owner,'other',:content)"
                    ),
                    {"owner": owner, "content": "x" * 501},
                )
            db.execute(text("DELETE FROM users WHERE id=:owner"), {"owner": owner})
            assert db.scalar(text("SELECT count(*) FROM athlete_facts")) == 0
        run_alembic(url, "downgrade", "0021")
        assert "athlete_facts" not in tables(engine)
        run_alembic(url, "upgrade", "0022")
        assert "athlete_facts" in tables(engine)
    finally:
        engine.dispose()
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))
        admin.dispose()
