"""Unit tests for plan-vs-actual interval breakdown."""

from endurance_api.services import workout_dsl
from endurance_api.services.interval_breakdown import Sample, compute_interval_breakdown


def test_compute_interval_breakdown_cycling_power_repeats() -> None:
    dsl = "2m 150-170W\n2x (2m 240-260W / 1m 120-140W)\n2m 150-170W"
    # Total duration: 120 + 2*(120+60) + 120 = 600s
    samples: list[Sample] = []
    for sec in range(600):
        if sec < 120:
            power = 160.0  # in 150-170W
        elif sec < 240:
            power = 250.0  # rep 1 work: 100% hit
        elif sec < 300:
            power = 130.0  # rep 1 rec: 100% hit
        elif sec < 420:
            power = 200.0  # rep 2 work: missed (below 240-260W)
        elif sec < 480:
            power = 130.0  # rep 2 rec: 100% hit
        else:
            power = 160.0  # cooldown: 100% hit
        samples.append((sec, power, 145.0, 9.0, 100.0))

    res = compute_interval_breakdown(
        workout_id="w-1",
        workout_name="Threshold intervals",
        workout_dsl_text=dsl,
        sport="cycling",
        thresholds=workout_dsl.Thresholds(ftp_watts=250.0),
        samples=samples,
    )
    assert res is not None
    assert len(res["steps"]) == 6
    assert res["steps"][0]["status"] == "hit"
    assert res["steps"][1]["in_zone_pct"] == 100.0
    assert res["steps"][3]["in_zone_pct"] == 0.0
    assert res["steps"][3]["status"] == "missed"
    assert res["overall_in_zone_pct"] == 80.0


def test_compute_interval_breakdown_missing_telemetry_stays_none() -> None:
    dsl = "5m 200-220W"
    samples: list[Sample] = [(sec, None, None, None, None) for sec in range(300)]

    res = compute_interval_breakdown(
        workout_id="w-2",
        workout_name="No sensor workout",
        workout_dsl_text=dsl,
        sport="cycling",
        thresholds=workout_dsl.Thresholds(ftp_watts=250.0),
        samples=samples,
    )
    assert res is not None
    step = res["steps"][0]
    assert step["avg_power_w"] is None
    assert step["avg_hr_bpm"] is None
    assert step["avg_pace_sec_km"] is None
    assert step["in_zone_pct"] is None
    assert step["status"] == "unmeasured"
    assert res["overall_in_zone_pct"] is None


def test_compute_interval_breakdown_invalid_dsl_returns_none() -> None:
    res = compute_interval_breakdown(
        workout_id="w-3",
        workout_name="Broken",
        workout_dsl_text="not valid ((( dsl",
        sport="running",
        thresholds=workout_dsl.Thresholds(),
        samples=[(0, None, 140.0, 3.3, 10.0)],
    )
    assert res is None
