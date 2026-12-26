from __future__ import annotations

import pytest

from endurance_api.services import garmin_connect_workout, workout_dsl


def test_hr_range_bpm_parses_and_exports_to_garmin() -> None:
    parsed = workout_dsl.parse_workout("45m HR 135-150", "cycling")
    target = parsed.primary
    assert target.hr_range_bpm == (135.0, 150.0)
    assert target.hr_bpm == 142.5
    steps = workout_dsl.to_core_steps(parsed.steps)
    assert steps[0]["notes"] == "HR 135-150 bpm"

    garmin = garmin_connect_workout.build_garmin_workout("HR range", parsed)
    step = garmin["workoutSegments"][0]["workoutSteps"][0]
    assert step["targetType"]["workoutTargetTypeKey"] == "heart.rate.zone"
    assert step["targetValueOne"] == 135.0
    assert step["targetValueTwo"] == 150.0


def test_hr_range_bpm_suffix_and_secondary() -> None:
    parsed = workout_dsl.parse_workout("30m 150-170W + 130-145 bpm", "cycling")
    target = parsed.primary
    assert target.power_range_watts == (150.0, 170.0)
    assert target.hr_range_bpm == (130.0, 145.0)
    steps = workout_dsl.to_core_steps(parsed.steps)
    assert steps[0]["notes"] == "Power 150-170W; HR 130-145 bpm"


def test_running_pace_range_parses_and_exports_speed_range() -> None:
    parsed = workout_dsl.parse_workout("40m Pace 4:30-4:50/km", "running")
    target = parsed.primary
    assert target.pace_range_sec_km == (270.0, 290.0)
    assert target.pace_sec_km == 280.0
    steps = workout_dsl.to_core_steps(parsed.steps)
    assert steps[0]["notes"] == "Pace 4:30-4:50/km"

    garmin = garmin_connect_workout.build_garmin_workout("Pace range", parsed)
    step = garmin["workoutSegments"][0]["workoutSteps"][0]
    assert step["targetType"]["workoutTargetTypeKey"] == "pace.zone"
    assert step["targetValueOne"] == pytest.approx(1000.0 / 290.0, rel=1e-5)
    assert step["targetValueTwo"] == pytest.approx(1000.0 / 270.0, rel=1e-5)


def test_swimming_pace_range_distance_and_notes() -> None:
    parsed = workout_dsl.parse_workout("400m Pace 1:40-1:50/100m", "swimming")
    assert parsed.steps[0].kind == "distance"
    assert parsed.steps[0].meters == 400
    target = parsed.primary
    assert target.pace_range_sec_100m == (100.0, 110.0)
    assert target.pace_sec_100m == 105.0
    steps = workout_dsl.to_core_steps(parsed.steps)
    assert steps[0]["notes"] == "Pace 1:40-1:50/100m"


def test_pace_range_rejects_inverted_or_zero_and_reversed_normalizes() -> None:
    parsed = workout_dsl.parse_workout("30m Pace 4:50-4:30/km", "running")
    assert parsed.primary.pace_range_sec_km == (270.0, 290.0)
    with pytest.raises(workout_dsl.WorkoutDslError):
        workout_dsl.parse_workout("30m HR 160-140", "running")
    with pytest.raises(workout_dsl.WorkoutDslError):
        workout_dsl.parse_workout("30m HR 0-140", "running")
    with pytest.raises(workout_dsl.WorkoutDslError):
        workout_dsl.parse_workout("30m Pace 0:00-4:30/km", "running")


def test_hr_and_pace_zones_resolve_from_thresholds() -> None:
    thresholds = workout_dsl.Thresholds(
        threshold_hr_bpm=170.0,
        threshold_pace_sec_km=280.0,
        css_mps=1.0,
    )
    hr_parsed = workout_dsl.parse_workout("45m HR Z2", "cycling", thresholds)
    assert hr_parsed.primary.hr_zone == "Z2"
    assert hr_parsed.primary.hr_bpm == pytest.approx(170.0 * 0.85)

    run_parsed = workout_dsl.parse_workout("45m Pace Z2", "running", thresholds)
    assert run_parsed.primary.pace_zone == "Z2"
    assert run_parsed.primary.pace_sec_km == pytest.approx(280.0 / 0.84)

    swim_parsed = workout_dsl.parse_workout("30m Pace Z2", "swimming", thresholds)
    assert swim_parsed.primary.pace_zone == "Z2"
    assert swim_parsed.primary.pace_sec_100m == pytest.approx(100.0 / 0.86)

    no_thresholds = workout_dsl.parse_workout("45m Pace Z2", "running")
    assert no_thresholds.primary.pace_zone == "Z2"
    assert no_thresholds.primary.pace_sec_km is None
    assert workout_dsl.to_core_steps(no_thresholds.steps)[0]["notes"] == "Pace Z2"

    garmin = garmin_connect_workout.build_garmin_workout("Pace Z2", no_thresholds)
    step = garmin["workoutSegments"][0]["workoutSteps"][0]
    assert step["targetType"]["workoutTargetTypeKey"] == "pace.zone"
    assert step["zoneNumber"] == 2


def test_garmin_hr_range_clamps_high_values_without_inverting() -> None:
    parsed = workout_dsl.parse_workout("30m HR 260-280", "cycling")
    garmin = garmin_connect_workout.build_garmin_workout("Clamp HR", parsed)
    step = garmin["workoutSegments"][0]["workoutSteps"][0]
    assert step["targetValueOne"] == 249.0
    assert step["targetValueTwo"] == 250.0


def test_parse_workout_supports_inline_repeats_separated_by_slash() -> None:
    thresholds = workout_dsl.Thresholds(ftp_watts=230.0)
    multiline = workout_dsl.parse_workout(
        "15m Z1\n3x(10m Z4 / 5m Z1)\n10m Z1", "cycling", thresholds
    )
    inline = workout_dsl.parse_workout(
        "15m Z1 / 3x(10m Z4 / 5m Z1) / 10m Z1", "cycling", thresholds
    )
    assert inline.duration_sec == multiline.duration_sec == 4200
    assert len(inline.steps) == 3
    assert inline.steps[1].kind == "repeat"
    assert inline.steps[1].count == 3

    saturday = workout_dsl.parse_workout(
        "40m Z2 / 3x(12m 220-230W / 8m Z1) / 50m Z2", "cycling", thresholds
    )
    assert saturday.duration_sec == 9000
    assert len(saturday.steps) == 3
    assert saturday.steps[1].kind == "repeat"
