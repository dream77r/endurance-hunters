"""Black-box HTTP tests: multi-device wellness merge and the state window.

Every request goes through the real FastAPI app and the PostgreSQL/TimescaleDB
fixture.  The Open Wearables payloads are synthetic and follow the documented
upstream schemas (commit 99ee4e25572983a84455b962a33abf04d000b4fb).
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from datetime import UTC, date, datetime, timedelta
from threading import Barrier, BrokenBarrierError, local
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, event, text

API = "/api/v1"
STATE = f"{API}/state-window"


def gpx_track(start: datetime, seconds: int, sport: str = "running") -> bytes:
    end = start + timedelta(seconds=seconds)
    stamp = "%Y-%m-%dT%H:%M:%SZ"

    def point(lat: str, at: datetime) -> str:
        return f'<trkpt lat="{lat}" lon="1"><time>{at.strftime(stamp)}</time></trkpt>'

    return (
        f"<gpx><trk><type>{sport}</type><trkseg>"
        f"{point('50', start)}{point('51', end)}</trkseg></trk></gpx>"
    ).encode()


def source(provider: str, device: str, device_id: str) -> dict[str, str]:
    return {
        "provider": provider,
        "source": f"{provider}_api",
        "device": device,
        "device_id": device_id,
    }


def sleep_item(
    day: str,
    provider: str = "oura",
    device: str = "Oura Ring 4",
    device_id: str = "oura-1",
    duration: int | None = 450,
    rmssd: float | None = 60.0,
    sdnn: float | None = 70.0,
    **extra: object,
) -> dict:
    return {
        "date": day,
        "source": source(provider, device, device_id),
        "duration_minutes": duration,
        "stages": {
            "awake_minutes": 30,
            "light_minutes": 200,
            "deep_minutes": 100,
            "rem_minutes": 120,
        },
        "avg_hrv_rmssd_ms": rmssd,
        "avg_hrv_sdnn_ms": sdnn,
        **extra,
    }


def recovery_item(
    day: str,
    provider: str,
    device: str,
    device_id: str,
    rhr: int | None = 48,
    rmssd: float | None = 40.0,
    sdnn: float | None = 55.0,
    sleep_seconds: int | None = None,
) -> dict:
    provenance = source(provider, device, device_id)
    return {
        "date": day,
        "source": provenance,
        "metric_sources": {
            "resting_heart_rate_bpm": provenance,
            "avg_hrv_rmssd_ms": provenance,
            "avg_hrv_sdnn_ms": provenance,
            "sleep_duration_seconds": provenance,
        },
        "resting_heart_rate_bpm": rhr,
        "avg_hrv_rmssd_ms": rmssd,
        "avg_hrv_sdnn_ms": sdnn,
        "sleep_duration_seconds": sleep_seconds,
    }


def stress_score(value: float, recorded_at: str, zone_offset: str = "+03:00") -> dict:
    return {
        "category": "stress",
        "value": value,
        "recorded_at": recorded_at,
        "zone_offset": zone_offset,
        "source": source("garmin", "Forerunner 965", "g-1"),
    }


def stress_sample(value: float, recorded_at: str, unit: str = "score") -> dict:
    return {
        "series_type": "garmin_stress_level",
        "value": value,
        "recorded_at": recorded_at,
        "zone_offset": "+03:00",
        "is_daily_total": True,
        "unit": unit,
        "provider": "garmin",
        "device_model": "Forerunner 965",
        "device_id": "g-1",
    }


def steps_sample(
    value: int,
    recorded_at: str,
    daily_total: bool = True,
    unit: str = "count",
    provider: str = "garmin",
    device: str = "Forerunner 965",
    device_id: str = "g-1",
) -> dict:
    return {
        "series_type": "steps",
        "value": value,
        "recorded_at": recorded_at,
        "zone_offset": "+03:00",
        "is_daily_total": daily_total,
        "unit": unit,
        "provider": provider,
        "source": f"{provider}_api",
        "device_model": device,
        "device_id": device_id,
    }


def upstream_sample(
    series_type: str,
    value: float,
    timestamp: str,
    unit: str,
    provider: str = "garmin",
    device: str = "Forerunner 965",
    device_id: str = "g-1",
) -> dict:
    """``TimeSeriesSample`` from the pinned upstream schema: ``type`` and nested source."""
    return {
        "timestamp": timestamp,
        "type": series_type,
        "value": value,
        "unit": unit,
        "is_daily_total": True,
        "source": source(provider, device, device_id),
    }


def import_ow(client: TestClient, headers: dict[str, str], **sections) -> dict:
    response = client.post(
        f"{API}/integrations/open-wearables/import", headers=headers, json=sections
    )
    assert response.status_code == 200, response.text
    return response.json()


def set_priority(client: TestClient, headers: dict[str, str], providers: list[str]):
    return client.put(f"{STATE}/priority", headers=headers, json={"providers": providers})


def window(client: TestClient, headers: dict[str, str], **params):
    return client.get(STATE, headers=headers, params=params)


def put_checkin(client: TestClient, headers: dict[str, str], **body):
    return client.put(f"{STATE}/checkin", headers=headers, json=body)


def seed_activity(
    database: Engine,
    owner_id: str,
    *,
    start_at: datetime | None,
    duration: float,
    merged_into: str | None = None,
) -> str:
    with database.begin() as db:
        return db.scalar(
            text("""
                INSERT INTO activities (owner_id, sport, start_at, duration_sec, merged_into_id)
                VALUES (:owner, 'run', :start, :duration, :merged)
                RETURNING id
            """),
            {
                "owner": owner_id,
                "start": start_at,
                "duration": duration,
                "merged": merged_into,
            },
        )


def test_priority_merge_oura_and_garmin_without_summing(client: TestClient, signup):
    """Sleep/HRV from Oura, steps/stress from Garmin; reverse order flips the merge."""
    _, headers = signup("merge-owner")
    day = "2026-11-30"
    import_ow(
        client,
        headers,
        sleep=[
            sleep_item(day, "oura", duration=450, rmssd=60, sdnn=70),
            sleep_item(
                day, "garmin", "Forerunner 965", "g-1", duration=420, rmssd=45, sdnn=52
            ),
        ],
        recovery=[
            recovery_item(day, "garmin", "Forerunner 965", "g-1", rhr=48, rmssd=41, sdnn=50)
        ],
        health_scores=[stress_score(70, "2026-11-30T20:00:00Z")],
        timeseries=[
            steps_sample(8000, "2026-11-30T12:00:00Z"),
            steps_sample(
                6000,
                "2026-11-30T13:00:00Z",
                provider="oura",
                device="Oura Ring 4",
                device_id="oura-1",
            ),
        ],
    )

    assert set_priority(client, headers, ["oura", "garmin"]).status_code == 200
    merged = window(client, headers, date=day, zone_offset="+03:00").json()
    metrics = merged["metrics"]
    assert metrics["sleep_duration_minutes"]["value"] == 450
    assert metrics["sleep_duration_minutes"]["provider"] == "oura"
    assert metrics["hrv_rmssd_ms"]["value"] == 60
    assert metrics["hrv_rmssd_ms"]["provider"] == "oura"
    assert metrics["hrv_sdnn_ms"]["value"] == 70
    assert metrics["resting_heart_rate_bpm"]["value"] == 48
    assert metrics["resting_heart_rate_bpm"]["provider"] == "garmin"
    assert metrics["daytime_stress"]["value"] == 70
    assert metrics["daytime_stress"]["provider"] == "garmin"
    # Two step sources never add up; the selected provider owns the value.
    assert metrics["steps"]["value"] == 6000
    assert metrics["steps"]["provider"] == "oura"
    assert metrics["steps"]["device"] == "Oura Ring 4"
    assert metrics["steps"]["device_id"] == "oura-1"
    assert metrics["steps"]["unit"] == "count"

    assert set_priority(client, headers, ["garmin", "oura"]).status_code == 200
    reversed_state = window(client, headers, date=day, zone_offset="+03:00").json()
    reversed_metrics = reversed_state["metrics"]
    assert reversed_metrics["sleep_duration_minutes"]["value"] == 420
    assert reversed_metrics["sleep_duration_minutes"]["provider"] == "garmin"
    assert reversed_metrics["hrv_rmssd_ms"]["value"] == 45
    assert reversed_metrics["hrv_rmssd_ms"]["provider"] == "garmin"
    assert reversed_metrics["hrv_sdnn_ms"]["value"] == 52
    assert reversed_metrics["resting_heart_rate_bpm"]["value"] == 48
    assert reversed_metrics["steps"]["value"] == 8000
    assert reversed_metrics["steps"]["provider"] == "garmin"

    # Deterministic fallback: no saved order means provider slug order.
    assert set_priority(client, headers, []).status_code == 200
    fallback = window(client, headers, date=day, zone_offset="+03:00").json()
    assert fallback["metrics"]["sleep_duration_minutes"]["provider"] == "garmin"

    # Replaying the same payload changes nothing and creates no duplicate rows.
    replay = import_ow(
        client,
        headers,
        sleep=[
            sleep_item(day, "oura", duration=450, rmssd=60, sdnn=70),
            sleep_item(
                day, "garmin", "Forerunner 965", "g-1", duration=420, rmssd=45, sdnn=52
            ),
        ],
        recovery=[
            recovery_item(day, "garmin", "Forerunner 965", "g-1", rhr=48, rmssd=41, sdnn=50)
        ],
        health_scores=[stress_score(70, "2026-11-30T20:00:00Z")],
        timeseries=[
            steps_sample(8000, "2026-11-30T12:00:00Z"),
            steps_sample(
                6000,
                "2026-11-30T13:00:00Z",
                provider="oura",
                device="Oura Ring 4",
                device_id="oura-1",
            ),
        ],
    )
    assert replay["created"] == 0
    assert replay["updated"] == 0
    replay_state = window(client, headers, date=day, zone_offset="+03:00").json()
    assert replay_state["metrics"] == fallback["metrics"]


def test_zero_values_survive_and_missing_metrics_stay_null(client: TestClient, signup):
    _, headers = signup("zero-owner")
    day = "2026-11-29"
    import_ow(
        client,
        headers,
        health_scores=[stress_score(0, "2026-11-29T20:00:00Z")],
        timeseries=[steps_sample(0, "2026-11-29T12:00:00Z")],
    )
    state = window(client, headers, date=day, zone_offset="+03:00").json()
    assert state["metrics"]["steps"]["value"] == 0
    assert state["metrics"]["daytime_stress"]["value"] == 0
    assert state["metrics"]["sleep_duration_minutes"] is None
    assert state["metrics"]["hrv_rmssd_ms"] is None
    assert state["metrics"]["resting_heart_rate_bpm"] is None
    assert "steps" not in state["missing"]
    assert "daytime_stress" not in state["missing"]

    empty = window(client, headers, date="2026-11-28", zone_offset="+03:00").json()
    assert all(value is None for value in empty["metrics"].values())
    assert empty["verdict"]["code"] == "insufficient_data"
    assert empty["verdict"]["intensity"] == "unknown"
    assert empty["verdict"]["reasons"] == ["no_signals"]
    assert empty["checkin"] is None
    assert len(empty["missing"]) == 10
    assert all(value is None for value in empty["baselines"].values())
    # No canonical activity means an unknown fact, not a measured zero.
    assert empty["load"]["day"]["actual_seconds"] is None
    assert empty["load"]["day"]["planned_seconds"] is None
    assert empty["load"]["day"]["status"] == "unknown"


def test_checkin_upserts_one_row_and_raises_a_manual_signal(client: TestClient, signup):
    _, headers = signup("checkin-owner")
    day = "2026-11-27"
    first = put_checkin(
        client, headers, date=day, fatigue=4, sleep_quality=2, note="long flight"
    )
    assert first.status_code == 200, first.text
    checkin_id = first.json()["id"]
    assert UUID(checkin_id).version == 7

    read = client.get(f"{STATE}/checkin", headers=headers, params={"date": day})
    assert read.status_code == 200
    assert read.json()["id"] == checkin_id
    assert read.json()["fatigue"] == 4

    second = put_checkin(
        client, headers, date=day, fatigue=5, sleep_quality=2, note=None
    )
    assert second.status_code == 200
    assert second.json()["id"] == checkin_id
    read_again = client.get(f"{STATE}/checkin", headers=headers, params={"date": day})
    assert read_again.json()["fatigue"] == 5
    assert read_again.json()["note"] is None

    state = window(client, headers, date=day, zone_offset="+03:00").json()
    assert state["checkin"]["id"] == checkin_id
    assert state["verdict"]["code"] == "caution"
    assert state["verdict"]["intensity"] == "reduce"
    assert "subjective_fatigue" in state["verdict"]["reasons"]

    mild = put_checkin(client, headers, date=day, fatigue=2, sleep_quality=3, note=None)
    assert mild.json()["id"] == checkin_id
    mild_state = window(client, headers, date=day, zone_offset="+03:00").json()
    assert mild_state["verdict"]["code"] == "ready"
    assert mild_state["verdict"]["intensity"] == "as_planned"


def test_owner_isolation_priority_checkin_and_authentication(client: TestClient, signup):
    _, alice = signup("iso-alice")
    _, bob = signup("iso-bob")
    day = "2026-11-26"
    assert set_priority(client, alice, ["oura", "garmin"]).status_code == 200
    assert set_priority(client, bob, ["garmin"]).status_code == 200
    assert put_checkin(client, alice, date=day, fatigue=4).status_code == 200

    alice_priority = client.get(f"{STATE}/priority", headers=alice).json()
    bob_priority = client.get(f"{STATE}/priority", headers=bob).json()
    assert alice_priority["providers"] == ["oura", "garmin"]
    assert bob_priority["providers"] == ["garmin"]

    assert client.get(f"{STATE}/checkin", headers=alice, params={"date": day}).status_code == 200
    assert client.get(f"{STATE}/checkin", headers=bob, params={"date": day}).status_code == 404

    alice_state = window(client, alice, date=day).json()
    bob_state = window(client, bob, date=day).json()
    assert alice_state["checkin"]["fatigue"] == 4
    assert alice_state["verdict"]["code"] == "caution"
    assert bob_state["checkin"] is None
    assert bob_state["verdict"]["code"] == "insufficient_data"

    unauthenticated = client.get(STATE, params={"date": day})
    assert unauthenticated.status_code == 401
    assert unauthenticated.headers["cache-control"] == "no-store"
    assert client.put(f"{STATE}/checkin", json={"date": day, "fatigue": 3}).status_code == 401


def test_plan_and_fact_use_canonical_dated_activities(
    client: TestClient, signup, database: Engine
):
    owner, headers = signup("load-owner")
    day = "2026-11-25"
    start = datetime(2026, 11, 25, 7, 0, tzinfo=UTC)
    payload = gpx_track(start, 2700)
    upload = client.post(
        f"{API}/activities/upload",
        headers=headers,
        files={"file": ("run.gpx", payload, "application/octet-stream")},
    )
    assert upload.status_code == 201, upload.text
    canonical_id = upload.json()["id"]

    state = window(
        client,
        headers,
        date=day,
        zone_offset="+00:00",
        planned_duration_minutes=60,
        planned_week_minutes=300,
    ).json()
    assert state["load"]["day"] == {
        "planned_seconds": 3600.0,
        "actual_seconds": 2700.0,
        "ratio": 0.75,
        "status": "under",
    }
    assert state["load"]["week"]["planned_seconds"] == 18000.0
    assert state["load"]["week"]["actual_seconds"] == 2700.0
    assert state["load"]["week"]["status"] == "under"

    repeat = client.post(
        f"{API}/activities/upload",
        headers=headers,
        files={"file": ("run.gpx", payload, "application/octet-stream")},
    )
    assert repeat.status_code == 200
    assert repeat.json()["id"] == canonical_id
    assert window(client, headers, date=day, zone_offset="+00:00").json()["load"]["day"][
        "actual_seconds"
    ] == 2700.0

    # A merged duplicate and a relative FIT (no absolute start) are not counted.
    seed_activity(
        database, owner, start_at=start, duration=2700, merged_into=canonical_id
    )
    seed_activity(database, owner, start_at=None, duration=3600)
    with database.begin() as db:
        db.execute(
            text("""
                INSERT INTO activity_segment_laps (
                    activity_id, owner_id, position, sport, start_at, duration_sec
                ) VALUES
                    (:activity, :owner, 0, 'swim', :start, 600),
                    (:activity, :owner, 1, 'bike', :start, 1200)
            """),
            {"activity": canonical_id, "owner": owner, "start": start},
        )
    assert window(client, headers, date=day, zone_offset="+00:00").json()["load"]["day"][
        "actual_seconds"
    ] == 2700.0

    no_plan = window(client, headers, date=day, zone_offset="+00:00").json()
    assert no_plan["load"]["day"]["planned_seconds"] is None
    assert no_plan["load"]["day"]["ratio"] is None
    assert no_plan["load"]["day"]["status"] == "unknown"

    plan_only = window(
        client,
        headers,
        date="2026-11-24",
        zone_offset="+00:00",
        planned_duration_minutes=30,
    ).json()
    # A plan without any canonical fact is unknown, not a zero-length workout.
    assert plan_only["load"]["day"]["actual_seconds"] is None
    assert plan_only["load"]["day"]["ratio"] is None
    assert plan_only["load"]["day"]["status"] == "unknown"


def test_non_standard_sports_count_in_load_and_morning_readiness(
    client: TestClient, signup
):
    owner, headers = signup("winter-sports-owner")
    day = "2026-11-25"
    start = datetime(2026, 11, 25, 7, 0, tzinfo=UTC)
    for index, (raw_sport, expected) in enumerate(
        [("hockey", "hockey"), ("nordic_ski", "nordic_ski")]
    ):
        uploaded = client.post(
            f"{API}/activities/upload",
            headers=headers,
            files={
                "file": (
                    f"{expected}.gpx",
                    gpx_track(start + timedelta(hours=index), 1800, raw_sport),
                    "application/octet-stream",
                )
            },
        )
        assert uploaded.status_code == 201, uploaded.text
        assert uploaded.json()["sport"] == expected

    checkin = put_checkin(
        client, headers, date=day, fatigue=5, sleep_quality=1, note="Hard week"
    )
    assert checkin.status_code == 200, checkin.text
    state = window(client, headers, date=day, zone_offset="+00:00").json()
    assert state["load"]["day"]["actual_seconds"] == 3600.0
    assert state["checkin"]["fatigue"] == 5
    assert state["verdict"]["code"] == "recover"


def test_hrv_baseline_requires_history_variance_and_same_source(
    client: TestClient, signup
):
    _, headers = signup("baseline-owner")
    today = "2026-11-30"
    baseline_days = [f"2026-11-{day:02d}" for day in range(10, 30)]
    items = [
        sleep_item(day, duration=None, rmssd=50.0 if index % 2 else 70.0, sdnn=None)
        for index, day in enumerate(baseline_days)
    ]
    items.append(sleep_item(today, duration=None, rmssd=48.0, sdnn=None))
    import_ow(
        client,
        headers,
        sleep=items,
        health_scores=[stress_score(80, "2026-11-30T20:00:00Z")],
    )

    state = window(client, headers, date=today, zone_offset="+03:00").json()
    baseline = state["baselines"]["hrv_rmssd_ms"]
    assert baseline["samples"] == 20
    assert baseline["mean"] == 60.0
    assert baseline["stdev"] > 0
    assert baseline["z_score"] < -1.0
    assert baseline["metric"] == "hrv_rmssd_ms"
    assert baseline["provider"] == "oura"
    assert state["verdict"]["code"] == "caution"
    assert state["verdict"]["intensity"] == "reduce"
    assert "hrv_below_baseline" in state["verdict"]["reasons"]
    assert "high_daytime_stress" in state["verdict"]["reasons"]

    _, short = signup("short-baseline")
    short_items = [
        sleep_item(day, duration=None, rmssd=60.0, sdnn=None)
        for day in baseline_days[:13]
    ]
    short_items.append(sleep_item(today, duration=None, rmssd=45.0, sdnn=None))
    import_ow(client, short, sleep=short_items)
    short_state = window(client, short, date=today, zone_offset="+03:00").json()
    assert short_state["baselines"]["hrv_rmssd_ms"] is None
    assert "hrv_below_baseline" not in short_state["verdict"]["reasons"]

    _, flat = signup("flat-baseline")
    flat_items = [
        sleep_item(day, duration=None, rmssd=60.0, sdnn=None) for day in baseline_days
    ]
    flat_items.append(sleep_item(today, duration=None, rmssd=45.0, sdnn=None))
    import_ow(client, flat, sleep=flat_items)
    flat_state = window(client, flat, date=today, zone_offset="+03:00").json()
    assert flat_state["baselines"]["hrv_rmssd_ms"] is None
    assert "hrv_below_baseline" not in flat_state["verdict"]["reasons"]

    _, mixed = signup("mixed-source")
    import_ow(
        client,
        mixed,
        sleep=[
            sleep_item(day, "oura", duration=None, rmssd=60.0, sdnn=None)
            for day in baseline_days
        ],
    )
    import_ow(
        client,
        mixed,
        sleep=[
            sleep_item(today, "garmin", "Forerunner 965", "g-1", duration=None, rmssd=45.0)
        ],
        recovery=[
            recovery_item(
                day, "garmin", "Forerunner 965", "g-1", rhr=None, rmssd=50.0, sdnn=None
            )
            for day in baseline_days[:3]
        ],
    )
    assert set_priority(client, mixed, ["garmin", "oura"]).status_code == 200
    mixed_state = window(client, mixed, date=today, zone_offset="+03:00").json()
    assert mixed_state["metrics"]["hrv_rmssd_ms"]["provider"] == "garmin"
    assert mixed_state["baselines"]["hrv_rmssd_ms"] is None
    assert "hrv_below_baseline" not in mixed_state["verdict"]["reasons"]

    # The same provider but a different known device is not a comparable baseline.
    _, other_device = signup("other-device")
    import_ow(
        client,
        other_device,
        sleep=[
            sleep_item(
                day, "garmin", "Forerunner 965", "g-1", duration=None, rmssd=60.0
            )
            for day in baseline_days
        ],
    )
    import_ow(
        client,
        other_device,
        sleep=[
            sleep_item(
                today, "garmin", "Forerunner 965", "g-2", duration=None, rmssd=40.0
            )
        ],
    )
    other_state = window(client, other_device, date=today, zone_offset="+03:00").json()
    assert other_state["metrics"]["hrv_rmssd_ms"]["device_id"] == "g-2"
    assert other_state["baselines"]["hrv_rmssd_ms"] is None
    assert "hrv_below_baseline" not in other_state["verdict"]["reasons"]

    # One HRV reading without a personal norm is not an evaluation signal.
    _, lone = signup("lone-hrv")
    import_ow(
        client,
        lone,
        sleep=[sleep_item(today, duration=None, rmssd=45.0, sdnn=None)],
    )
    lone_state = window(client, lone, date=today, zone_offset="+03:00").json()
    assert lone_state["baselines"]["hrv_rmssd_ms"] is None
    assert lone_state["verdict"]["code"] == "insufficient_data"
    assert lone_state["verdict"]["signals_used"] == 0
    assert lone_state["verdict"]["reasons"] == ["no_signals"]


def test_adapter_rejects_wrong_scales_and_units_without_echo(client: TestClient, signup):
    _, headers = signup("adapter-owner")
    bad_stress = client.post(
        f"{API}/integrations/open-wearables/import",
        headers=headers,
        json={"health_scores": [stress_score(150, "2026-11-30T20:00:00Z")]},
    )
    assert bad_stress.status_code == 422
    assert bad_stress.json()["detail"] == "Invalid integration input"
    assert "150" not in bad_stress.text

    bad_unit = client.post(
        f"{API}/integrations/open-wearables/import",
        headers=headers,
        json={"timeseries": [steps_sample(8000, "2026-11-30T12:00:00Z", unit="meters")]},
    )
    assert bad_unit.status_code == 422
    assert bad_unit.json()["detail"] == "Invalid integration input"

    import_ow(
        client,
        headers,
        timeseries=[steps_sample(8000, "2026-11-30T12:00:00Z", daily_total=False)],
    )
    non_daily = window(client, headers, date="2026-11-30", zone_offset="+03:00").json()
    assert non_daily["metrics"]["steps"] is None

    import_ow(
        client,
        headers,
        timeseries=[
            stress_sample(0, "2026-11-30T10:00:00Z"),
            stress_sample(-5, "2026-11-30T11:00:00Z"),
        ],
    )
    no_stress = window(client, headers, date="2026-11-30", zone_offset="+03:00").json()
    assert no_stress["metrics"]["daytime_stress"] is None

    import_ow(
        client, headers, timeseries=[stress_sample(55, "2026-11-30T12:00:00Z")]
    )
    valid = window(client, headers, date="2026-11-30", zone_offset="+03:00").json()
    assert valid["metrics"]["daytime_stress"]["value"] == 55
    assert valid["metrics"]["daytime_stress"]["unit"] == "score"

    # The stress health score is documented for Garmin only.
    non_garmin = client.post(
        f"{API}/integrations/open-wearables/import",
        headers=headers,
        json={
            "health_scores": [
                {
                    **stress_score(50, "2026-12-02T12:00:00Z"),
                    "source": source("oura", "Oura Ring 4", "oura-1"),
                }
            ]
        },
    )
    assert non_garmin.status_code == 200
    assert window(client, headers, date="2026-12-02", zone_offset="+03:00").json()[
        "metrics"
    ]["daytime_stress"] is None


def test_adapter_ignores_external_identity_and_uses_local_date(
    client: TestClient, signup
):
    owner, headers = signup("identity-owner")
    other, other_headers = signup("identity-other")
    import_ow(
        client,
        headers,
        sleep=[
            sleep_item(
                "2026-12-01",
                duration=450,
                rmssd=60,
                user_id=other,
                owner_id=other,
            )
        ],
    )
    assert window(client, headers, date="2026-12-01").json()["metrics"][
        "sleep_duration_minutes"
    ]["value"] == 450
    assert window(client, other_headers, date="2026-12-01").json()["metrics"][
        "sleep_duration_minutes"
    ] is None

    # 22:30Z at +03:00 is already the next local calendar day.
    import_ow(
        client,
        headers,
        health_scores=[stress_score(65, "2026-11-30T22:30:00Z")],
        recovery=[
            recovery_item(
                "2026-12-01",
                "garmin",
                "Forerunner 965",
                "g-1",
                rhr=48,
                rmssd=40,
                sleep_seconds=27000,
            )
        ],
    )
    boundary = window(client, headers, date="2026-12-01", zone_offset="+03:00").json()
    assert boundary["metrics"]["daytime_stress"]["value"] == 65
    assert boundary["metrics"]["sleep_duration_minutes"]["value"] == 450
    assert boundary["metrics"]["resting_heart_rate_bpm"]["value"] == 48
    previous = window(client, headers, date="2026-11-30", zone_offset="+03:00").json()
    assert previous["metrics"]["daytime_stress"] is None

    # Recovery sleep fills the metric only when no sleep summary supplied it.
    _, fill = signup("fill-owner")
    import_ow(
        client,
        fill,
        recovery=[
            recovery_item(
                "2026-12-01",
                "garmin",
                "Forerunner 965",
                "g-1",
                rhr=48,
                rmssd=40,
                sleep_seconds=27000,
            )
        ],
    )
    filled = window(client, fill, date="2026-12-01").json()
    assert filled["metrics"]["sleep_duration_minutes"]["value"] == 450
    assert filled["metrics"]["sleep_duration_minutes"]["origin"] == "recovery_summary"
    import_ow(
        client,
        fill,
        sleep=[sleep_item("2026-12-01", "garmin", "Forerunner 965", "g-1", 480, 44)],
    )
    replaced = window(client, fill, date="2026-12-01").json()
    assert replaced["metrics"]["sleep_duration_minutes"]["value"] == 480
    assert replaced["metrics"]["sleep_duration_minutes"]["origin"] == "sleep_summary"


def test_private_responses_are_no_store_and_validation_hides_input(
    client: TestClient, signup
):
    _, headers = signup("cache-owner")
    day = "2026-11-24"
    state = window(client, headers, date=day)
    assert state.status_code == 200
    assert state.headers["cache-control"] == "no-store"

    missing = client.get(f"{STATE}/checkin", headers=headers, params={"date": day})
    assert missing.status_code == 404
    assert missing.headers["cache-control"] == "no-store"

    invalid = put_checkin(
        client,
        headers,
        date=day,
        fatigue=9,
        note="secret-note-must-not-leak",
    )
    assert invalid.status_code == 422
    assert invalid.json()["detail"] == "Invalid state window input"
    assert "secret-note-must-not-leak" not in invalid.text
    assert invalid.headers["cache-control"] == "no-store"

    bad_import = client.post(
        f"{API}/integrations/open-wearables/import",
        headers=headers,
        json={"health_scores": [stress_score(150, "2026-11-24T20:00:00Z")]},
    )
    assert bad_import.status_code == 422
    assert bad_import.json()["detail"] == "Invalid integration input"
    assert bad_import.headers["cache-control"] == "no-store"


def test_upstream_timeseries_sample_uses_nested_source_and_embedded_offset(
    client: TestClient, signup
):
    """Pinned ``TimeSeriesSample`` fields: ``timestamp``, ``type``, nested ``source``."""
    _, headers = signup("upstream-owner")
    import_ow(
        client,
        headers,
        timeseries=[upstream_sample("steps", 4321, "2026-12-04T00:30:00+03:00", "count")],
        health_scores=[
            {
                "category": "stress",
                "value": 62,
                "recorded_at": "2026-12-04T00:30:00+03:00",
                "source": source("garmin", "Forerunner 965", "g-1"),
            }
        ],
    )
    state = window(client, headers, date="2026-12-04", zone_offset="+03:00").json()
    steps = state["metrics"]["steps"]
    assert steps["value"] == 4321
    assert steps["provider"] == "garmin"
    assert steps["source_app"] == "garmin_api"
    assert steps["device"] == "Forerunner 965"
    assert steps["device_id"] == "g-1"
    assert steps["unit"] == "count"
    assert state["metrics"]["daytime_stress"]["value"] == 62
    # 00:30+03:00 has no separate zone_offset: its own offset decides the local date.
    previous = window(client, headers, date="2026-12-03", zone_offset="+03:00").json()
    assert previous["metrics"]["steps"] is None
    assert previous["metrics"]["daytime_stress"] is None


def test_sleep_stages_are_stored_as_metrics_with_source(client: TestClient, signup):
    _, headers = signup("stages-owner")
    day = "2026-12-01"
    import_ow(client, headers, sleep=[sleep_item(day)])
    state = window(client, headers, date=day, zone_offset="+03:00").json()
    expected = {
        "sleep_awake_minutes": 30,
        "sleep_light_minutes": 200,
        "sleep_deep_minutes": 100,
        "sleep_rem_minutes": 120,
    }
    for metric, value in expected.items():
        item = state["metrics"][metric]
        assert item["value"] == value
        assert item["unit"] == "minutes"
        assert item["provider"] == "oura"
        assert item["device_id"] == "oura-1"
        assert item["origin"] == "sleep_summary"
        assert metric not in state["missing"]


def test_non_finite_values_are_rejected_without_echo(client: TestClient, signup):
    _, headers = signup("finite-owner")
    # Python's JSON parser accepts Infinity/NaN, so send raw text as a client can.
    bad_hrv = client.post(
        f"{API}/integrations/open-wearables/import",
        headers={**headers, "content-type": "application/json"},
        content=(
            '{"sleep": [{"date": "2026-12-01", '
            '"source": {"provider": "oura"}, "avg_hrv_rmssd_ms": Infinity}]}'
        ),
    )
    assert bad_hrv.status_code == 422
    assert bad_hrv.json()["detail"] == "Invalid integration input"
    assert "Infinity" not in bad_hrv.text

    bad_steps = client.post(
        f"{API}/integrations/open-wearables/import",
        headers={**headers, "content-type": "application/json"},
        content=(
            '{"timeseries": [{"series_type": "steps", "value": NaN, '
            '"recorded_at": "2026-12-01T12:00:00Z", "is_daily_total": true, '
            '"unit": "count", "provider": "garmin"}]}'
        ),
    )
    assert bad_steps.status_code == 422
    assert bad_steps.json()["detail"] == "Invalid integration input"


def test_naive_timestamp_replay_is_unchanged(client: TestClient, signup):
    _, headers = signup("naive-owner")
    payload = {
        "timeseries": [
            {
                "series_type": "steps",
                "value": 9000,
                "recorded_at": "2026-12-01T12:00:00",
                "is_daily_total": True,
                "unit": "count",
                "provider": "garmin",
                "source": "garmin_api",
                "device_model": "Forerunner 965",
                "device_id": "g-1",
            }
        ]
    }
    first = import_ow(client, headers, **payload)
    assert first["created"] == 1
    replay = import_ow(client, headers, **payload)
    assert replay == {"created": 0, "updated": 0, "unchanged": 1, "skipped": 0}


def test_concurrent_first_import_never_conflicts(client: TestClient, signup):
    """Two first imports of one key must both get 200, not a unique-constraint 500."""
    _, headers = signup("race-owner")
    day = "2026-12-01"
    barrier = Barrier(2)
    payload = {"sleep": [sleep_item(day, duration=450)]}

    def send() -> int:
        barrier.wait()
        response = client.post(
            f"{API}/integrations/open-wearables/import", headers=headers, json=payload
        )
        return response.status_code

    with ThreadPoolExecutor(max_workers=2) as pool:
        statuses = list(pool.map(lambda _: send(), range(2)))
    assert statuses == [200, 200]
    state = window(client, headers, date=day, zone_offset="+03:00").json()
    assert state["metrics"]["sleep_duration_minutes"]["value"] == 450


def test_max_date_window_is_bounded_and_private(client: TestClient, signup):
    _, headers = signup("max-date-owner")
    state = window(
        client,
        headers,
        date="9999-12-31",
        zone_offset="+00:00",
        planned_duration_minutes=60,
    )
    assert state.status_code == 200, state.text
    assert state.headers["cache-control"] == "no-store"
    body = state.json()
    assert body["load"]["day"]["planned_seconds"] == 3600.0
    assert body["load"]["day"]["actual_seconds"] is None
    assert body["load"]["day"]["status"] == "unknown"


def test_parallel_imports_of_reversed_batches_both_succeed(
    client: TestClient, test_app: FastAPI, signup,
):
    _, headers = signup("reverse-batches")
    items = [
        sleep_item(day, duration=450, rmssd=None, sdnn=None, stages=None)
        for day in ("2026-11-08", "2026-11-09")
    ]
    barrier = Barrier(2)
    worker = local()
    engine = test_app.state.engine

    def after_first_insert(conn, cursor, statement, parameters, context, executemany):
        if "INSERT INTO daily_wellness_logs" not in statement or getattr(worker, "seen", False):
            return
        worker.seen = True
        # The fixed importer keeps the other request out until this one commits.
        with suppress(BrokenBarrierError):
            barrier.wait(timeout=3)

    def send(sleep: list[dict]):
        return client.post(
            f"{API}/integrations/open-wearables/import", headers=headers, json={"sleep": sleep}
        )

    event.listen(engine, "after_cursor_execute", after_first_insert)
    try:
        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = list(pool.map(send, (items, items[::-1])))
    finally:
        event.remove(engine, "after_cursor_execute", after_first_insert)
    assert [response.status_code for response in responses] == [200, 200]
    results = [response.json() for response in responses]
    assert sorted(result["created"] for result in results) == [0, 2]
    assert sorted(result["unchanged"] for result in results) == [0, 2]


def test_mixed_recovery_import_requires_provenance_for_each_metric(client: TestClient, signup):
    _, headers = signup("mixed-recovery")
    day = "2026-11-15"
    raw = {
        "date": day,
        "source": source("oura", "Oura Ring", "o-1"),
        "avg_hrv_rmssd_ms": 50,
        "resting_heart_rate_bpm": 48,
        "sleep_duration_seconds": 27000,
    }
    result = import_ow(client, headers, recovery={"data": [raw]})
    assert result["created"] == 0
    metrics = window(client, headers, date=day).json()["metrics"]
    assert metrics["hrv_rmssd_ms"] is None
    assert metrics["resting_heart_rate_bpm"] is None
    assert metrics["sleep_duration_minutes"] is None

    verified = {
        **raw,
        "metric_sources": {
            "resting_heart_rate_bpm": source("garmin", "Forerunner", "g-1"),
            "sleep_duration_seconds": source("oura", "Oura Ring", "o-1"),
        },
    }
    assert import_ow(client, headers, recovery=[verified])["created"] == 2
    metrics = window(client, headers, date=day).json()["metrics"]
    assert metrics["hrv_rmssd_ms"] is None
    assert metrics["sleep_duration_minutes"]["value"] == 450
    assert metrics["resting_heart_rate_bpm"]["value"] == 48
    assert metrics["resting_heart_rate_bpm"]["provider"] == "garmin"
    assert metrics["resting_heart_rate_bpm"]["device_id"] == "g-1"


def test_native_daily_resting_heart_rate_preserves_its_source(client: TestClient, signup):
    _, headers = signup("source-specific-rhr")
    item = {
        "timestamp": "2026-11-15T00:00:00+03:00",
        "period_end": "2026-11-16T00:00:00+03:00",
        "type": "resting_heart_rate",
        "value": 49,
        "unit": "bpm",
        "source": source("garmin", "Forerunner", "g-1"),
    }
    result = import_ow(
        client,
        headers,
        timeseries={"data": [
            item,
            {**item, "period_end": None, "value": 80},
            {**item, "period_end": "2026-11-22T00:00:00+03:00", "value": 81},
            {**item, "source": None, "provider": "oura", "value": 82},
        ]},
    )
    assert result["created"] == 1
    assert result["skipped"] == 3
    metric = window(client, headers, date="2026-11-15").json()["metrics"]["resting_heart_rate_bpm"]
    assert metric["provider"] == "garmin"
    assert metric["device_id"] == "g-1"
    assert metric["value"] == 49
    invalid = client.post(
        f"{API}/integrations/open-wearables/import",
        headers=headers,
        json={"timeseries": [{**item, "unit": "ms"}]},
    )
    assert invalid.status_code == 422


@pytest.mark.parametrize(
    ("model", "writer", "comparable"),
    [("Model A", "Writer A", True), ("Model B", "Writer A", False),
     ("Model A", "Writer B", False)],
    ids=["same", "different-model", "different-writer"],
)
def test_baseline_compares_known_provenance_without_a_device_id(
    client: TestClient, signup, model: str, writer: str, comparable: bool,
):
    _, headers = signup(f"baseline-{model[-1]}-{writer[-1]}")
    anchor = date(2026, 11, 20)
    history = [
        sleep_item(
            (anchor - timedelta(days=offset)).isoformat(),
            duration=None, rmssd=50 + offset, sdnn=None, stages=None,
            source={"provider": "apple", "device": "Model A", "source": "Writer A"},
        )
        for offset in range(1, 15)
    ]
    today = sleep_item(
        anchor.isoformat(), duration=None, rmssd=35, sdnn=None, stages=None,
        source={"provider": "apple", "device": model, "source": writer},
    )
    import_ow(client, headers, sleep=[*history, today])
    result = window(client, headers, date=anchor.isoformat()).json()
    baseline = result["baselines"]["hrv_rmssd_ms"]
    if comparable:
        assert baseline["samples"] == 14
    else:
        assert baseline is None
        assert result["verdict"]["code"] == "insufficient_data"


def test_baseline_near_min_date_uses_available_history(client: TestClient, signup):
    _, headers = signup("min-date-owner")
    items = [
        sleep_item(
            date(1, 1, day).isoformat(), duration=None, rmssd=40 + day, sdnn=None,
            stages=None,
        )
        for day in range(1, 16)
    ]
    assert import_ow(client, headers, sleep=items)["created"] == 15
    first = window(client, headers, date="0001-01-01")
    assert first.status_code == 200, first.text
    assert first.json()["baselines"]["hrv_rmssd_ms"] is None
    later = window(client, headers, date="0001-01-15")
    assert later.status_code == 200, later.text
    assert later.headers["cache-control"] == "no-store"
    assert later.json()["baselines"]["hrv_rmssd_ms"]["samples"] == 14


def test_personal_ranges_use_previous_30_days_of_comparable_measurements(client, signup):
    _, headers = signup("morning-ranges")
    today = date(2026, 12, 4)
    days = [today - timedelta(days=n) for n in [*range(1, 14), 30]]
    history = [sleep_item(str(d), rmssd=40+i) for i, d in enumerate(days)]
    history.extend([
        sleep_item(str(today), rmssd=200),
        sleep_item(str(today - timedelta(days=32)), rmssd=190),
        sleep_item(str(today - timedelta(days=15)), device_id="another-ring", rmssd=180),
    ])
    import_ow(client, headers, sleep=history)
    state = window(client, headers, date=str(today)).json()
    ranges = state["personal_ranges"]
    assert ranges["hrv_rmssd_ms"] == {"samples": 14, "low": 41.3, "high": 51.7}
    assert ranges["sleep_deep_minutes"] == {"samples": 14, "low": 100, "high": 100}
    assert state["baselines"]["sleep_duration_minutes"] is None
    earlier = window(client, headers, date=str(days[0])).json()["personal_ranges"]
    assert earlier["hrv_rmssd_ms"] == {"samples": 13, "low": None, "high": None}


def test_morning_freshness_uses_private_local_days_and_selected_sources(client, signup):
    _, mine = signup("morning-owner")
    _, other = signup("morning-other")
    day = "2026-11-15"
    old = "2026-08-01"
    import_ow(client, mine, sleep=[
        sleep_item(old, "oura"), sleep_item(old, "garmin"),
        sleep_item(day, "oura", rmssd=None, sdnn=None),
        sleep_item(day, "garmin", rmssd=None, sdnn=None),
        sleep_item("2026-11-16", "whoop"),
    ], timeseries=[{
        "timestamp": day + "T00:00:00+03:00",
        "period_end": "2026-11-16T00:00:00+03:00",
        "type": "resting_heart_rate", "value": 49, "unit": "bpm",
        "source": source("garmin", "Watch", "private-serial"),
    }])
    assert set_priority(client, mine, ["oura", "garmin"]).status_code == 200
    params = dict(date=day, zone_offset="+03:00", morning=True)
    state = window(client, mine, **params).json()
    fresh = state["freshness"]
    assert fresh["sleep"] == {"local_date": day, "provider": "oura", "recorded_at": None}
    assert fresh["hrv"] == {"local_date": old, "provider": "oura", "recorded_at": None}
    assert fresh["rhr"]["provider"] == "garmin"
    assert fresh["rhr"]["local_date"] == day
    assert fresh["rhr"]["recorded_at"].startswith("2026-11-14T21:00")
    assert "private-serial" not in str(state)
    assert state["metrics"]["hrv_rmssd_ms"] is state["metrics"]["hrv_sdnn_ms"] is None
    assert window(client, other, **params).json()["freshness"] == dict.fromkeys(fresh)
    import_ow(client, mine, sleep=[sleep_item(day, "garmin", rmssd=None)])
    assert window(client, mine, **params).json()["freshness"]["hrv"]["provider"] == "garmin"
