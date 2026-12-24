"""Peak power windows over measured samples, exposed for the Pro tab."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

API = "/api/v1"


def test_power_peaks_use_measured_samples_and_stop_at_gaps(
    client: TestClient, signup, database: Engine
) -> None:
    user_id, headers = signup("peaks")
    start = (datetime.now(UTC) - timedelta(days=1)).replace(microsecond=0)
    with database.begin() as conn:
        activity_id = conn.scalar(
            text(
                "INSERT INTO activities(owner_id, sport, start_at, duration_sec) "
                "VALUES (:owner, 'cycling', :start, 30) RETURNING id"
            ),
            {"owner": UUID(user_id), "start": start},
        )
        for second in range(30):
            conn.execute(
                text(
                    "INSERT INTO activity_samples(activity_id, sampled_at, power_w) "
                    "VALUES (:id, :at, :power)"
                ),
                {
                    "id": activity_id,
                    "at": start + timedelta(seconds=second),
                    "power": 400.0 if second >= 10 else 200.0,
                },
            )

    response = client.get(f"{API}/activities/summary/power-peaks", headers=headers)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["windows_sec"] == [5, 15, 60, 300, 1200, 3600]
    assert body["power_watts"][0] == 400.0
    assert body["power_watts"][1] == 400.0
    # A 60-second window never fits inside 30 measured seconds.
    assert body["power_watts"][2:] == [None, None, None, None]
    assert body["activities"] == 1
    assert body["samples"] == 30


def test_power_peaks_are_empty_without_power_samples(
    client: TestClient, signup, database: Engine
) -> None:
    user_id, headers = signup("nopower")
    start = (datetime.now(UTC) - timedelta(hours=2)).replace(microsecond=0)
    with database.begin() as conn:
        activity_id = conn.scalar(
            text(
                "INSERT INTO activities(owner_id, sport, start_at, duration_sec) "
                "VALUES (:owner, 'running', :start, 10) RETURNING id"
            ),
            {"owner": UUID(user_id), "start": start},
        )
        conn.execute(
            text(
                "INSERT INTO activity_samples(activity_id, sampled_at, heart_rate_bpm) "
                "VALUES (:id, :at, 140)"
            ),
            {"id": activity_id, "at": start},
        )

    body = client.get(f"{API}/activities/summary/power-peaks", headers=headers).json()
    assert body["power_watts"] == [None, None, None, None, None, None]
    assert body["activities"] == 0
