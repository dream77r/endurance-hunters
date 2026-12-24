"""idempotent intake, dedup/unmerge, triathlon stages, queue and Intervals.icu.

The FIT files under ``fixtures/`` are genuine files encoded by the Rust core; the
Rust test ``fit_activity_fixtures`` pins their decoded contract.
"""

from __future__ import annotations

import base64
import hashlib
import os
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import endurance_core
import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from sqlalchemy.orm import Session

from endurance_api.core.config import Settings
from endurance_api.main import create_app
from endurance_api.models.activity import Activity, RawArtifact
from endurance_api.services import ingestion, worker_queue
from endurance_api.services.intervals_bridge import INTERVALS_BASE
from endurance_api.services.storage import (
    ArtifactIntegrityError,
    LocalArchiveStore,
    S3ArchiveStore,
)

API = "/api/v1"
FIXTURES = Path(__file__).parent / "fixtures"
RUN_START = datetime(2026, 11, 10, 7, 0, tzinfo=UTC)


def fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def gpx_track(start: datetime, seconds: int, sport: str = "running") -> bytes:
    end = start + timedelta(seconds=seconds)
    stamp = "%Y-%m-%dT%H:%M:%SZ"

    def point(lat: str, at: datetime) -> str:
        return f'<trkpt lat="{lat}" lon="1"><time>{at.strftime(stamp)}</time></trkpt>'

    return (
        f"<gpx><trk><type>{sport}</type><trkseg>"
        f"{point('50', start)}{point('51', end)}</trkseg></trk></gpx>"
    ).encode()


def upload(client: TestClient, headers: dict[str, str], name: str, data: bytes):
    return client.post(
        f"{API}/activities/upload",
        headers=headers,
        files={"file": (name, data, "application/octet-stream")},
    )


def weekly(client: TestClient, headers: dict[str, str], start: str, end: str) -> dict:
    response = client.get(
        f"{API}/activities/summary/weekly",
        headers=headers,
        params={"start": start, "end": end},
    )
    assert response.status_code == 200, response.text
    return response.json()


def parse(stamp: str | None) -> datetime | None:
    return None if stamp is None else datetime.fromisoformat(stamp)


def test_fit_and_gpx_merge_then_unmerge_restores_both(
    client: TestClient, signup, database: Engine
) -> None:
    _, owner = signup("dedup")
    gpx = gpx_track(RUN_START, 300, "running")

    first = upload(client, owner, "garmin-run.fit", fixture("run_utc.fit"))
    assert first.status_code == 201, first.text
    fit_activity = first.json()
    assert fit_activity["sport"] == "run"
    assert parse(fit_activity["start_at"]) == RUN_START
    assert fit_activity["duration_sec"] == 300
    assert fit_activity["distance_m"] == 1500
    assert fit_activity["auto_share_blocked"] is False
    assert fit_activity["merged_into_id"] is None
    assert [link["source"] for link in fit_activity["source_links"]] == ["file"]
    assert fit_activity["source_links"][0]["format"] == "fit"

    second = upload(client, owner, "garmin-run.gpx", gpx)
    assert second.status_code == 201, second.text
    gpx_activity = second.json()
    assert gpx_activity["id"] != fit_activity["id"]
    assert gpx_activity["merged_into_id"] == fit_activity["id"]
    assert gpx_activity["source_links"][0]["format"] == "gpx"

    week = weekly(client, owner, "2026-11-09", "2026-11-16")
    assert [(w["week_start"], w["activity_count"], w["duration_sec"]) for w in week["weeks"]] == [
        ("2026-11-09", 1, 300)
    ]
    listing = client.get(f"{API}/activities", headers=owner).json()["items"]
    assert [item["id"] for item in listing] == [fit_activity["id"]]
    canonical = client.get(f"{API}/activities/{fit_activity['id']}", headers=owner).json()
    assert canonical["merged_activity_ids"] == [gpx_activity["id"]]

    unmerge = client.post(f"{API}/activities/{fit_activity['id']}/unmerge", headers=owner)
    assert unmerge.status_code == 200, unmerge.text
    assert unmerge.json()["unmerged"] == [gpx_activity["id"]]
    week = weekly(client, owner, "2026-11-09", "2026-11-16")
    assert week["weeks"][0]["activity_count"] == 2
    assert week["weeks"][0]["duration_sec"] == 600
    restored = client.get(f"{API}/activities/{gpx_activity['id']}", headers=owner).json()
    assert restored["merged_into_id"] is None
    assert parse(restored["start_at"]) == RUN_START
    assert restored["duration_sec"] == 300
    assert restored["distance_m"] is not None
    assert restored["source_links"][0]["format"] == "gpx"
    with database.connect() as db:
        # The source telemetry is kept server-side but never returned by the API.
        assert db.scalar(
            text(
                "SELECT count(*) FROM activity_samples "
                "WHERE activity_id = :id AND lat IS NOT NULL AND lon IS NOT NULL"
            ),
            {"id": gpx_activity["id"]},
        ) == 2

    # Re-importing the already imported file must keep the user's unmerge decision.
    repeat = upload(client, owner, "garmin-run.gpx", gpx)
    assert repeat.status_code == 200, repeat.text
    assert repeat.json()["id"] == gpx_activity["id"]
    assert repeat.json()["merged_into_id"] is None
    assert weekly(client, owner, "2026-11-09", "2026-11-16")["weeks"][0]["activity_count"] == 2

    copy = upload(client, owner, "garmin-run-copy.gpx", gpx)
    assert copy.status_code == 200
    assert copy.json()["id"] == gpx_activity["id"]
    with database.connect() as db:
        assert (
            db.scalar(
                text("SELECT count(*) FROM raw_artifacts WHERE owner_id = :owner"),
                {"owner": fit_activity["owner_id"]},
            )
            == 2
        )


def test_upload_requires_owner_and_isolates_athletes(client: TestClient, signup) -> None:
    assert client.post(f"{API}/activities/upload").status_code == 401
    alice, alice_headers = signup("alice-owner")
    bob, bob_headers = signup("bob-owner")
    data = fixture("run_utc.fit")
    mine = upload(client, alice_headers, "run.fit", data)
    assert mine.status_code == 201
    activity_id = mine.json()["id"]
    assert client.get(f"{API}/activities/{activity_id}", headers=bob_headers).status_code == 404
    assert client.post(
        f"{API}/activities/{activity_id}/unmerge", headers=bob_headers
    ).status_code in (403, 404)
    assert client.get(f"{API}/activities", headers=bob_headers).json()["items"] == []
    theirs = upload(client, bob_headers, "run.fit", data)
    assert theirs.status_code == 201
    assert theirs.json()["id"] != activity_id
    assert theirs.json()["owner_id"] == bob
    assert mine.json()["owner_id"] == alice
    assert len({mine.json()["id"], theirs.json()["id"]}) == 2


def test_winter_and_other_sports_keep_names_in_weekly_totals(
    client: TestClient, signup
) -> None:
    _, owner = signup("winter-weekly")
    start = datetime(2026, 11, 10, 8, 0, tzinfo=UTC)
    cases = [
        ("hockey", "hockey", 1800),
        ("nordic_ski", "nordic_ski", 3600),
        ("roller_ski", "roller_ski", 1200),
    ]
    for index, (raw, expected, seconds) in enumerate(cases):
        response = upload(
            client,
            owner,
            f"{expected}.gpx",
            gpx_track(start + timedelta(hours=index), seconds, raw),
        )
        assert response.status_code == 201, response.text
        assert response.json()["sport"] == expected
    week = weekly(client, owner, "2026-11-09", "2026-11-16")
    assert week["weeks"][0]["activity_count"] == 3
    assert week["weeks"][0]["duration_sec"] == 6600
    by_sport = {row["sport"]: row for row in week["weeks"][0]["by_sport"]}
    assert set(by_sport) == {"hockey", "nordic_ski", "roller_ski"}
    assert by_sport["hockey"]["duration_sec"] == 1800
    assert by_sport["nordic_ski"]["duration_sec"] == 3600
    assert by_sport["roller_ski"]["duration_sec"] == 1200


def test_triathlon_stages_count_race_only_once(client: TestClient, signup) -> None:
    _, owner = signup("triathlete")
    response = upload(client, owner, "race.fit", fixture("triathlon_utc.fit"))
    assert response.status_code == 201, response.text
    race = response.json()
    assert race["sport"] == "multisport"
    assert race["start_at"] is not None
    assert race["duration_sec"] == 300
    assert [segment["sport"] for segment in race["segments"]] == [
        "swim",
        "t1",
        "bike",
        "t2",
        "run",
    ]
    assert [segment["duration_sec"] for segment in race["segments"]] == [60, 60, 60, 60, 60]
    assert sum(segment["duration_sec"] for segment in race["segments"]) == race["duration_sec"]
    assert race["has_relative_stream"] is False
    week = weekly(client, owner, "2026-11-09", "2026-11-16")
    assert week["weeks"][0]["activity_count"] == 1
    assert week["weeks"][0]["duration_sec"] == 300
    assert week["weeks"][0]["by_sport"][0]["sport"] == "multisport"


def test_relative_fit_is_never_dated_or_time_matched(
    client: TestClient, signup, database: Engine
) -> None:
    _, owner = signup("relative")
    relative = upload(client, owner, "relative.fit", fixture("run_relative.fit"))
    assert relative.status_code == 201, relative.text
    body = relative.json()
    assert body["start_at"] is None
    assert body["duration_sec"] == 300
    assert body["has_relative_stream"] is True
    assert body["merged_into_id"] is None
    with database.connect() as db:
        stream = db.scalar(
            text("SELECT relative_stream FROM activities WHERE id = :id"), {"id": body["id"]}
        )
        assert len(stream["points"]) == 300
        assert stream["points"][0]["timestamp_offset_sec"] == 0
        assert stream["points"][299]["timestamp_offset_sec"] == 299
        # Relative samples cannot be placed on a timestamptz grid: keep them, don't fake UTC.
        assert db.scalar(
            text("SELECT count(*) FROM activity_samples WHERE activity_id = :id"),
            {"id": body["id"]},
        ) == 0
    same_wall_clock = upload(client, owner, "same-wall.gpx", gpx_track(RUN_START, 300))
    assert same_wall_clock.status_code == 201
    assert same_wall_clock.json()["merged_into_id"] is None
    assert weekly(client, owner, "2026-11-09", "2026-11-16")["weeks"][0]["activity_count"] == 1
    activities = client.get(f"{API}/activities", headers=owner).json()["items"]
    assert len(activities) == 2
    assert all(
        item["start_at"] is None or not item["start_at"].startswith("1970") for item in activities
    )


def test_intervals_import_keeps_attribution_and_strava_privacy(
    client: TestClient, signup, test_app
) -> None:
    _, owner = signup("intervals")
    requests: list[httpx.Request] = []
    payload = [
        {
            "id": "i1001",
            "start_date": "2026-11-11T06:00:00Z",
            "start_date_local": "2026-11-11T06:00:00",
            "type": "Ride",
            "name": "Endurance",
            "distance": 30000,
            "elapsed_time": 1800,
            "moving_time": 1750,
            "source": "GARMIN_CONNECT",
        },
        {
            "id": "i1002",
            "start_date": "2026-11-11T18:00:00Z",
            "start_date_local": "2026-11-11T18:00:00",
            "type": "Ride",
            "name": "Evening",
            "distance": 25000,
            "elapsed_time": 1800,
            "moving_time": 1700,
            "source": "STRAVA",
        },
        {"id": "i1003", "source": "STRAVA", "type": "Ride", "name": "Restricted stub"},
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(request)
        return httpx.Response(200, json=payload)

    test_app.state.intervals_transport = httpx.MockTransport(handler)
    body = {
        "athlete_id": "i42",
        "api_key": "secret-intervals-key",
        "oldest": "2026-11-09",
        "newest": "2026-11-16",
    }
    imported = client.post(f"{API}/integrations/intervals/import", headers=owner, json=body)
    assert imported.status_code == 200, imported.text
    result = imported.json()
    assert (result["imported"], result["existing"], result["skipped"]) == (2, 0, 1)
    assert "secret-intervals-key" not in imported.text
    assert requests[0].url.host == "intervals.icu"
    assert requests[0].url.path == "/api/v1/athlete/i42/activities"
    assert requests[0].url.params["oldest"] == "2026-11-09"
    scheme, encoded = requests[0].headers["authorization"].split(" ")
    assert scheme == "Basic"
    assert base64.b64decode(encoded).decode() == "API_KEY:secret-intervals-key"
    by_external = {
        item["source_links"][0]["external_id"]: item for item in result["activities"]
    }
    garmin = by_external["i1001"]
    strava = by_external["i1002"]
    assert garmin["source_links"][0]["source"] == "intervals_icu"
    assert garmin["auto_share_blocked"] is False
    assert "Intervals.icu" in garmin["source_links"][0]["attribution"]
    assert strava["source_links"][0]["source"] == "strava_api"
    assert strava["source_links"][0]["private"] is True
    assert strava["auto_share_blocked"] is True
    assert strava["auto_share_reason"] == "strava_api"

    again = client.post(f"{API}/integrations/intervals/import", headers=owner, json=body)
    assert again.status_code == 200
    assert (again.json()["imported"], again.json()["existing"]) == (0, 2)
    assert weekly(client, owner, "2026-11-09", "2026-11-16")["weeks"][0]["activity_count"] == 2

    # A public GPX duplicating the Strava ride merges into it and inherits its privacy.
    duplicate = upload(
        client,
        owner,
        "evening.gpx",
        gpx_track(datetime(2026, 11, 11, 18, 0, tzinfo=UTC), 1800, "cycling"),
    )
    assert duplicate.status_code == 201
    assert duplicate.json()["merged_into_id"] == strava["id"]
    canonical_response = client.get(f"{API}/activities/{strava['id']}", headers=owner)
    canonical = canonical_response.json()
    assert canonical["auto_share_blocked"] is True
    assert canonical["merged_activity_ids"] == [duplicate.json()["id"]]
    merged_response = client.get(f"{API}/activities/{duplicate.json()['id']}", headers=owner)
    merged_child = merged_response.json()
    assert merged_child["auto_share_blocked"] is False
    assert weekly(client, owner, "2026-11-09", "2026-11-16")["weeks"][0]["activity_count"] == 2

    unmerged = client.post(f"{API}/activities/{strava['id']}/unmerge", headers=owner)
    assert unmerged.status_code == 200
    assert client.get(f"{API}/activities/{strava['id']}", headers=owner).json()[
        "auto_share_blocked"
    ] is True
    assert client.get(f"{API}/activities/{duplicate.json()['id']}", headers=owner).json()[
        "auto_share_blocked"
    ] is False
    # No raw GPS telemetry or secrets on the wire.
    for response in (imported, canonical_response, merged_response):
        assert "points" not in response.text
        assert '"lat"' not in response.text


def test_archive_is_immutable_content_addressed_and_verified(
    client: TestClient, signup, database: Engine, artifact_dir: Path
) -> None:
    _, owner = signup("archive")
    data = fixture("run_utc.fit")
    digest = hashlib.sha256(data).hexdigest()
    response = upload(client, owner, "run.fit", data)
    assert response.status_code == 201
    files = [path for path in artifact_dir.rglob("*.zst") if digest in path.name]
    assert len(files) == 1 and digest in files[0].name
    assert files[0].read_bytes()[:4] == b"\x28\xb5\x2f\xfd"
    store = LocalArchiveStore(artifact_dir)
    with database.connect() as db:
        row = db.execute(
            text(
                "SELECT sha256, byte_size, storage_key, compression, media_type "
                "FROM raw_artifacts WHERE owner_id = :owner"
            ),
            {"owner": response.json()["owner_id"]},
        ).one()
        assert bytes(row.sha256) == bytes.fromhex(digest)
        assert row.byte_size == len(data)
        assert (row.compression, row.media_type) == ("zstd", "fit")
    assert store.get(row.storage_key) == data
    sample = files[0]
    original = sample.read_bytes()
    sample.chmod(0o640)
    sample.write_bytes(original[: len(original) // 2])
    with pytest.raises(ArtifactIntegrityError):
        store.get(row.storage_key)
    sample.write_bytes(original)
    with database.begin() as db, pytest.raises(Exception, match="immutable"):
        db.execute(
            text("UPDATE raw_artifacts SET byte_size = byte_size + 1 WHERE owner_id = :owner"),
            {"owner": response.json()["owner_id"]},
        )


class PreconditionFailed(Exception):
    """Stands in for the S3 412 answer to a conditional PUT."""

    response = {"Error": {"Code": "PreconditionFailed"}}


class FakeS3:
    """Stands in for the AWS S3 boundary; no network or credentials."""

    def __init__(self) -> None:
        self.objects: dict[tuple[str, str], bytes] = {}
        self.calls: list[tuple[str, str, str]] = []
        self.puts = 0
        self.gate: threading.Barrier | None = None
        self.lock = threading.Lock()

    def head_object(self, *, Bucket: str, Key: str, **_: object) -> dict[str, str]:
        self.calls.append(("head", Bucket, Key))
        if self.gate is not None:
            self.gate.wait(5)
        if (Bucket, Key) not in self.objects:
            raise KeyError(Key)
        return {"Key": Key}

    def put_object(
        self,
        *,
        Bucket: str,
        Key: str,
        Body: bytes,
        ContentType: str,
        IfNoneMatch: str | None = None,
        **_: object,
    ) -> dict[str, str]:
        self.calls.append(("put", Bucket, Key))
        with self.lock:
            if IfNoneMatch == "*" and (Bucket, Key) in self.objects:
                raise PreconditionFailed(Key)
            self.objects[(Bucket, Key)] = Body
            self.puts += 1
        return {"Key": Key}

    def get_object(self, *, Bucket: str, Key: str, **_: object) -> dict[str, bytes]:
        self.calls.append(("get", Bucket, Key))
        return {"Body": self.objects[(Bucket, Key)]}


def test_s3_store_roundtrip_against_a_simulated_aws_boundary() -> None:
    fake = FakeS3()
    store = S3ArchiveStore(bucket="eh-artifacts", prefix="raw", client=fake)
    data = fixture("triathlon_utc.fit")
    digest = hashlib.sha256(data).hexdigest()
    key = store.put(digest, data, "fit")
    assert key == f"raw/{digest[:2]}/{digest[2:4]}/{digest}.fit.zst"
    body = fake.objects[("eh-artifacts", key)]
    assert body[:4] == b"\x28\xb5\x2f\xfd"
    assert body != data
    assert store.get(key) == data
    assert [call[0] for call in fake.calls] == ["head", "put", "get"]
    fake.objects[("eh-artifacts", key)] = body[: len(body) // 2]
    with pytest.raises(ArtifactIntegrityError):
        store.get(key)


def test_s3_backend_starts_from_the_locked_runtime() -> None:
    settings = replace(
        Settings.from_env(),
        artifact_store="s3",
        s3_bucket="test-artifacts",
        s3_endpoint_url="http://127.0.0.1:9",
        s3_access_key_id="synthetic",
        s3_secret_access_key="synthetic",
    )
    with TestClient(create_app(settings=settings)) as client:
        assert client.get(f"{API}/health").status_code == 200


@pytest.mark.parametrize(
    "api_key", ["test-key-" * 80, {"token": "test-key-marker"}], ids=["too-long", "wrong-type"]
)
def test_intervals_validation_does_not_echo_the_key(
    client: TestClient, signup, api_key: object
) -> None:
    _, headers = signup(f"invalid-intervals-{uuid4().hex[:8]}")
    response = client.post(
        f"{API}/integrations/intervals/import",
        headers=headers,
        json={
            "athlete_id": "i1",
            "api_key": api_key,
            "oldest": "2026-11-09",
            "newest": "2026-11-16",
        },
    )
    assert response.status_code == 422
    assert "test-key-" not in response.text


def test_upload_decodes_once(client: TestClient, signup, monkeypatch) -> None:
    _, headers = signup("decode-once")
    decode = endurance_core.decode_activity_bytes
    calls = 0

    def counted(data, media_type):
        nonlocal calls
        calls += 1
        return decode(data, media_type)

    monkeypatch.setattr(endurance_core, "decode_activity_bytes", counted)
    assert upload(client, headers, "run.fit", fixture("run_utc.fit")).status_code == 201
    assert calls == 1


def test_upload_retries_automatically_after_backoff(
    signup, database: Engine, test_app, artifact_dir: Path, monkeypatch
) -> None:
    owner, headers = signup("automatic-retry")
    monkeypatch.setenv("INGESTION_WORKER", "true")
    monkeypatch.setenv("DATABASE_URL", database.url.render_as_string(hide_password=False))
    monkeypatch.setenv("SECRET_KEY", test_app.state.settings.secret_key)
    monkeypatch.setenv("STORAGE_LOCAL_PATH", str(artifact_dir))
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    process = worker_queue.process_artifact
    attempts: list[threading.Thread] = []

    def transient(db, store, owner_id, *args, **kwargs):
        if owner_id == UUID(owner):
            attempts.append(threading.current_thread())
            if len(attempts) == 1:
                raise RuntimeError("temporary failure")
        return process(db, store, owner_id, *args, **kwargs)

    monkeypatch.setattr(worker_queue, "process_artifact", transient)
    params = {"owner": owner}
    with TestClient(create_app()) as http:
        assert upload(http, headers, "run.fit", fixture("run_utc.fit")).status_code == 503
        with database.connect() as db:
            job = db.execute(text("""
                SELECT status, attempts, available_at > clock_timestamp() AS delayed
                FROM ingestion_jobs WHERE owner_id = :owner
            """), params).one()
            assert job == ("pending", 1, True)
        deadline = time.monotonic() + 17
        while True:
            with database.connect() as db:
                result = db.execute(text("""
                    SELECT j.status, j.attempts, j.result_activity_id = a.id AS linked,
                           j.locked_by, j.last_error, j.updated_at >= j.available_at AS due
                    FROM ingestion_jobs j LEFT JOIN activities a ON a.owner_id = j.owner_id
                    WHERE j.owner_id = :owner
                """), params).one()
            if result.status == "done" or time.monotonic() >= deadline:
                break
            time.sleep(0.1)
        assert result == ("done", 2, True, None, None, True)
        assert len(attempts) == 2
        assert attempts[1].is_alive()
    assert not attempts[1].is_alive()


def test_queue_skips_locked_rows_and_retries_without_redis(
    client: TestClient, signup, database: Engine, artifact_dir: Path, monkeypatch
) -> None:
    owner, headers = signup("queue")
    store = LocalArchiveStore(artifact_dir)
    data = fixture("run_utc.fit")
    digest = hashlib.sha256(data).hexdigest()
    key = store.put(digest, data, "fit")
    with Session(database) as db, db.begin():
        artifact_id = db.execute(
            text(
                "INSERT INTO raw_artifacts "
                "(owner_id, sha256, media_type, byte_size, compression, "
                "storage_backend, storage_key) "
                "VALUES (:owner, decode(:sha, 'hex'), 'fit', :size, "
                "'zstd', 'local', :key) RETURNING id"
            ),
            {"owner": owner, "sha": digest, "size": len(data), "key": key},
        ).scalar_one()
        first = worker_queue.enqueue(db, owner, artifact_id, dedupe_key="manual:first")
        second = worker_queue.enqueue(db, owner, artifact_id, dedupe_key="manual:second")

    claimed: list[UUID] = []
    locked = threading.Event()
    proceed = threading.Event()

    def hold_first() -> None:
        with Session(database) as db, db.begin():
            job = worker_queue.claim(db, f"worker-a-{uuid4().hex[:8]}")
            assert job is not None
            claimed.append(job.id)
            locked.set()
            assert proceed.wait(10)

    def claim_second() -> None:
        assert locked.wait(10)
        with Session(database) as db, db.begin():
            job = worker_queue.claim(db, f"worker-b-{uuid4().hex[:8]}")
            assert job is not None
            claimed.append(job.id)

    first_thread = threading.Thread(target=hold_first)
    second_thread = threading.Thread(target=claim_second)
    first_thread.start()
    second_thread.start()
    assert locked.wait(10)
    proceed.set()
    first_thread.join(10)
    second_thread.join(10)
    assert sorted(claimed) == sorted([first, second])

    # Lease recovery: a job left running by a crashed worker becomes claimable.
    with Session(database) as db, db.begin():
        db.execute(
            text(
                "UPDATE ingestion_jobs SET status = 'pending', attempts = 0, "
                "locked_at = NULL, locked_by = NULL, available_at = clock_timestamp() "
                "WHERE id = ANY(:ids)"
            ),
            {"ids": [first, second]},
        )
    with Session(database) as db, db.begin():
        job = worker_queue.claim(db, "worker-c")
    assert job is not None
    original = worker_queue.process_artifact
    monkeypatch.setattr(
        worker_queue,
        "process_artifact",
        lambda *args, **kwargs: (_ for _ in ()).throw(RuntimeError("boom")),
    )
    with Session(database) as db, db.begin():
        worker_queue.run_job(db, store, job)
    with database.connect() as db:
        row = db.execute(
            text("SELECT status, attempts, last_error FROM ingestion_jobs WHERE id = :id"),
            {"id": job.id},
        ).one()
    assert row.status == "pending" and row.attempts == 1 and "boom" in row.last_error
    assert client.get(f"{API}/activities", headers=headers).json()["items"] == []

    monkeypatch.setattr(worker_queue, "process_artifact", original)
    with Session(database) as db, db.begin():
        job = worker_queue.claim(db, "worker-d")
    assert job is not None
    with Session(database) as db, db.begin():
        assert worker_queue.run_job(db, store, job) is not None
    with database.connect() as db:
        assert db.scalar(
            text("SELECT count(*) FROM activities WHERE owner_id = :owner"), {"owner": owner}
        ) == 1
        assert db.scalar(
            text(
                "SELECT count(*) FROM activity_samples s JOIN activities a ON a.id = s.activity_id "
                "WHERE a.owner_id = :owner"
            ),
            {"owner": owner},
        ) == 300

    # A repeated run of an already linked artifact stays idempotent.
    with Session(database) as db, db.begin():
        repeat = worker_queue.enqueue(db, owner, artifact_id, dedupe_key="manual:repeat")
    with Session(database) as db, db.begin():
        job = worker_queue.claim(db, "worker-e")
        assert job is not None and job.id == repeat
        worker_queue.run_job(db, store, job)
    with database.connect() as db:
        assert db.scalar(
            text("SELECT count(*) FROM activities WHERE owner_id = :owner"), {"owner": owner}
        ) == 1


def test_concurrent_ingestion_creates_one_visible_activity(
    signup, database: Engine, artifact_dir: Path
) -> None:
    owner, _ = signup("concurrent-owner")
    store = LocalArchiveStore(artifact_dir)
    files = [fixture("run_utc.fit"), gpx_track(RUN_START, 300)]
    media = ["fit", "gpx"]
    artifact_ids: list[UUID] = []
    for data, media_type in zip(files, media, strict=True):
        with Session(database) as db, db.begin():
            artifact, _ = ingestion.archive_artifact(db, store, owner, data, media_type)
            artifact_ids.append(artifact.id)

    barrier = threading.Barrier(2)
    results: list[tuple[Activity, bool]] = []

    def ingest(artifact_id: UUID) -> None:
        with Session(database) as db, db.begin():
            artifact = db.get(RawArtifact, artifact_id)
            assert artifact is not None
            barrier.wait(10)
            results.append(ingestion.ingest_artifact(db, store, artifact, "race"))

    threads = [threading.Thread(target=ingest, args=(one,)) for one in artifact_ids]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(20)
    assert len(results) == 2
    with database.connect() as db:
        rows = db.execute(
            text("SELECT id, merged_into_id FROM activities WHERE owner_id = :owner"),
            {"owner": owner},
        ).all()
        assert len(rows) == 2
        assert len([row for row in rows if row.merged_into_id is None]) == 1
        assert len([row for row in rows if row.merged_into_id is not None]) == 1


def test_upload_rejects_undecodable_and_unknown_files(
    client: TestClient, signup, database: Engine, artifact_dir: Path
) -> None:
    owner, headers = signup("badfiles")
    assert upload(client, headers, "broken.fit", b"not a fit file").status_code == 422
    assert upload(client, headers, "notes.pdf", b"%PDF-1.7").status_code == 422
    assert client.get(
        f"{API}/activities/summary/weekly", headers=headers, params={"start": "x", "end": "y"}
    ).status_code == 422
    # The original is fixed before decoding: the rejected file is already archived.
    with database.connect() as db:
        key = db.scalar(
            text("SELECT storage_key FROM raw_artifacts WHERE owner_id = :owner"), {"owner": owner}
        )
        assert db.scalar(
            text("SELECT count(*) FROM ingestion_jobs WHERE owner_id = :owner"), {"owner": owner}
        ) == 0
    assert LocalArchiveStore(artifact_dir).get(key) == b"not a fit file"


def test_upload_failure_keeps_the_archive_and_a_retryable_job(
    client: TestClient, signup, database: Engine, artifact_dir: Path, monkeypatch
) -> None:
    owner, headers = signup("inline-retry")
    original = worker_queue.run_job
    monkeypatch.setattr(worker_queue, "run_job", lambda *args, **kwargs: None)
    failed = upload(client, headers, "run.fit", fixture("run_utc.fit"))
    assert failed.status_code == 503
    monkeypatch.setattr(worker_queue, "run_job", original)
    with database.connect() as db:
        job = db.execute(
            text(
                "SELECT status, attempts FROM ingestion_jobs WHERE owner_id = :owner"
            ),
            {"owner": owner},
        ).one()
        assert job.status == "pending" and job.attempts == 1
        assert db.scalar(
            text("SELECT count(*) FROM raw_artifacts WHERE owner_id = :owner"),
            {"owner": owner},
        ) == 1
        assert db.scalar(
            text("SELECT count(*) FROM activities WHERE owner_id = :owner"), {"owner": owner}
        ) == 0
        # Simulate the backoff window passing, then let the worker finish the job.
        db.execute(
            text(
                "UPDATE ingestion_jobs SET available_at = clock_timestamp() "
                "WHERE owner_id = :owner"
            ),
            {"owner": owner},
        )
        db.commit()
    store = LocalArchiveStore(artifact_dir)
    assert worker_queue.drain(database, store, "worker-retry", max_jobs=1) == 1
    with database.connect() as db:
        assert db.scalar(
            text("SELECT count(*) FROM activities WHERE owner_id = :owner"), {"owner": owner}
        ) == 1
        assert db.scalar(
            text("SELECT status FROM ingestion_jobs WHERE owner_id = :owner"), {"owner": owner}
        ) == "done"


def test_ingestion_helpers_are_importable_for_the_worker() -> None:
    assert ingestion.NORMALIZED_SPORTS["Swim"] == "swim"
    assert worker_queue.POLL_SECONDS > 0
    assert INTERVALS_BASE == "https://intervals.icu"


def test_local_archive_publishes_only_complete_bytes(artifact_dir: Path, monkeypatch) -> None:
    """A second writer must never observe the half-written frame of the first."""
    from endurance_api.services import storage as storage_module

    store = LocalArchiveStore(artifact_dir)
    data = fixture("run_utc.fit")
    digest = hashlib.sha256(data).hexdigest()
    real_open = os.open
    writing = threading.Event()
    release = threading.Event()
    calls: list[int] = []

    def slow_open(*args, **kwargs) -> int:
        fd = real_open(*args, **kwargs)
        if not calls:
            calls.append(fd)
            writing.set()
            assert release.wait(10)
        return fd

    monkeypatch.setattr(storage_module.os, "open", slow_open)
    errors: list[Exception] = []
    keys: list[str] = []

    def writer() -> None:
        try:
            keys.append(store.put(digest, data, "fit"))
        except Exception as exc:  # recorded so the main thread reports the race
            errors.append(exc)

    thread = threading.Thread(target=writer)
    thread.start()
    assert writing.wait(10)
    keys.append(store.put(digest, data, "fit"))
    release.set()
    thread.join(20)
    assert not errors, errors
    assert len(set(keys)) == 1
    assert store.get(keys[0]) == data


def test_s3_archive_issues_one_conditional_write_under_concurrency() -> None:
    fake = FakeS3()
    fake.gate = threading.Barrier(2)
    store = S3ArchiveStore(bucket="eh-artifacts", prefix="raw", client=fake)
    data = fixture("triathlon_utc.fit")
    digest = hashlib.sha256(data).hexdigest()
    errors: list[Exception] = []
    keys: list[str] = []

    def writer() -> None:
        try:
            keys.append(store.put(digest, data, "fit"))
        except Exception as exc:
            errors.append(exc)

    threads = [threading.Thread(target=writer) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(20)
    assert not errors, errors
    assert len(set(keys)) == 1
    assert fake.puts == 1
    assert store.get(keys[0]) == data


def test_unmerge_waits_for_a_concurrent_import_of_the_same_athlete(
    signup, database: Engine, artifact_dir: Path, monkeypatch
) -> None:
    owner, _ = signup("unmerge-race")
    store = LocalArchiveStore(artifact_dir)
    ids: list[UUID] = []
    for data, media_type in (
        (fixture("run_utc.fit"), "fit"),
        (gpx_track(RUN_START, 300), "gpx"),
    ):
        with Session(database) as db, db.begin():
            artifact, _ = ingestion.archive_artifact(db, store, owner, data, media_type)
            activity, _ = ingestion.ingest_artifact(db, store, artifact, "race")
            ids.append(activity.id)
    with Session(database) as db, db.begin():
        third_artifact, _ = ingestion.archive_artifact(
            db, store, owner, gpx_track(RUN_START + timedelta(seconds=5), 300), "gpx"
        )
        third_id = third_artifact.id

    selected = threading.Event()
    release = threading.Event()
    original = ingestion.apply_dedup

    def paused_apply(db, activity):
        assert db.execute(ingestion.dedup_candidates(db, activity)).scalars().first() is not None
        selected.set()
        assert release.wait(10)
        return original(db, activity)

    monkeypatch.setattr(ingestion, "apply_dedup", paused_apply)
    imported: dict[str, UUID] = {}

    def import_third() -> None:
        with Session(database) as db, db.begin():
            artifact = db.get(RawArtifact, third_id)
            assert artifact is not None
            activity, _ = ingestion.ingest_artifact(db, store, artifact, "third")
            imported["id"] = activity.id

    restored: dict[str, list[UUID]] = {}
    finished = threading.Event()

    def run_unmerge() -> None:
        with Session(database) as db, db.begin():
            restored["ids"] = ingestion.unmerge(db, owner, ids[0]) or []
        finished.set()

    importer = threading.Thread(target=import_third)
    importer.start()
    assert selected.wait(10)
    merger = threading.Thread(target=run_unmerge)
    merger.start()
    try:
        time.sleep(0.5)
        # Unmerge must not overtake the import: it takes the same owner lock.
        assert not finished.is_set()
    finally:
        release.set()
    importer.join(20)
    merger.join(20)
    assert finished.is_set()
    assert sorted(restored["ids"]) == sorted([ids[1], imported["id"]])
    with database.connect() as db:
        rows = db.execute(
            text(
                "SELECT merged_into_id, merge_suppressed FROM activities WHERE owner_id = :owner"
            ),
            {"owner": owner},
        ).all()
    assert len(rows) == 3
    assert all(row.merged_into_id is None for row in rows)
    assert all(row.merge_suppressed for row in rows)


def test_a_stale_claim_cannot_reopen_a_finished_job(
    signup, database: Engine, artifact_dir: Path
) -> None:
    owner, _ = signup("stale-claim")
    store = LocalArchiveStore(artifact_dir)
    with Session(database) as db, db.begin():
        artifact, _ = ingestion.archive_artifact(db, store, owner, fixture("run_utc.fit"), "fit")
        job_id = worker_queue.enqueue(db, owner, artifact.id, dedupe_key="stale:one")
    with Session(database) as db, db.begin():
        stale = worker_queue.claim(db, "worker-stale")
        assert stale is not None and stale.id == job_id
    with Session(database) as db, db.begin():
        db.execute(
            text(
                "UPDATE ingestion_jobs SET locked_at = clock_timestamp() - interval '10 minutes' "
                "WHERE id = :id"
            ),
            {"id": job_id},
        )
    with Session(database) as db, db.begin():
        fresh = worker_queue.claim(db, "worker-fresh")
        assert fresh is not None and fresh.id == job_id and fresh.attempts == 2
        activity_id = worker_queue.run_job(db, store, fresh)
    assert activity_id is not None
    with Session(database) as db, db.begin():
        assert worker_queue.fail(db, stale, "late failure") is False
    with database.connect() as db:
        row = db.execute(
            text(
                "SELECT status, attempts, result_activity_id, last_error "
                "FROM ingestion_jobs WHERE id = :id"
            ),
            {"id": job_id},
        ).one()
    assert (row.status, row.attempts) == ("done", 2)
    assert row.result_activity_id == activity_id
    assert row.last_error is None


def test_upload_retry_after_inline_failure_completes_the_job(
    client: TestClient, signup, database: Engine, monkeypatch
) -> None:
    owner, headers = signup("inline-settle")
    original = worker_queue.run_job
    monkeypatch.setattr(worker_queue, "run_job", lambda *args, **kwargs: None)
    assert upload(client, headers, "run.fit", fixture("run_utc.fit")).status_code == 503
    monkeypatch.setattr(worker_queue, "run_job", original)
    retried = upload(client, headers, "run.fit", fixture("run_utc.fit"))
    assert retried.status_code == 200, retried.text
    with database.connect() as db:
        row = db.execute(
            text("SELECT status, result_activity_id FROM ingestion_jobs WHERE owner_id = :owner"),
            {"owner": owner},
        ).one()
    assert row.status == "done"
    assert str(row.result_activity_id) == retried.json()["id"]


def test_upload_retry_holds_the_queue_row_before_locking_the_owner(
    client: TestClient, signup, database: Engine, monkeypatch
) -> None:
    owner, headers = signup("retry-lock-order")
    original_run = worker_queue.run_job
    monkeypatch.setattr(worker_queue, "run_job", lambda *args, **kwargs: None)
    data = fixture("run_utc.fit")
    assert upload(client, headers, "run.fit", data).status_code == 503
    monkeypatch.setattr(worker_queue, "run_job", original_run)
    with database.begin() as db:
        db.execute(
            text(
                "UPDATE ingestion_jobs "
                "SET available_at = clock_timestamp() + interval '30 minutes' "
                "WHERE owner_id = :owner"
            ),
            {"owner": owner},
        )

    original_lock = ingestion.lock_owner
    owner_locked = threading.Event()
    proceed = threading.Event()

    def pause_with_owner_locked(db: Session, owner_id: UUID) -> None:
        original_lock(db, owner_id)
        owner_locked.set()
        assert proceed.wait(10)

    monkeypatch.setattr(ingestion, "lock_owner", pause_with_owner_locked)
    with ThreadPoolExecutor(max_workers=1) as pool:
        retry = pool.submit(upload, client, headers, "run.fit", data)
        try:
            assert owner_locked.wait(5)
            with database.begin() as db:
                # Observe row availability independently of the active backoff timer.
                unlocked = db.scalar(
                    text(
                        "SELECT id FROM ingestion_jobs "
                        "WHERE owner_id = :owner FOR UPDATE SKIP LOCKED"
                    ),
                    {"owner": owner},
                )
        finally:
            proceed.set()
        response = retry.result(timeout=10)
    assert unlocked is None, "A worker could take the row while the retry holds the owner lock"
    assert response.status_code == 200


def test_worker_cli_drains_once_and_exits_zero(
    signup, database: Engine, artifact_dir: Path, monkeypatch
) -> None:
    owner, _ = signup("worker-cli")
    store = LocalArchiveStore(artifact_dir)
    with Session(database) as db, db.begin():
        artifact, _ = ingestion.archive_artifact(db, store, owner, fixture("run_utc.fit"), "fit")
        job_id = worker_queue.enqueue(db, owner, artifact.id, dedupe_key="cli:one")
    monkeypatch.setenv(
        "DATABASE_URL", database.url.render_as_string(hide_password=False)
    )
    monkeypatch.setenv("STORAGE_BACKEND", "local")
    monkeypatch.setenv("STORAGE_LOCAL_PATH", str(artifact_dir))
    from endurance_api import worker

    assert worker.main(["--once"]) == 0
    with database.connect() as db:
        row = db.execute(
            text("SELECT status, result_activity_id FROM ingestion_jobs WHERE id = :id"),
            {"id": job_id},
        ).one()
    assert row.status == "done"
    assert row.result_activity_id is not None
