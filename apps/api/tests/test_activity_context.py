"""Condition tags, session RPE and interval RPE across HTTP, MCP and migration 0023."""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from test_mcp_and_scoped_tokens import call, issue
from test_migration_0005 import run_alembic, tables

API = "/api/v1"
STATE = f"{API}/state-window"


def put_checkin(client: TestClient, headers: dict[str, str], **body):
    return client.put(f"{STATE}/checkin", headers=headers, json=body)


def insert_activity(database, owner_id: str, name: str = "Intervals") -> str:
    with database.begin() as db:
        return db.scalar(
            text(
                "INSERT INTO activities (owner_id, sport, name, duration_sec) "
                "VALUES (:owner, 'run', :name, 1800) RETURNING id"
            ),
            {"owner": owner_id, "name": name},
        )


def test_checkin_tags_are_normalized_limited_and_exposed_to_mcp(client, signup):
    owner, headers = signup("tags-checkin")
    day = "2026-12-10"

    saved = put_checkin(
        client,
        headers,
        date=day,
        fatigue=3,
        sleep_quality=4,
        note="windy morning",
        tags=[" Heat ", "travel", "heat", "Late_Meal"],
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["tags"] == ["heat", "travel", "late_meal"]

    read = client.get(f"{STATE}/checkin", headers=headers, params={"date": day})
    assert read.json()["tags"] == ["heat", "travel", "late_meal"]
    state = client.get(STATE, headers=headers, params={"date": day}).json()
    assert state["checkin"]["tags"] == ["heat", "travel", "late_meal"]

    _, auth = issue(client, headers, ["read:wellness"])
    result = call(client, auth, "get_state_window", date=day)
    assert result.status_code == 200
    payload = result.json()["result"]["structuredContent"]
    assert payload["checkin"]["tags"] == ["heat", "travel", "late_meal"]

    # A repeat check-in replaces tags; old clients without the field get [].
    replaced = put_checkin(client, headers, date=day, fatigue=2)
    assert replaced.status_code == 200
    assert replaced.json()["tags"] == []

    too_many = put_checkin(
        client, headers, date="2026-12-11", fatigue=3,
        tags=[f"tag{index}" for index in range(13)],
    )
    assert too_many.status_code == 422
    assert too_many.json()["detail"] == "Invalid state window input"
    assert put_checkin(
        client, headers, date="2026-12-11", fatigue=3, tags=["secret-validation-sentinel" * 2]
    ).status_code == 422
    for bad in ([""], ["has space"], ["-leading"], ["bad/slash"]):
        response = put_checkin(client, headers, date="2026-12-11", fatigue=3, tags=bad)
        assert response.status_code == 422, bad
        assert "secret-validation-sentinel" not in response.text


def test_activity_context_patch_validation_owner_isolation_and_mcp(client, signup, database):
    owner_id, owner = signup("context-owner")
    _, stranger = signup("context-stranger")
    activity_id = insert_activity(database, owner_id)

    patched = client.patch(
        f"{API}/activities/{activity_id}/context",
        headers=owner,
        json={
            "tags": [" Heat ", "Treadmill", "heat"],
            "rpe": 7,
            "interval_rpe": [
                {"label": " 4th interval ", "offset_sec": 600, "rpe": 9},
                {"rpe": 8},
            ],
        },
    )
    assert patched.status_code == 200, patched.text
    body = patched.json()
    assert body["tags"] == ["heat", "treadmill"]
    assert body["rpe"] == 7
    assert body["interval_rpe"] == [
        {"label": "4th interval", "offset_sec": 600, "rpe": 9},
        {"rpe": 8},
    ]

    read = client.get(f"{API}/activities/{activity_id}", headers=owner)
    assert read.json()["tags"] == ["heat", "treadmill"]
    assert read.json()["rpe"] == 7
    listed = client.get(f"{API}/activities", headers=owner).json()["items"]
    assert any(item["id"] == str(activity_id) and item["rpe"] == 7 for item in listed)

    _, history_auth = issue(client, owner, ["read:activities"])
    history = call(client, history_auth, "get_training_history")
    assert history.status_code == 200
    row = next(
        item for item in history.json()["result"]["structuredContent"]["activities"]
        if item["id"] == str(activity_id)
    )
    assert row["tags"] == ["heat", "treadmill"]
    assert row["rpe"] == 7
    assert row["interval_rpe"] == [
        {"label": "4th interval", "offset_sec": 600, "rpe": 9},
        {"rpe": 8},
    ]

    # Partial PATCH keeps omitted fields intact.
    only_tags = client.patch(
        f"{API}/activities/{activity_id}/context", headers=owner, json={"tags": ["altitude"]}
    )
    assert only_tags.status_code == 200
    assert only_tags.json()["tags"] == ["altitude"]
    assert only_tags.json()["rpe"] == 7
    assert len(only_tags.json()["interval_rpe"]) == 2

    # Explicit null clears optional values; missing RPE is None, never 0.
    cleared = client.patch(
        f"{API}/activities/{activity_id}/context",
        headers=owner,
        json={"tags": [], "rpe": None, "interval_rpe": None},
    )
    assert cleared.status_code == 200
    assert cleared.json()["tags"] == []
    assert cleared.json()["rpe"] is None
    assert cleared.json()["interval_rpe"] is None

    # Owner isolation: another athlete gets 404 and cannot overwrite the row.
    foreign = client.patch(
        f"{API}/activities/{activity_id}/context",
        headers=stranger,
        json={"tags": ["heat"], "rpe": 10, "interval_rpe": [{"rpe": 10}]},
    )
    assert foreign.status_code == 404
    assert client.get(f"{API}/activities/{activity_id}", headers=owner).json()["rpe"] is None
    assert client.patch(
        f"{API}/activities/{activity_id}/context", json={"tags": ["heat"]}
    ).status_code == 401

    # Validation rejects out-of-range RPE, interval entries and tag limits.
    invalid_payloads = [
        {"rpe": 0},
        {"rpe": 11},
        {"interval_rpe": [{"rpe": 0}]},
        {"interval_rpe": [{"rpe": 11}]},
        {"interval_rpe": [{"rpe": 5, "offset_sec": -1}]},
        {"tags": [f"tag{index}" for index in range(13)]},
        {"tags": ["x" * 33]},
    ]
    for payload in invalid_payloads:
        response = client.patch(
            f"{API}/activities/{activity_id}/context", headers=owner, json=payload
        )
        assert response.status_code == 422, payload


def test_migration_0023_adds_defaults_and_reverses(database):
    name = "eh_mig23_" + uuid4().hex
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as db:
        db.execute(text(f'CREATE DATABASE "{name}"'))
    engine = create_engine(database.url.set(database=name), hide_parameters=True)
    url = engine.url.render_as_string(hide_password=False)
    try:
        run_alembic(url, "upgrade", "0022")
        with engine.begin() as db:
            owner = db.scalar(
                text(
                    "INSERT INTO users(email,password_hash) "
                    "VALUES ('mig23@example.org','test') RETURNING id"
                )
            )
            db.execute(
                text(
                    "INSERT INTO subjective_checkins(owner_id,local_date,fatigue,note) "
                    "VALUES (:owner,'2026-12-01',3,'existing')"
                ),
                {"owner": owner},
            )
            activity = db.scalar(
                text(
                    "INSERT INTO activities(owner_id,sport,name,duration_sec) "
                    "VALUES (:owner,'run','Existing',1800) RETURNING id"
                ),
                {"owner": owner},
            )
            columns = {
                row[0]
                for row in db.execute(
                    text(
                        "SELECT column_name FROM information_schema.columns "
                        "WHERE table_name IN ('subjective_checkins','activities')"
                    )
                )
            }
            assert {"tags", "rpe", "interval_rpe"}.isdisjoint(columns)

        run_alembic(url, "upgrade", "0023")
        with engine.begin() as db:
            checkin = db.execute(
                text("SELECT tags FROM subjective_checkins WHERE owner_id=:owner"),
                {"owner": owner},
            ).one()
            assert checkin.tags == []
            activity_row = db.execute(
                text(
                    "SELECT tags, rpe, interval_rpe FROM activities WHERE id=:id"
                ),
                {"id": activity},
            ).one()
            assert activity_row.tags == []
            assert activity_row.rpe is None
            assert activity_row.interval_rpe is None
            assert UUID(str(activity)).version == 7
            for bad_rpe in (0, 11):
                with pytest.raises(IntegrityError), db.begin_nested():
                    db.execute(
                        text("UPDATE activities SET rpe=:rpe WHERE id=:id"),
                        {"rpe": bad_rpe, "id": activity},
                    )
            db.execute(
                text(
                    "UPDATE activities SET tags=CAST(:tags AS jsonb), rpe=8, "
                    "interval_rpe=CAST(:interval AS jsonb) WHERE id=:id"
                ),
                {"id": activity, "tags": '["heat"]', "interval": '[{"rpe":9}]'},
            )

        run_alembic(url, "downgrade", "0022")
        with engine.begin() as db:
            columns = {
                row[0]
                for row in db.execute(
                    text(
                        "SELECT column_name FROM information_schema.columns "
                        "WHERE table_name IN ('subjective_checkins','activities')"
                    )
                )
            }
            assert {"tags", "rpe", "interval_rpe"}.isdisjoint(columns)
            assert db.scalar(text("SELECT count(*) FROM activities")) == 1
        run_alembic(url, "upgrade", "0023")
        assert "activities" in tables(engine)
    finally:
        engine.dispose()
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))
        admin.dispose()
