"""0003 adds wellness tables reversibly and preserves existing data on PG 17."""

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
    "daily_wellness_logs",
    "device_source_priorities",
    "subjective_checkins",
}
INGESTION_TABLES = {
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


def test_upgrade_from_0002_preserves_activity_data_and_reverses(
    database: Engine,
) -> None:
    name = "eh_mig3_" + uuid4().hex[:12]
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as db:
        db.execute(text(f'CREATE DATABASE "{name}"'))
    target = database.url.set(database=name).render_as_string(hide_password=False)
    engine = create_engine(target, hide_parameters=True)
    try:
        run_alembic(target, "upgrade", "0002")
        with engine.begin() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0002"
            assert NEW_TABLES.isdisjoint(tables(engine))
            owner = db.scalar(
                text(
                    "INSERT INTO users (email, password_hash) "
                    "VALUES (:email, '$argon2id$stub') RETURNING id"
                ),
                {"email": f"{uuid4().hex}@example.org"},
            )
            activity = db.scalar(
                text(
                    "INSERT INTO activities (owner_id, sport, start_at, duration_sec) "
                    "VALUES (:owner, 'run', now(), 1800) RETURNING id"
                ),
                {"owner": owner},
            )
            artifact = db.scalar(
                text("""
                    INSERT INTO raw_artifacts (
                        owner_id, sha256, media_type, byte_size, compression,
                        storage_backend, storage_key
                    )
                    VALUES (
                        :owner, decode(repeat('ab', 32), 'hex'), 'fit', 1, 'zstd',
                        'local', 'kept'
                    )
                    RETURNING id
                """),
                {"owner": owner},
            )
            db.execute(
                text("""
                    INSERT INTO activity_source_links (
                        activity_id, owner_id, artifact_id, source, format
                    ) VALUES (:activity, :owner, :artifact, 'file', 'fit')
                """),
                {"activity": activity, "owner": owner, "artifact": artifact},
            )
            db.execute(
                text("""
                    INSERT INTO ingestion_jobs (owner_id, kind, dedupe_key, payload)
                    VALUES (:owner, 'ingest_file', :key, '{}'::jsonb)
                """),
                {"owner": owner, "key": uuid4().hex},
            )

        run_alembic(target, "upgrade", "0003")
        with engine.begin() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0003"
            assert tables(engine) >= NEW_TABLES | INGESTION_TABLES
            assert db.scalar(text("SELECT count(*) FROM users")) == 1
            assert db.scalar(text("SELECT count(*) FROM activities")) == 1
            assert db.scalar(text("SELECT count(*) FROM activity_source_links")) == 1
            assert db.scalar(text("SELECT count(*) FROM ingestion_jobs")) == 1
            assert db.scalar(text("SELECT duration_sec FROM activities")) == 1800

            wellness_id = db.scalar(
                text("""
                    INSERT INTO daily_wellness_logs (
                        owner_id, local_date, metric, provider, value, unit, origin
                    ) VALUES (:owner, '2026-11-30', 'steps', 'garmin', 0, 'count', 'timeseries')
                    RETURNING id
                """),
                {"owner": owner},
            )
            assert wellness_id.version == 7
            stress_id = db.scalar(
                text("""
                    INSERT INTO daily_wellness_logs (
                        owner_id, local_date, metric, provider, value, unit, origin
                    ) VALUES (
                        :owner, '2026-11-30', 'daytime_stress', 'garmin', 0, 'score',
                        'health_score'
                    )
                    RETURNING id
                """),
                {"owner": owner},
            )
            assert stress_id.version == 7
            stage_id = db.scalar(
                text("""
                    INSERT INTO daily_wellness_logs (
                        owner_id, local_date, metric, provider, value, unit, origin
                    ) VALUES (
                        :owner, '2026-11-30', 'sleep_deep_minutes', 'oura', 0, 'minutes',
                        'sleep_summary'
                    )
                    RETURNING id
                """),
                {"owner": owner},
            )
            assert stage_id.version == 7
            checkin_id = db.scalar(
                text("""
                    INSERT INTO subjective_checkins (owner_id, local_date, fatigue)
                    VALUES (:owner, '2026-11-30', 4) RETURNING id
                """),
                {"owner": owner},
            )
            assert checkin_id.version == 7
            priority_id = db.scalar(
                text("""
                    INSERT INTO device_source_priorities (owner_id, provider, position)
                    VALUES (:owner, 'oura', 0) RETURNING id
                """),
                {"owner": owner},
            )
            assert priority_id.version == 7

        with engine.begin() as db:
            invalid = [
                (
                    "INSERT INTO daily_wellness_logs "
                    "(owner_id, local_date, metric, provider, value, unit, origin) "
                    "VALUES (:owner, '2026-12-01', 'steps', 'garmin', -1, 'count', 'timeseries')",
                    {"owner": owner},
                ),
                (
                    "INSERT INTO daily_wellness_logs "
                    "(owner_id, local_date, metric, provider, value, unit, origin) "
                    "VALUES (:owner, '2026-12-01', 'daytime_stress', 'garmin', 101, 'score', "
                    "'health_score')",
                    {"owner": owner},
                ),
                (
                    "INSERT INTO daily_wellness_logs "
                    "(owner_id, local_date, metric, provider, value, unit, origin) "
                    "VALUES (:owner, '2026-12-01', 'hrv_rmssd_ms', 'oura', 0, 'ms', "
                    "'sleep_summary')",
                    {"owner": owner},
                ),
                (
                    "INSERT INTO daily_wellness_logs "
                    "(owner_id, local_date, metric, provider, value, unit, origin) "
                    "VALUES (:owner, '2026-12-01', 'hrv_rmssd_ms', 'oura', 50, 'bpm', "
                    "'sleep_summary')",
                    {"owner": owner},
                ),
                (
                    "INSERT INTO daily_wellness_logs "
                    "(owner_id, local_date, metric, provider, value, unit, origin) "
                    "VALUES (:owner, '2026-12-01', 'sleep_deep_minutes', 'oura', 1441, "
                    "'minutes', 'sleep_summary')",
                    {"owner": owner},
                ),
                (
                    "INSERT INTO daily_wellness_logs "
                    "(owner_id, local_date, metric, provider, value, unit, origin) "
                    "VALUES (:owner, '2026-11-30', 'steps', 'garmin', 1, 'count', 'timeseries')",
                    {"owner": owner},
                ),
                (
                    "INSERT INTO daily_wellness_logs "
                    "(owner_id, local_date, metric, provider, value, unit, origin) "
                    "VALUES (:owner, '2026-12-01', 'steps', 'garmin', 1, 'count', 'timeseries')",
                    {"owner": uuid4()},
                ),
                (
                    "INSERT INTO subjective_checkins (owner_id, local_date, fatigue) "
                    "VALUES (:owner, '2026-11-30', 5)",
                    {"owner": owner},
                ),
                (
                    "INSERT INTO subjective_checkins (owner_id, local_date, fatigue) "
                    "VALUES (:owner, '2026-12-02', 6)",
                    {"owner": owner},
                ),
                (
                    "INSERT INTO device_source_priorities (owner_id, provider, position) "
                    "VALUES (:owner, 'oura', 1)",
                    {"owner": owner},
                ),
            ]
            for statement, params in invalid:
                with pytest.raises(IntegrityError), db.begin_nested():
                    db.execute(text(statement), params)

        run_alembic(target, "downgrade", "0002")
        with engine.connect() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0002"
            assert NEW_TABLES.isdisjoint(tables(engine))
            assert tables(engine) >= INGESTION_TABLES
            assert db.scalar(text("SELECT count(*) FROM activities")) == 1
            assert db.scalar(text("SELECT count(*) FROM raw_artifacts")) == 1
            assert db.scalar(text("SELECT count(*) FROM activity_source_links")) == 1
            assert db.scalar(text("SELECT count(*) FROM ingestion_jobs")) == 1

        run_alembic(target, "upgrade", "0003")
        with engine.connect() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0003"
            assert tables(engine) >= NEW_TABLES | INGESTION_TABLES
            assert db.scalar(text("SELECT count(*) FROM activities")) == 1
            assert db.scalar(text("SELECT count(*) FROM users")) == 1
    finally:
        engine.dispose()
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()
