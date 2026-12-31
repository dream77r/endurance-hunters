"""Integration tests for P0 Pro Analytics: extended MMP, 7P/5HR zones, EF trend,
FTP/TTE estimation & confirmation, and activity analytics hygiene."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

API = "/api/v1"


def _insert_ride(
    database: Engine,
    owner_id: str,
    start: datetime,
    seconds: int,
    power_w: float | None,
    hr_bpm: float | None,
    name: str = "Ride",
) -> UUID:
    with database.begin() as conn:
        activity_id = conn.scalar(
            text(
                "INSERT INTO activities(owner_id, sport, name, start_at, duration_sec) "
                "VALUES (:owner, 'bike', :name, :start, :dur) RETURNING id"
            ),
            {"owner": UUID(owner_id), "name": name, "start": start, "dur": float(seconds)},
        )
        assert activity_id is not None
        conn.execute(
            text(
                "INSERT INTO activity_samples(activity_id, sampled_at, power_w, heart_rate_bpm) "
                "SELECT :id, :start + i * interval '1 second', :p, :hr "
                "FROM generate_series(0, :last) AS i"
            ),
            {
                "id": activity_id,
                "start": start,
                "p": power_w,
                "hr": hr_bpm,
                "last": seconds - 1,
            },
        )
    return activity_id


def test_extended_mmp_zones_hygiene_and_recalculate(
    client: TestClient, signup, database: Engine
) -> None:
    owner, headers = signup("pro-hygiene")
    _, other_headers = signup("pro-hygiene-other")

    # Thresholds: 200W in October, 300W in December, LTHR 160, weight 75 kg.
    for metric, val, eff in (
        ("ftp_watts", 200.0, "2026-10-01"),
        ("ftp_watts", 300.0, "2026-12-01"),
        ("threshold_hr_bpm", 160.0, "2026-10-01"),
        ("weight_kg", 75.0, "2026-10-01"),
    ):
        r = client.post(
            f"{API}/thresholds",
            headers=headers,
            json={
                "metric": metric,
                "value": val,
                "effective_from": eff,
                "recalculate_future": False,
            },
        )
        assert r.status_code == 201, r.text

    ride_date = datetime(2026, 11, 10, 9, 0, tzinfo=UTC)
    ride_id = _insert_ride(database, owner, ride_date, 120, 200.0, 140.0, name="Tempo")

    # Performance uses dated FTP=200W -> 200W is 100% FTP -> Z4; 140 bpm is 87.5% LTHR -> Z2.
    perf = client.get(f"{API}/activities/{ride_id}/performance", headers=headers).json()
    assert perf["extended_windows_sec"] == [
        1, 5, 15, 30, 60, 120, 300, 480, 600, 1200, 2400, 3600, 5400
    ]
    assert perf["extended_power_watts"][:6] == [200.0] * 6
    assert perf["extended_power_watts"][6:] == [None] * 7
    assert perf["power_zones_sec"] == [0, 0, 0, 120, 0, 0, 0]
    assert perf["hr_zones_sec"] == [0, 120, 0, 0, 0]
    assert perf["hr_zone_basis"] == "lthr"
    assert perf["ef"] == pytest.approx(200.0 / 140.0, rel=1e-3)
    assert perf["exclude_from_analytics"] is False

    # Other user cannot touch analytics hygiene or recalculate.
    assert (
        client.patch(
            f"{API}/activities/{ride_id}/analytics",
            headers=other_headers,
            json={"exclude_from_analytics": True},
        ).status_code
        == 404
    )
    assert (
        client.post(f"{API}/activities/{ride_id}/recalculate", headers=other_headers).status_code
        == 404
    )

    # Recalculate against December FTP=300W -> 200W is 66.7% FTP -> Z2!
    recalc = client.post(
        f"{API}/activities/{ride_id}/recalculate",
        headers=headers,
        json={"threshold_date": "2026-12-15"},
    )
    assert recalc.status_code == 200, recalc.text
    recalc_body = recalc.json()
    assert recalc_body["power_zones_sec"] == [0, 120, 0, 0, 0, 0, 0]
    assert recalc_body["analytics_threshold_date"] == "2026-12-15"

    # Weekly zones include the ride before exclusion.
    zones_before = client.get(
        f"{API}/activities/summary/zones?end=2026-11-15&timezone=UTC&days=28",
        headers=headers,
    ).json()
    assert zones_before["activities"] == 1
    assert zones_before["power_zones_sec"] == [0, 120, 0, 0, 0, 0, 0]
    assert zones_before["hr_zones_sec"] == [0, 120, 0, 0, 0]

    # Reset recalculation returns to historical dated FTP=200W (Z4).
    reset = client.post(
        f"{API}/activities/{ride_id}/recalculate",
        headers=headers,
        json={"reset": True},
    ).json()
    assert reset["power_zones_sec"] == [0, 0, 0, 120, 0, 0, 0]
    assert reset["analytics_threshold_date"] is None

    # Exclude from analytics -> disappears from weekly zones, recorded volume & power peaks.
    excl = client.patch(
        f"{API}/activities/{ride_id}/analytics",
        headers=headers,
        json={"exclude_from_analytics": True},
    )
    assert excl.status_code == 200, excl.text
    assert excl.json()["exclude_from_analytics"] is True

    zones_after = client.get(
        f"{API}/activities/summary/zones?end=2026-11-15&timezone=UTC&days=28",
        headers=headers,
    ).json()
    assert zones_after["activities"] == 0
    assert zones_after["power_zones_sec"] is None
    assert zones_after["hr_zones_sec"] is None

    vol_after = client.get(
        f"{API}/activities/summary/recorded-volume?end=2026-11-15&timezone=UTC&days=28",
        headers=headers,
    ).json()
    assert vol_after == []


def test_ef_trend_and_ftp_tte_estimate_with_manual_confirmation(
    client: TestClient, signup, database: Engine
) -> None:
    owner, headers = signup("pro-ef-ftp")
    anchor = datetime(2026, 12, 20, 9, 0, tzinfo=UTC)

    # Empty state returns honest insufficient_data and None estimates.
    empty_ef = client.get(
        f"{API}/activities/summary/ef-trend?end=2026-12-20&days=84", headers=headers
    ).json()
    assert empty_ef["verdict"] == "insufficient_data"
    assert empty_ef["window_4w_median"] is None
    assert empty_ef["window_12w_median"] is None
    assert empty_ef["is_estimate"] is True

    # Insert 6 aerobic rides over 12 weeks with rising EF (power up at same 140 bpm HR).
    # One ride has 20-minute (1200s) sustained power at 280W to anchor FTP estimate (~266W).
    schedule = [
        (-70, 360, 196.0, 140.0, "Base 1"),  # EF 1.40
        (-55, 360, 200.0, 140.0, "Base 2"),  # EF 1.43
        (-42, 360, 203.0, 140.0, "Base 3"),  # EF 1.45
        (-32, 360, 204.0, 140.0, "Base 4"),  # EF 1.46
        (-14, 360, 224.0, 140.0, "Build 1"),  # EF 1.60
        (-4, 1200, 280.0, 165.0, "20m Test"),  # EF 1.697, 20m peak 280W
    ]
    test_ride_id = None
    for offset_days, secs, watts, hr, label in schedule:
        rid = _insert_ride(
            database, owner, anchor + timedelta(days=offset_days), secs, watts, hr, name=label
        )
        if label == "20m Test":
            test_ride_id = str(rid)

    ef = client.get(
        f"{API}/activities/summary/ef-trend?end=2026-12-20&days=84", headers=headers
    ).json()
    assert ef["verdict"] == "rising"
    assert ef["sample_count_12w"] == 6
    assert ef["sample_count_4w"] == 2
    assert ef["band_low"] is not None and ef["band_high"] is not None
    assert ef["delta_pct"] > 2.0

    ftp = client.get(
        f"{API}/activities/summary/ftp-estimate?end=2026-12-20&days=84", headers=headers
    ).json()
    assert ftp["is_estimate"] is True
    assert ftp["basis"] == "peak20m"
    assert ftp["basis_window_sec"] == 1200
    assert ftp["basis_peak_watts"] == 280.0
    assert ftp["estimated_ftp_watts"] == pytest.approx(266.0, abs=0.2)
    assert ftp["basis_activity_id"] == test_ride_id
    assert ftp["basis_activity_name"] == "20m Test"

    # Confirm FTP and TTE manually with effective_from date and provenance.
    r_ftp = client.post(
        f"{API}/thresholds",
        headers=headers,
        json={
            "metric": "ftp_watts",
            "value": 266.0,
            "effective_from": "2026-12-20",
            "source": "confirmed_estimate",
            "basis": "peak20m 280W x 0.95",
            "upsert": True,
        },
    )
    assert r_ftp.status_code == 201, r_ftp.text
    assert r_ftp.json()["source"] == "confirmed_estimate"
    assert r_ftp.json()["basis"] == "peak20m 280W x 0.95"

    r_tte = client.post(
        f"{API}/thresholds",
        headers=headers,
        json={
            "metric": "tte_sec",
            "value": 2400.0,
            "effective_from": "2026-12-20",
            "source": "manual",
            "upsert": True,
        },
    )
    assert r_tte.status_code == 201, r_tte.text

    ftp_after = client.get(
        f"{API}/activities/summary/ftp-estimate?end=2026-12-20&days=84", headers=headers
    ).json()
    assert ftp_after["confirmed_ftp_watts"] == 266.0
    assert ftp_after["confirmed_ftp_effective_from"] == "2026-12-20"
    assert ftp_after["confirmed_ftp_source"] == "confirmed_estimate"
    assert ftp_after["confirmed_tte_sec"] == 2400.0
    assert len(ftp_after["ftp_history"]) == 1
    assert len(ftp_after["tte_history"]) == 1
