"""Convert Endurance Hunters Workout DSL into Garmin Connect workout JSON."""

from __future__ import annotations

from typing import Any

from endurance_api.services.workout_dsl import ParsedWorkout, ResolvedTarget, WorkoutStep

SPORT_TYPES: dict[str, tuple[int, str]] = {
    "running": (1, "running"),
    "cycling": (2, "cycling"),
    "swimming": (4, "swimming"),
    "strength": (5, "strength_training"),
}

STEP_TYPES = {
    "warmup": (1, "warmup"),
    "cooldown": (2, "cooldown"),
    "interval": (3, "interval"),
    "recovery": (4, "recovery"),
    "rest": (5, "rest"),
    "repeat": (6, "repeat"),
}

END_CONDITIONS = {
    "time": (2, "time"),
    "distance": (3, "distance"),
    "iterations": (7, "iterations"),
    "fixed.rest": (8, "fixed.rest"),
}

TARGET_TYPES = {
    "no.target": 1,
    "power.zone": 2,
    "heart.rate.zone": 4,
    "pace.zone": 6,
}

MAX_DEPTH = 16


def _target_object(key: str) -> dict[str, Any]:
    return {"workoutTargetTypeId": TARGET_TYPES[key], "workoutTargetTypeKey": key}


def _power_range(watts: float) -> tuple[float, float]:
    low = max(0.0, round(watts * 0.95, 1))
    high = round(max(watts * 1.05, low + 1.0), 1)
    return low, high


def _speed_range(
    pace_sec_km: float | None,
    pace_sec_100m: float | None,
    pace_range_sec_km: tuple[float, float] | None = None,
    pace_range_sec_100m: tuple[float, float] | None = None,
) -> tuple[float, float]:
    if pace_range_sec_100m is not None and pace_range_sec_100m[0] > 0:
        return (
            round(100.0 / pace_range_sec_100m[1], 7),
            round(100.0 / pace_range_sec_100m[0], 7),
        )
    if pace_range_sec_km is not None and pace_range_sec_km[0] > 0:
        return (
            round(1000.0 / pace_range_sec_km[1], 7),
            round(1000.0 / pace_range_sec_km[0], 7),
        )
    if pace_sec_100m is not None and pace_sec_100m > 0:
        speed = 100.0 / pace_sec_100m
    elif pace_sec_km is not None and pace_sec_km > 0:
        speed = 1000.0 / pace_sec_km
    else:
        raise ValueError("missing pace target")
    return round(speed * 0.97, 7), round(speed * 1.03, 7)


def _hr_fields(target: ResolvedTarget, *, secondary: bool = False) -> dict[str, Any]:
    if secondary:
        type_field, low_field, high_field, zone_field = (
            "secondaryTargetType", "secondaryTargetValueOne",
            "secondaryTargetValueTwo", "secondaryZoneNumber",
        )
    else:
        type_field, low_field, high_field, zone_field = (
            "targetType", "targetValueOne", "targetValueTwo", "zoneNumber",
        )
    if target.hr_range_bpm is not None:
        low = min(249, max(1, int(round(target.hr_range_bpm[0]))))
        high = min(250, max(low + 1, int(round(target.hr_range_bpm[1]))))
        return {
            type_field: _target_object("heart.rate.zone"),
            low_field: float(low),
            high_field: float(high),
        }
    if target.hr_bpm is not None:
        center = int(round(target.hr_bpm))
        low = max(1, center - 5)
        high = min(250, center + 5)
        if low == high:
            high = min(250, low + 1)
        return {
            type_field: _target_object("heart.rate.zone"),
            low_field: float(low),
            high_field: float(high),
        }
    zone = target.hr_zone or target.zone
    if zone and len(zone) == 2 and zone[0] == "Z" and zone[1] in "12345":
        return {
            type_field: _target_object("heart.rate.zone"),
            zone_field: int(zone[1]),
        }
    return {}


def _step_targets(step: WorkoutStep, sport: str) -> dict[str, Any]:
    target = step.target
    if step.kind == "rest":
        return {"targetType": _target_object("no.target")}
    if sport == "cycling" and target.power_watts is not None:
        if target.power_range_watts is not None:
            low, high = target.power_range_watts
        else:
            low, high = _power_range(target.power_watts)
        fields: dict[str, Any] = {
            "targetType": _target_object("power.zone"),
            "targetValueOne": float(low),
            "targetValueTwo": float(high),
        }
        if target.hr_bpm is not None or target.hr_zone is not None:
            fields.update(_hr_fields(target, secondary=True))
        return fields
    if sport in ("running", "swimming") and (
        target.pace_sec_km is not None
        or target.pace_sec_100m is not None
        or target.pace_range_sec_km is not None
        or target.pace_range_sec_100m is not None
    ):
        low, high = _speed_range(
            target.pace_sec_km,
            target.pace_sec_100m,
            target.pace_range_sec_km,
            target.pace_range_sec_100m,
        )
        if sport == "swimming":
            fields = {
                "targetType": _target_object("no.target"),
                "secondaryTargetType": _target_object("pace.zone"),
                "secondaryTargetValueOne": low,
                "secondaryTargetValueTwo": high,
            }
        else:
            fields = {
                "targetType": _target_object("pace.zone"),
                "targetValueOne": low,
                "targetValueTwo": high,
            }
            if target.hr_bpm is not None or target.hr_zone is not None:
                fields.update(_hr_fields(target, secondary=True))
        return fields
    if sport == "running" and target.power_watts is not None:
        if target.power_range_watts is not None:
            low, high = target.power_range_watts
        else:
            low, high = _power_range(target.power_watts)
        fields = {
            "targetType": _target_object("power.zone"),
            "targetValueOne": float(low),
            "targetValueTwo": float(high),
        }
        if target.hr_bpm is not None or target.hr_zone is not None:
            fields.update(_hr_fields(target, secondary=True))
        return fields
    if (
        sport in ("running", "swimming")
        and target.pace_zone
        and len(target.pace_zone) == 2
        and target.pace_zone[0] == "Z"
        and target.pace_zone[1] in "12345"
    ):
        zone_num = int(target.pace_zone[1])
        if sport == "swimming":
            return {
                "targetType": _target_object("no.target"),
                "secondaryTargetType": _target_object("pace.zone"),
                "secondaryZoneNumber": zone_num,
            }
        fields = {
            "targetType": _target_object("pace.zone"),
            "zoneNumber": zone_num,
        }
        if target.hr_bpm is not None or target.hr_zone is not None:
            fields.update(_hr_fields(target, secondary=True))
        return fields
    if target.hr_bpm is not None or target.hr_zone is not None:
        fields = _hr_fields(target)
        if fields:
            return fields
    if target.zone:
        fields = _hr_fields(ResolvedTarget(zone=target.zone))
        if fields:
            return fields
    return {"targetType": _target_object("no.target")}


def _description(step: WorkoutStep) -> dict[str, str]:
    label = step.label.strip()
    if not label:
        return {}
    return {"description": label[:255]}


def build_garmin_workout(name: str, parsed: ParsedWorkout) -> dict[str, Any]:
    """Build a Garmin Connect workout JSON payload for one parsed session."""
    if parsed.sport == "strength":
        raise ValueError("strength workouts have no Garmin Connect JSON export")
    sport_id, sport_key = SPORT_TYPES[parsed.sport]
    sport = {"sportTypeId": sport_id, "sportTypeKey": sport_key}
    order = 0

    def convert(step: WorkoutStep, depth: int) -> dict[str, Any]:
        nonlocal order
        if depth > MAX_DEPTH:
            raise ValueError("workout nesting is too deep")
        order += 1
        current_order = order
        if step.kind == "repeat":
            if step.count is None or step.count < 1:
                raise ValueError("invalid repeat count")
            return {
                "type": "RepeatGroupDTO",
                "stepOrder": current_order,
                "stepType": {
                    "stepTypeId": STEP_TYPES["repeat"][0],
                    "stepTypeKey": STEP_TYPES["repeat"][1],
                },
                "numberOfIterations": int(step.count),
                "smartRepeat": False,
                "endCondition": {
                    "conditionTypeId": END_CONDITIONS["iterations"][0],
                    "conditionTypeKey": END_CONDITIONS["iterations"][1],
                },
                "endConditionValue": float(step.count),
                "workoutSteps": [convert(child, depth + 1) for child in step.steps],
            }
        if step.kind == "distance":
            if step.meters is None or step.meters <= 0:
                raise ValueError("invalid distance step")
            end_key = "distance"
            end_value = float(step.meters)
            step_key = "interval"
        else:
            if step.seconds is None or step.seconds <= 0:
                raise ValueError("invalid time step")
            end_key = "fixed.rest" if step.kind == "rest" else "time"
            end_value = float(step.seconds)
            step_key = "rest" if step.kind == "rest" else "interval"
        result: dict[str, Any] = {
            "type": "ExecutableStepDTO",
            "stepOrder": current_order,
            "stepType": {
                "stepTypeId": STEP_TYPES[step_key][0],
                "stepTypeKey": STEP_TYPES[step_key][1],
            },
            "endCondition": {
                "conditionTypeId": END_CONDITIONS[end_key][0],
                "conditionTypeKey": END_CONDITIONS[end_key][1],
            },
            "endConditionValue": end_value,
            **_description(step),
            **_step_targets(step, parsed.sport),
        }
        return result

    steps = [convert(step, 0) for step in parsed.steps]
    if not steps:
        raise ValueError("workout is empty")
    payload: dict[str, Any] = {
        "workoutName": name.strip()[:120] or "Workout",
        "sportType": sport,
        "workoutSegments": [
            {
                "segmentOrder": 1,
                "sportType": sport,
                "workoutSteps": steps,
            }
        ],
    }
    if parsed.duration_sec is not None:
        payload["estimatedDurationInSecs"] = float(parsed.duration_sec)
    if parsed.distance_m is not None:
        payload["estimatedDistanceInMeters"] = float(parsed.distance_m)
    return payload
