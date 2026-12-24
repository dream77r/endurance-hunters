"""Run explicitly against conftest's disposable PostgreSQL, never an operator's DB."""

import shutil
import subprocess
from dataclasses import replace
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

from endurance_api.main import create_app
from endurance_api.services.storage import LocalArchiveStore

API = "/api/v1"
FIT = Path(__file__).resolve().parents[1] / "fixtures" / "run_utc.fit"


def test_restore_and_replay(
    database_container_name: str,
    database: Engine,
    test_app,
    client,
    signup,
    artifact_dir: Path,
    tmp_path: Path,
):
    owner, headers = signup("restore-athlete")
    coach, other = signup("restore-coach")
    grant = f"{API}/athletes/{owner}/coaches/{coach}"
    access = {"role": "head", "can_read_health": True}
    assert client.put(grant, headers=headers, json=access).status_code == 200
    assert client.delete(grant, headers=headers).status_code == 204
    files = {"file": ("run.fit", FIT.read_bytes(), "application/octet-stream")}
    first = client.post(f"{API}/activities/upload", headers=headers, files=files)
    assert first.status_code == 201
    activity = first.json()["id"]
    with database.connect() as db:
        samples = db.scalar(
            text("SELECT count(*) FROM activity_samples WHERE activity_id=:id"), {"id": activity}
        )
        assert samples and samples > 0
    target = tmp_path / "recovered"
    restore_copy(database_container_name, artifact_dir, target)
    cfg = replace(
        test_app.state.settings,
        artifact_dir=str(target),
        database_url=database.url.set(database="eh_restored").render_as_string(hide_password=False),
    )
    app = create_app(settings=cfg)
    with TestClient(app) as restored:
        with app.state.engine.connect() as db:
            key = db.scalar(
                text("SELECT storage_key FROM raw_artifacts WHERE owner_id=:o"), {"o": owner}
            )
            assert key and LocalArchiveStore(target).get(key) == FIT.read_bytes()
            assert (
                db.scalar(
                    text("SELECT count(*) FROM activity_samples WHERE activity_id=:id"),
                    {"id": activity},
                )
                == samples
            )
        assert (
            restored.get(f"{API}/athletes/{owner}/diary/health", headers=other).status_code == 403
        )
        replay = restored.post(f"{API}/activities/upload", headers=headers, files=files)
        assert replay.status_code == 200 and replay.json()["id"] == activity
        items = restored.get(f"{API}/activities", headers=headers).json()["items"]
        assert [item["id"] for item in items] == [activity]
        assert restored.get(f"{API}/activities", headers=other).json()["items"] == []


def restore_copy(container: str, source: Path, target: Path) -> None:
    """Copy a quiescent fixture into a new database and a separate local archive."""
    run = ["docker", "exec", "-i", container]
    dump = subprocess.check_output([*run, "pg_dump", "-U", "postgres", "-Fc", "eh_test"])
    shutil.copytree(source, target)
    subprocess.run([*run, "createdb", "-U", "postgres", "eh_restored"], check=True)
    sql = [*run, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "postgres", "-d", "eh_restored"]
    subprocess.run([*sql, "-c", "CREATE EXTENSION IF NOT EXISTS timescaledb"], check=True)
    subprocess.run([*sql, "-c", "SELECT timescaledb_pre_restore()"], check=True)
    try:
        subprocess.run(
            [*run, "pg_restore", "-U", "postgres", "--exit-on-error", "-d", "eh_restored"],
            input=dump,
            check=True,
        )
    finally:
        subprocess.run([*sql, "-c", "SELECT timescaledb_post_restore()"], check=True)
