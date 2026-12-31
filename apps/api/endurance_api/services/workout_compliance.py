"""Plan-vs-actual workout compliance built on the pure Rust core engine."""

from __future__ import annotations

from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal

import endurance_core
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity
from endurance_api.models.planning import PlannedWorkout
from endurance_api.services import ingestion, performance, planning, workout_dsl

if TYPE_CHECKING:
    from endurance_core import PlannedComplianceStep

ComplianceChannel = Literal["power", "hr", "pace", "duration_only"]

# 5-zone bounds as fractions of threshold (FTP/CP for power, LTHR for HR, threshold speed for pace).
_POWER_ZONE_BOUNDS: dict[int, tuple[float | None, float | None]] = {
    1: (0.0, 0.55),
    2: (0.55, 0.75),
    3: (0.75, 0.90),
    4: (0.90, 1.05),
    5: (1.05, None),
}
_HR_LTHR_ZONE_BOUNDS: dict[int, tuple[float | None, float | None]] = {
    1: (0.0, 0.81),
    2: (0.81, 0.89),
    3: (0.89, 0.94),
    4: (0.94, 1.00),
    5: (1.00, None),
}
_HR_MAX_ZONE_BOUNDS: dict[int, tuple[float | None, float | None]] = {
    1: (0.0, 0.68),
    2: (0.68, 0.78),
    3: (0.78, 0.87),
    4: (0.87, 0.93),
    5: (0.93, None),
}
_PACE_SPEED_ZONE_BOUNDS: dict[int, tuple[float | None, float | None]] = {
    1: (0.0, 0.78),
    2: (0.78, 0.88),
    3: (0.88, 0.95),
    4: (0.95, 1.03),
    5: (1.03, None),
}
_SINGLE_VALUE_BAND = 0.05


@dataclass(frozen=True)
class _FlatStep:
    step: workout_dsl.WorkoutStep
    duration_sec: int
    zone: int | None
    is_work: bool


def _zone_number(target: workout_dsl.ResolvedTarget) -> int | None:
    for raw in (target.zone, target.hr_zone, target.pace_zone):
        if raw and len(raw) == 2 and raw[0] == "Z" and raw[1] in "12345":
            return int(raw[1])
    frac = target.power_fraction_ftp or target.power_fraction_cp
    if frac is not None:
        if frac < 0.55:
            return 1
        if frac < 0.75:
            return 2
        if frac < 0.90:
            return 3
        if frac < 1.05:
            return 4
        return 5
    return None


def _flatten_steps(
    steps: tuple[workout_dsl.WorkoutStep, ...],
    *,
    in_repeat: bool = False,
    repeat_work_indices: set[int] | None = None,
) -> list[_FlatStep]:
    flat: list[_FlatStep] = []
    for idx, step in enumerate(steps):
        if step.kind == "repeat":
            count = step.count or 0
            if count <= 0 or not step.steps:
                continue
            # Identify work substeps inside a repeat: non-rest steps with the highest zone/intensity
            # (or first step when zones are identical/unset).
            sub_zones = [
                None
                if s.kind == "rest"
                else (_zone_number(s.target) or (2 if s.target.has_channel() else None))
                for s in step.steps
            ]
            max_zone = max((z for z in sub_zones if z is not None), default=None)
            work_indices: set[int] = set()
            if len(step.steps) == 1:
                if step.steps[0].kind != "rest":
                    work_indices.add(0)
            else:
                for sub_i, sub in enumerate(step.steps):
                    if sub.kind == "rest":
                        continue
                    z = sub_zones[sub_i]
                    is_peak = max_zone is not None and z is not None and z == max_zone and z >= 2
                    if is_peak or (max_zone is None and sub_i == 0):
                        work_indices.add(sub_i)
            for _ in range(count):
                flat.extend(
                    _flatten_steps(
                        step.steps, in_repeat=True, repeat_work_indices=work_indices
                    )
                )
            continue

        if step.seconds is None or step.seconds <= 0:
            continue
        zone = 1 if step.kind == "rest" else _zone_number(step.target)
        if in_repeat:
            is_work = repeat_work_indices is not None and idx in repeat_work_indices
        else:
            is_work = step.kind != "rest" and (zone is not None and zone >= 3)
        flat.append(_FlatStep(step=step, duration_sec=step.seconds, zone=zone, is_work=is_work))
    return flat


def _scale_bounds(
    ref: float, bounds: tuple[float | None, float | None]
) -> tuple[float | None, float | None]:
    lo, hi = bounds
    return (
        None if lo is None else round(ref * lo, 2),
        None if hi is None else round(ref * hi, 2),
    )


def _single_band(val: float, digits: int = 2) -> tuple[float, float]:
    return (
        round(val * (1.0 - _SINGLE_VALUE_BAND), digits),
        round(val * (1.0 + _SINGLE_VALUE_BAND), digits),
    )


def _step_bounds_for_channel(
    item: _FlatStep,
    channel: Literal["power", "hr", "pace"],
    sport: workout_dsl.Sport,
    thresholds: workout_dsl.Thresholds,
) -> tuple[float | None, float | None]:
    if item.step.kind == "rest":
        return (None, None)
    target = item.step.target

    if channel == "power":
        if target.power_range_watts is not None:
            return target.power_range_watts
        if target.power_watts is not None and target.power_watts > 0:
            if (
                item.zone is not None
                and target.power_fraction_ftp is None
                and target.power_fraction_cp is None
            ):
                ref = (
                    thresholds.running_cp_watts
                    if sport == "running"
                    else (thresholds.cycling_cp_watts or thresholds.ftp_watts)
                )
                if ref and ref > 0:
                    return _scale_bounds(ref, _POWER_ZONE_BOUNDS[item.zone])
            if target.zone is not None and not target.power_range_watts:
                ref = (
                    thresholds.running_cp_watts
                    if sport == "running"
                    else (thresholds.cycling_cp_watts or thresholds.ftp_watts)
                )
                if ref and ref > 0 and item.zone is not None:
                    return _scale_bounds(ref, _POWER_ZONE_BOUNDS[item.zone])
            return _single_band(target.power_watts, 2)
        if item.zone is not None:
            ref = (
                thresholds.running_cp_watts
                if sport == "running"
                else (thresholds.cycling_cp_watts or thresholds.ftp_watts)
            )
            if ref and ref > 0:
                return _scale_bounds(ref, _POWER_ZONE_BOUNDS[item.zone])
        return (None, None)

    if channel == "hr":
        if target.hr_range_bpm is not None:
            return target.hr_range_bpm
        lthr = thresholds.threshold_hr_for(sport)
        max_hr = thresholds.max_hr_for(sport)
        if item.zone is not None and (target.hr_zone is not None or target.zone is not None):
            if lthr and lthr > 0:
                return _scale_bounds(lthr, _HR_LTHR_ZONE_BOUNDS[item.zone])
            if max_hr and max_hr > 0:
                return _scale_bounds(max_hr, _HR_MAX_ZONE_BOUNDS[item.zone])
        if target.hr_bpm is not None and target.hr_bpm > 0:
            return _single_band(target.hr_bpm, 2)
        return (None, None)

    # channel == "pace" -> speed in m/s (higher is faster, matching low <= v <= high)
    if target.pace_range_sec_km is not None:
        fast_sec, slow_sec = target.pace_range_sec_km
        if fast_sec > 0 and slow_sec > 0:
            return (round(1000.0 / slow_sec, 3), round(1000.0 / fast_sec, 3))
    if target.pace_range_sec_100m is not None:
        fast_sec, slow_sec = target.pace_range_sec_100m
        if fast_sec > 0 and slow_sec > 0:
            return (round(100.0 / slow_sec, 3), round(100.0 / fast_sec, 3))
    if item.zone is not None and (target.pace_zone is not None or target.zone is not None):
        thr_pace = thresholds.threshold_pace_sec_km
        if sport == "running" and thr_pace and thr_pace > 0:
            return _scale_bounds(1000.0 / thr_pace, _PACE_SPEED_ZONE_BOUNDS[item.zone])
        if sport == "swimming" and thresholds.css_mps and thresholds.css_mps > 0:
            return _scale_bounds(thresholds.css_mps, _PACE_SPEED_ZONE_BOUNDS[item.zone])
    if target.pace_sec_km is not None and target.pace_sec_km > 0:
        return _single_band(1000.0 / target.pace_sec_km, 3)
    if target.pace_sec_100m is not None and target.pace_sec_100m > 0:
        return _single_band(100.0 / target.pace_sec_100m, 3)
    return (None, None)


def _aligned_stream(
    rows: list[performance.Sample], index: int
) -> list[float | None]:
    if not rows:
        return []
    max_offset = max((r[0] for r in rows if r[0] >= 0), default=-1)
    if max_offset < 0:
        return []
    # Cap stream allocation against corrupt multi-day offsets (24h max single session).
    length = min(max_offset + 1, 86_400)
    channel: list[float | None] = [None] * length
    for row in rows:
        offset = row[0]
        if 0 <= offset < length:
            val = row[index]
            if val is not None and val >= 0:
                channel[offset] = float(val)
    return channel


def _channel_order(
    sport: workout_dsl.Sport,
    flat: list[_FlatStep],
    prefs: workout_dsl.TargetPreferences,
) -> list[Literal["power", "hr", "pace"]]:
    has_explicit_power = any(
        s.step.target.power_range_watts is not None
        or s.step.target.power_fraction_ftp is not None
        or s.step.target.power_fraction_cp is not None
        or (s.step.target.power_watts is not None and s.step.target.zone is None)
        for s in flat
    )
    has_explicit_hr = any(
        s.step.target.hr_range_bpm is not None
        or s.step.target.hr_zone is not None
        or (s.step.target.hr_bpm is not None and s.step.target.zone is None)
        for s in flat
    )
    has_explicit_pace = any(
        s.step.target.pace_range_sec_km is not None
        or s.step.target.pace_range_sec_100m is not None
        or s.step.target.pace_zone is not None
        or s.step.target.css_offset_sec is not None
        for s in flat
    )
    if has_explicit_power:
        return ["power", "hr", "pace"]
    if has_explicit_hr and not has_explicit_pace:
        return ["hr", "power", "pace"]
    if has_explicit_pace:
        return ["pace", "hr", "power"]
    if sport == "cycling":
        return ["hr", "power"] if prefs.cycling == "hr" else ["power", "hr"]
    if sport == "running":
        if prefs.running == "hr":
            return ["hr", "pace", "power"]
        if prefs.running == "cp":
            return ["power", "pace", "hr"]
        return ["pace", "power", "hr"]
    if sport == "swimming":
        return ["hr", "pace"] if prefs.swimming == "hr" else ["pace", "hr"]
    return ["hr"]


def evaluate_session_compliance(
    db: Session,
    workout: PlannedWorkout,
    activity: Activity,
) -> dict[str, Any]:
    """Compute step-by-step and overall plan-vs-actual compliance for a matched workout."""
    thresholds = planning.thresholds_on(db, workout.owner_id, workout.scheduled_date)
    flat: list[_FlatStep] = []
    parsed_sport: workout_dsl.Sport = "running"
    parsed_duration: int | None = (
        round(workout.duration_sec) if workout.duration_sec is not None else None
    )

    try:
        parsed = workout_dsl.parse_workout(
            workout.workout_dsl, workout.sport, thresholds
        )
        parsed_sport = parsed.sport
        flat = _flatten_steps(parsed.steps)
        if parsed.duration_sec is not None:
            parsed_duration = parsed.duration_sec
    except workout_dsl.WorkoutDslError:
        pass

    members = ingestion.group_members(db, activity)
    rows = performance._samples(db, activity, members)

    stream_by_channel: dict[Literal["power", "hr", "pace"], list[float | None]] = {
        "power": _aligned_stream(rows, 1),
        "hr": _aligned_stream(rows, 2),
        "pace": _aligned_stream(rows, 3),
    }

    chosen_channel: ComplianceChannel = "duration_only"
    chosen_samples: list[float | None] = []
    core_steps: list[PlannedComplianceStep] = []

    if flat:
        for candidate in _channel_order(parsed_sport, flat, thresholds.target_preferences):
            stream = stream_by_channel[candidate]
            if not any(v is not None for v in stream):
                continue
            built: list[PlannedComplianceStep] = []
            has_any_target = False
            for item in flat:
                lo, hi = _step_bounds_for_channel(item, candidate, parsed_sport, thresholds)
                if lo is not None or hi is not None:
                    has_any_target = True
                built.append(
                    {
                        "duration_sec": item.duration_sec,
                        "target_low": lo,
                        "target_high": hi,
                        "is_work": item.is_work,
                        "zone": item.zone,
                    }
                )
            if has_any_target:
                chosen_channel = candidate
                chosen_samples = stream
                core_steps = built
                break

        if not core_steps:
            core_steps = [
                {
                    "duration_sec": item.duration_sec,
                    "target_low": None,
                    "target_high": None,
                    "is_work": item.is_work,
                    "zone": item.zone,
                }
                for item in flat
            ]

    actual_duration: int | None = (
        round(activity.duration_sec) if activity.duration_sec is not None else None
    )
    report = endurance_core.evaluate_workout_compliance(
        core_steps,
        chosen_samples,
        planned_duration_sec=parsed_duration,
        actual_duration_sec=actual_duration,
    )
    return {**report, "channel": chosen_channel}
