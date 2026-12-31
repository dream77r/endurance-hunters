"""Plan-vs-actual workout compliance API and core bridge tests."""

from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

import endurance_core
from sqlalchemy import text
from test_planning_guardrails import add_workout, make_plan

from endurance_api.services import workout_compliance, workout_dsl


def test_python_rust_compliance_bridge_and_dsl_flattening() -> None:
    thresholds = workout_dsl.Thresholds(ftp_watts=250.0, threshold_hr_bpm=170.0)
    parsed = workout_dsl.parse_workout(
        "10m Z2\n5x (5m Z4 / 3m Z1)\n10m Z1", "cycling", thresholds
    )
    flat = workout_compliance._flatten_steps(parsed.steps)
    assert len(flat) == 12
    assert sum(1 for item in flat if item.is_work) == 5

    core_steps: list[endurance_core.PlannedComplianceStep] = []
    samples: list[float | None] = []
    for item in flat:
        lo, hi = workout_compliance._step_bounds_for_channel(
            item, "power", "cycling", thresholds
        )
        core_steps.append(
            {
                "duration_sec": item.duration_sec,
                "target_low": lo,
                "target_high": hi,
                "is_work": item.is_work,
                "zone": item.zone,
            }
        )
        mid = ((lo or 100.0) + (hi or 280.0)) / 2.0
        samples.extend([mid] * item.duration_sec)

    report = endurance_core.evaluate_workout_compliance(
        core_steps,
        samples,
        planned_duration_sec=parsed.duration_sec,
        actual_duration_sec=len(samples),
    )
    assert report["overall_pct"] == 100.0
    assert report["work_intervals_total"] == 5
    assert report["work_intervals_hit"] == 5
    assert report["band"] == "on_plan"
    assert all(step["status"] == "hit" for step in report["steps"])

    # Truncate after 3 of 5 work intervals (600 + 3*480 = 2040s)
    short = endurance_core.evaluate_workout_compliance(
        core_steps,
        samples[:2040],
        planned_duration_sec=parsed.duration_sec,
        actual_duration_sec=2040,
    )
    assert short["work_intervals_hit"] == 3
    assert short["band"] == "partial"
    assert short["steps"][7]["status"] == "missed"
    assert short["steps"][9]["status"] == "missed"

    # Duration-only fallback when no 1 Hz samples exist
    no_stream = endurance_core.evaluate_workout_compliance(
        core_steps,
        [],
        planned_duration_sec=parsed.duration_sec,
        actual_duration_sec=parsed.duration_sec,
    )
    assert no_stream["duration_pct"] == 100.0
    assert no_stream["target_pct"] is None
    assert no_stream["work_intervals_hit"] is None
    assert no_stream["overall_pct"] == 100.0
    assert no_stream["band"] == "on_plan"


def _seed_activity_with_samples(
    database,
    owner_id: str,
    *,
    sport: str,
    start_at: datetime,
    duration_sec: int,
    distance_m: float | None = None,
    power_series: Sequence[float | None] | None = None,
    hr_series: Sequence[float | None] | None = None,
) -> str:
    with database.begin() as db:
        act_id = db.execute(
            text(
                """INSERT INTO activities
                (owner_id, sport, name, start_at, duration_sec, distance_m)
                VALUES (:owner, :sport, :name, :start_at, :dur, :dist)
                RETURNING id"""
            ),
            {
                "owner": owner_id,
                "sport": sport,
                "name": "Recorded session",
                "start_at": start_at,
                "dur": duration_sec,
                "dist": distance_m,
            },
        ).scalar_one()

        n = max(len(power_series or []), len(hr_series or []))
        if n > 0:
            rows = [
                {
                    "activity_id": act_id,
                    "sampled_at": start_at + timedelta(seconds=i),
                    "power_w": power_series[i] if power_series and i < len(power_series) else None,
                    "hr": hr_series[i] if hr_series and i < len(hr_series) else None,
                }
                for i in range(n)
            ]
            db.execute(
                text(
                    """INSERT INTO activity_samples
                    (activity_id, sampled_at, power_w, heart_rate_bpm)
                    VALUES (:activity_id, :sampled_at, :power_w, :hr)"""
                ),
                rows,
            )
    return str(act_id)


def test_calendar_week_include_compliance_with_power_stream(client, signup, database):
    athlete, headers = signup("compliance-power")
    # Set cycling FTP = 250W -> Z2=[137.5..187.5], Z4=[225..262.5], Z1=[0..137.5].
    r = client.post(
        "/api/v1/thresholds",
        headers=headers,
        json={"metric": "ftp_watts", "value": 250.0, "effective_from": "2026-11-01"},
    )
    assert r.status_code == 201, r.text

    plan = make_plan(client, headers)
    dsl = "2m Z2\n3x (2m Z4 / 1m Z1)\n2m Z1"  # 120 + 3*180 + 120 = 780s
    workout = add_workout(
        client, headers, plan["id"], day="2026-12-01", dsl=dsl, sport="cycling"
    ).json()

    # Record exact execution: 2m @ 165W, 3x(2m @ 245W / 1m @ 115W), 2m @ 115W.
    power: list[float | None] = [165.0] * 120
    for _ in range(3):
        power.extend([245.0] * 120)
        power.extend([115.0] * 60)
    power.extend([115.0] * 120)

    _seed_activity_with_samples(
        database,
        athlete,
        sport="bike",
        start_at=datetime(2026, 12, 1, 10, 0, tzinfo=UTC),
        duration_sec=len(power),
        distance_m=24400.0,
        power_series=power,
    )

    # Default /calendar/week does not compute compliance.
    base_week = client.get(
        "/api/v1/calendar/week",
        params={"date": "2026-12-01", "timezone": "UTC"},
        headers=headers,
    ).json()
    tuesday = next(d for d in base_week["days"] if d["date"] == "2026-12-01")
    assert tuesday["matches"] and "compliance" not in tuesday["matches"][0]
    assert tuesday["actual"][0]["distance_m"] == 24400.0

    # include_compliance=true attaches deep step-by-step compliance on the requested day.
    with_comp = client.get(
        "/api/v1/calendar/week",
        params={"date": "2026-12-01", "timezone": "UTC", "include_compliance": "true"},
        headers=headers,
    ).json()
    day_row = next(d for d in with_comp["days"] if d["date"] == "2026-12-01")
    match = day_row["matches"][0]
    assert match["workout_id"] == workout["id"]
    comp = match["compliance"]
    assert comp["channel"] == "power"
    assert comp["overall_pct"] == 100.0
    assert comp["duration_pct"] == 100.0
    assert comp["target_pct"] == 100.0
    assert comp["work_intervals_total"] == 3
    assert comp["work_intervals_hit"] == 3
    assert comp["band"] == "on_plan"
    assert len(comp["steps"]) == 8
    assert all(step["status"] == "hit" for step in comp["steps"])


def test_calendar_week_compliance_partial_and_duration_only_fallback(client, signup, database):
    athlete, headers = signup("compliance-partial")
    r = client.post(
        "/api/v1/thresholds",
        headers=headers,
        json={"metric": "threshold_hr_bpm", "value": 170.0, "effective_from": "2026-11-01"},
    )
    assert r.status_code == 201, r.text
    plan = make_plan(client, headers)

    # Day 1: HR fallback with early stop after 2 of 4 work intervals.
    dsl = "1m Z2\n4x (1m Z4 / 1m Z1)"  # 60 + 4*120 = 540s
    add_workout(client, headers, plan["id"], day="2026-12-01", dsl=dsl, sport="cycling")
    hr: Sequence[float | None] = [145.0] * 60 + ([165.0] * 60 + [125.0] * 60) * 2  # 300s
    _seed_activity_with_samples(
        database,
        athlete,
        sport="bike",
        start_at=datetime(2026, 12, 1, 9, 0, tzinfo=UTC),
        duration_sec=300,
        hr_series=hr,
    )

    week1 = client.get(
        "/api/v1/calendar/week",
        params={"date": "2026-12-01", "timezone": "UTC", "include_compliance": "true"},
        headers=headers,
    ).json()
    comp1 = next(d for d in week1["days"] if d["date"] == "2026-12-01")["matches"][0]["compliance"]
    assert comp1["channel"] == "hr"
    assert comp1["work_intervals_total"] == 4
    assert comp1["work_intervals_hit"] == 2
    assert comp1["band"] == "partial"
    assert comp1["steps"][-2]["status"] == "missed"

    # Day 2: Activity without 1 Hz samples degrades honestly to duration_only.
    add_workout(client, headers, plan["id"], day="2026-12-02", dsl="30m Z2", sport="running")
    _seed_activity_with_samples(
        database,
        athlete,
        sport="run",
        start_at=datetime(2026, 12, 2, 8, 0, tzinfo=UTC),
        duration_sec=1800,
    )
    week2 = client.get(
        "/api/v1/calendar/week",
        params={"date": "2026-12-02", "timezone": "UTC", "include_compliance": "true"},
        headers=headers,
    ).json()
    comp2 = next(d for d in week2["days"] if d["date"] == "2026-12-02")["matches"][0]["compliance"]
    assert comp2["channel"] == "duration_only"
    assert comp2["duration_pct"] == 100.0
    assert comp2["target_pct"] is None
    assert comp2["work_intervals_hit"] is None
    assert comp2["overall_pct"] == 100.0
    assert comp2["band"] == "on_plan"
