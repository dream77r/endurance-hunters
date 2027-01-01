import endurance_core
import pytest
from sqlalchemy import text


def test_private_activity_uses_dated_threshold_and_core_reference(client, signup, database):
    owner, hdr = signup("perf-own")
    _, other = signup("perf-other")
    with database.begin() as db:
        activity = db.scalar(
            text("""INSERT INTO activities
            (owner_id,sport,start_at,duration_sec) VALUES (:o,'bike','2026-11-01 10:00Z',120)
            RETURNING id"""),
            {"o": owner},
        )
        db.execute(
            text("""INSERT INTO activity_samples(activity_id,sampled_at,power_w,heart_rate_bpm)
            SELECT :a, timestamptz '2026-11-01 10:00Z'+i*interval '1 second',
            200,CASE WHEN i<60 THEN 120 ELSE 135 END FROM generate_series(0,119) AS i"""),
            {"a": activity},
        )
    for date, value in (("2026-10-01", 250), ("2026-12-01", 400)):
        r = client.post(
            "/api/v1/thresholds",
            headers=hdr,
            json={
                "metric": "ftp_watts",
                "value": value,
                "effective_from": date,
                "recalculate_future": False,
            },
        )
        assert r.status_code == 201
    ref = endurance_core.compute_activity_metrics(
        {
            "sport": "cycling",
            "power_watts": [200.0] * 120,
            "heart_rate_bpm": [120.0] * 60 + [135.0] * 60,
        },
        {"ftp_watts": 250.0},
    )
    path = f"/api/v1/activities/{activity}/performance"
    assert client.get(path, headers=other).status_code == 404
    res = client.get(path, headers=hdr)
    assert res.status_code == 200, res.text
    data = res.json()
    assert data["score"] == pytest.approx(ref["tss"])
    assert data["average_power_watts"] == 200
    assert data["np_watts"] == pytest.approx(200)
    assert data["intensity_factor"] == pytest.approx(0.8)
    assert data["drift_pct"] == pytest.approx(ref["decoupling_pct"])
    assert data["power_watts"] == list(ref["mmp_watts"])
    assert data["threshold_date"] == "2026-11-01"
    series = data["heart_rate_series"]
    assert len(series) == 120
    assert series[0] == {"t": 0, "bpm": 120.0}
    assert series[-1] == {"t": 119, "bpm": 135.0}
    with database.begin() as db:
        db.execute(
            text("""UPDATE activity_samples SET power_w =
                CASE WHEN sampled_at = '2026-11-01 10:00Z' THEN NULL ELSE 0 END
                WHERE activity_id = :a"""),
            {"a": activity},
        )
    partial = client.get(path, headers=hdr).json()
    assert partial["average_power_watts"] == 0
    assert partial["np_watts"] is None and partial["intensity_factor"] is None
    assert partial["score"] is None


def test_volume_series_begins_with_the_first_logged_session(client, signup, database):
    owner, headers = signup("volume-series")
    path = "/api/v1/activities/summary/recorded-volume?end=2026-11-03&timezone=UTC"
    assert client.get(path, headers=headers).json() == []
    with database.begin() as db:
        db.execute(
            text("""INSERT INTO activities(owner_id,sport,start_at,duration_sec)
          VALUES (:o,'bike','2026-11-01 10:00Z',3600)"""),
            {"o": owner},
        )
    values = client.get(path, headers=headers).json()
    assert [day["date"] for day in values] == ["2026-11-01", "2026-11-02", "2026-11-03"]
    reference = endurance_core.compute_pmc_series([60.0, 0.0, 0.0])
    assert values[0]["ctl"] == pytest.approx(reference[0]["ctl"])
    assert values[-1]["tsb"] == pytest.approx(reference[-1]["tsb"])


def test_gaps_break_pace_windows_and_keep_unknown_load(client, signup, database):
    owner, headers = signup("perf-run")
    with database.begin() as db:
        running = db.scalar(
            text("""INSERT INTO activities(owner_id,sport,start_at,duration_sec)
          VALUES (:o,'run','2026-11-01 10:00Z',15) RETURNING id"""),
            {"o": owner},
        )
        db.execute(
            text("""INSERT INTO activity_samples(activity_id,sampled_at,speed_mps)
          SELECT :a,timestamptz '2026-11-01 10:00Z'+i*interval '1 second',4
          FROM generate_series(0,14) i WHERE i<>6"""),
            {"a": running},
        )
    client.post(
        "/api/v1/thresholds",
        headers=headers,
        json={
            "metric": "threshold_pace_sec_km",
            "value": 250,
            "effective_from": "2026-10-01",
        },
    )
    row = client.get(f"/api/v1/activities/{running}/performance", headers=headers).json()
    assert row["pace_sec_km"][:2] == [250, None]
    assert row["zones_seconds"] == [0, 0, 0, 14, 0]
    assert row["score"] is None and row["drift_pct"] is None
