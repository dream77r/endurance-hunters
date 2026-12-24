"""0002 upgrades an existing 0001 database without losing data, and reverses cleanly."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from uuid import uuid4

import pytest
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import IntegrityError

ROOT = Path(__file__).resolve().parents[3]
NEW_TABLES = {
    "activities",
    "activity_segment_laps",
    "activity_source_links",
    "ingestion_jobs",
    "raw_artifacts",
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


def test_upgrade_from_0001_preserves_accounts_and_downgrades(
    database: Engine,
) -> None:
    name = "eh_mig_" + uuid4().hex[:12]
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as db:
        db.execute(text(f'CREATE DATABASE "{name}"'))
    target = database.url.set(database=name).render_as_string(hide_password=False)
    engine = create_engine(target, hide_parameters=True)
    try:
        run_alembic(target, "upgrade", "0001")
        with engine.begin() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0001"
            assert NEW_TABLES.isdisjoint(tables(engine))
            db.execute(
                text(
                    "INSERT INTO users (id, email, password_hash) "
                    "VALUES (eh_uuidv7(), 'kept@example.org', '$argon2id$stub')"
                )
            )

        run_alembic(target, "upgrade", "0002")
        with engine.connect() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0002"
            assert tables(engine) >= NEW_TABLES
            assert db.scalar(text("SELECT count(*) FROM users")) == 1
            hypertables = db.scalars(
                text(
                    "SELECT hypertable_name FROM timescaledb_information.hypertables "
                    "WHERE hypertable_schema = 'public' ORDER BY hypertable_name"
                )
            ).all()
            assert hypertables == ["activity_samples", "health_samples"]

        run_alembic(target, "downgrade", "0001")
        with engine.connect() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0001"
            assert NEW_TABLES.isdisjoint(tables(engine))
            assert db.scalar(text("SELECT email FROM users")) == "kept@example.org"

        run_alembic(target, "upgrade", "0002")
        with engine.connect() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0002"
            assert tables(engine) >= NEW_TABLES
            assert db.scalar(text("SELECT count(*) FROM users")) == 1
    finally:
        engine.dispose()
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()


def test_activity_references_cannot_cross_owners(database: Engine) -> None:
    with database.begin() as db:
        owners = [
            db.scalar(
                text(
                    "INSERT INTO users (email, password_hash) "
                    "VALUES (:email, '$argon2id$test') RETURNING id"
                ),
                {"email": f"{uuid4().hex}@example.org"},
            )
            for _ in range(2)
        ]
        child, parent, foreign_parent = [
            db.scalar(
                text(
                    "INSERT INTO activities (owner_id, sport) VALUES (:owner, 'run') RETURNING id"
                ),
                {"owner": owner},
            )
            for owner in (owners[0], owners[0], owners[1])
        ]
        artifact = db.scalar(text("""
            INSERT INTO raw_artifacts (
                owner_id, sha256, media_type, byte_size, compression, storage_backend, storage_key
            )
            VALUES (:owner, decode(repeat('ab', 32), 'hex'), 'fit', 1, 'zstd', 'local', 'test')
            RETURNING id
        """), {"owner": owners[1]})
        update = text("UPDATE activities SET merged_into_id = :parent WHERE id = :child")
        for statement, params in [
            (update, {"parent": foreign_parent, "child": child}),
            (
                text("""
                    INSERT INTO activity_source_links (activity_id, owner_id, artifact_id, source)
                    VALUES (:activity, :owner, :artifact, 'file')
                """),
                {"activity": child, "owner": owners[0], "artifact": artifact},
            ),
            (
                text("""
                    INSERT INTO ingestion_jobs (
                        owner_id, kind, dedupe_key, payload, result_activity_id
                    ) VALUES (:owner, 'ingest_file', :key, '{}'::jsonb, :result)
                """),
                {"owner": owners[0], "key": uuid4().hex, "result": foreign_parent},
            ),
        ]:
            with pytest.raises(IntegrityError), db.begin_nested():
                db.execute(statement, params)
        db.execute(update, {"parent": parent, "child": child})
        db.execute(text("DELETE FROM activities WHERE id = :parent"), {"parent": parent})
        assert db.execute(
            text("SELECT owner_id, merged_into_id FROM activities WHERE id = :child"),
            {"child": child},
        ).one() == (owners[0], None)
