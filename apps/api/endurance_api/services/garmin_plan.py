"""Curate Garmin Connect scheduled workouts into a small read-only display model."""

from __future__ import annotations

from typing import Any

SPORT_NAMES = {
    "running": "run",
    "cycling": "bike",
    "swimming": "swim",
    "lap_swimming": "swim",
    "strength_training": "strength",
    "cross_country_skiing": "nordic_ski",
    "xc_ski": "nordic_ski",
    "xc_classic_ski": "nordic_ski",
    "xc_skate_ski": "nordic_ski",
    "roller_skiing": "roller_ski",
    "ski_erg": "ski_erg",
    "alpine_skiing": "alpine_ski",
    "resort_skiing": "alpine_ski",
    "backcountry_skiing": "backcountry_ski",
    "snowboarding": "snowboard",
    "ice_hockey": "hockey",
    "hockey": "hockey",
    "rowing": "rowing",
    "indoor_rowing": "rowing",
    "crossfit": "crossfit",
}

STEP_NAMES = {
    "warmup": "warmup",
    "cooldown": "cooldown",
    "interval": "interval",
    "recovery": "recovery",
    "rest": "rest",
    "repeat": "repeat",
}


def _number(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value)


def _zone(value: Any) -> int | None:
    number = _number(value)
    if number is None and isinstance(value, str):
        try:
            number = float(value.strip())
        except ValueError:
            number = None
    if number is None or number != int(number):
        return None
    zone = int(number)
    return zone if 1 <= zone <= 7 else None


def _clock(seconds: float) -> str:
    total = int(round(seconds))
    minutes, secs = divmod(total, 60)
    return f"{minutes}:{secs:02d}"


def _target_text(step: dict[str, Any], sport: str) -> str | None:
    for (
        type_field,
        low_field,
        high_field,
        zone_field,
    ) in (
        ("targetType", "targetValueOne", "targetValueTwo", "zoneNumber"),
        ("secondaryTargetType", "secondaryTargetValueOne", "secondaryTargetValueTwo",
         "secondaryZoneNumber"),
    ):
        target = step.get(type_field)
        if not isinstance(target, dict):
            continue
        key = target.get("workoutTargetTypeKey")
        if not key or key == "no.target":
            continue
        low = _number(step.get(low_field))
        if low is None:
            low = _number(target.get(low_field))
        high = _number(step.get(high_field))
        if high is None:
            high = _number(target.get(high_field))
        zone = _zone(step.get(zone_field))
        if zone is None:
            zone = _zone(target.get(zone_field))
        if key in ("power.between", "power.zone") and low is not None and high is not None:
            return f"{round(low)}–{round(high)} W"
        if key == "heart.rate.zone" and low is not None and high is not None:
            return f"{round(low)}–{round(high)} bpm"
        if key == "heart.rate.zone" and zone is not None:
            return f"HR Z{zone}"
        if key == "power.zone" and zone is not None:
            return f"Power Z{zone}"
        if key == "pace.zone" and low is not None and high is not None and low > 0 and high > 0:
            if sport == "swim":
                fast, slow = 100 / high, 100 / low
                return f"{_clock(fast)}–{_clock(slow)}/100m"
            fast, slow = 1000 / high, 1000 / low
            return f"{_clock(fast)}–{_clock(slow)}/km"
        if key == "pace.zone" and zone is not None:
            return f"Pace Z{zone}"
        return None
    return None


def _step(raw: Any, sport: str, depth: int = 0) -> dict[str, Any] | None:
    if not isinstance(raw, dict) or depth > 16:
        return None
    if raw.get("type") == "RepeatGroupDTO":
        repeat = raw.get("numberOfIterations")
        if not isinstance(repeat, int):
            repeat = _number(raw.get("endConditionValue"))
            repeat = int(repeat) if repeat is not None else 1
        children = [
            item for item in (
                _step(child, sport, depth + 1)
                for child in (raw.get("workoutSteps") or [])
            ) if item is not None
        ]
        return {"kind": "repeat", "repeat": max(1, repeat), "steps": children}
    step_type = raw.get("stepType")
    type_key = step_type.get("stepTypeKey") if isinstance(step_type, dict) else None
    condition = raw.get("endCondition")
    condition_key = (
        condition.get("conditionTypeKey") if isinstance(condition, dict) else None
    )
    value = _number(raw.get("endConditionValue"))
    duration = value if condition_key in ("time", "fixed.rest") else None
    distance = value if condition_key == "distance" else None
    description = raw.get("description")
    cleaned = description.strip() if isinstance(description, str) else ""
    return {
        "kind": "step",
        "step_type": STEP_NAMES.get(str(type_key), "interval"),
        "duration_sec": duration,
        "distance_m": distance,
        "target": _target_text(raw, sport),
        "description": cleaned or None,
    }


def curate_workout(entry: dict[str, Any], details: dict[str, Any]) -> dict[str, Any]:
    """Combine a Garmin schedule summary and workout details for the UI."""
    sport_info = details.get("sportType")
    sport_key = sport_info.get("sportTypeKey") if isinstance(sport_info, dict) else None
    if not isinstance(sport_key, str):
        raw_type = entry.get("workoutType")
        sport_key = raw_type if isinstance(raw_type, str) else ""
    sport = SPORT_NAMES.get(sport_key, sport_key or "other")
    name = details.get("workoutName") or entry.get("workoutName") or entry.get("name")
    duration = (
        _number(details.get("estimatedDuration"))
        or _number(details.get("estimatedDurationInSecs"))
        or _number(entry.get("estimatedDurationInSecs"))
    )
    distance = (
        _number(details.get("estimatedDistance"))
        or _number(details.get("estimatedDistanceInMeters"))
        or _number(entry.get("estimatedDistanceInMeters"))
    )
    segments = details.get("workoutSegments")
    steps: list[dict[str, Any]] = []
    if isinstance(segments, list):
        for segment in segments:
            if not isinstance(segment, dict):
                continue
            for raw in segment.get("workoutSteps") or []:
                step = _step(raw, sport)
                if step is not None:
                    steps.append(step)
    description = details.get("description")
    return {
        "workout_id": entry.get("workoutId") or details.get("workoutId"),
        "workout_uuid": entry.get("workoutUuid") or details.get("workoutUuid"),
        "name": name if isinstance(name, str) and name.strip() else "Garmin Workout",
        "sport": sport,
        "duration_sec": duration,
        "distance_m": distance,
        "description": description if isinstance(description, str) else None,
        "steps": steps,
    }


def curate_scheduled(
    entries: list[dict[str, Any]], details_by_id: dict[str, dict[str, Any]]
) -> list[dict[str, Any]]:
    result = []
    for entry in entries:
        key = str(entry.get("workoutId") or entry.get("workoutUuid"))
        result.append(curate_workout(entry, details_by_id.get(key, {})))
    return result
