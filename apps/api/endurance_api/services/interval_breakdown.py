"""Automatic plan-vs-actual interval breakdown for a recorded workout.

Compares flattened timed steps from the matched ``PlannedWorkout`` DSL against
the activity's 1-second measured samples (power, pace, heart rate). Missing
telemetry stays ``None`` — zeros never substitute for missing channels.
"""

from __future__ import annotations

from datetime import timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity
from endurance_api.models.planning import PlannedWorkout, WorkoutMatch
from endurance_api.services import workout_dsl, workout_matching

Sample = tuple[int, float | None, float | None, float | None, float | None]
TargetChannel = Literal["power", "pace", "hr"]
StepStatus = Literal["hit", "close", "missed", "unmeasured"]

MAX_FLAT_STEPS = 60
POINT_TOLERANCE = 0.05


def _flatten_steps(
    steps: tuple[workout_dsl.WorkoutStep, ...],
    out: list[tuple[str, int, workout_dsl.ResolvedTarget, bool]],
    prefix: str = "",
) -> None:
    for step in steps:
        if len(out) >= MAX_FLAT_STEPS:
            return
        if step.kind == "repeat" and step.count and step.count > 0:
            for rep in range(1, step.count + 1):
                tag = f"#{rep}/{step.count} · "
                rep_prefix = f"{prefix}{tag}" if prefix else tag
                _flatten_steps(step.steps, out, rep_prefix)
                if len(out) >= MAX_FLAT_STEPS:
                    return
            continue
        if step.seconds is None or step.seconds <= 0:
            continue
        label = f"{prefix}{step.label}".strip() if step.label else (prefix.rstrip(" ·") or "Step")
        out.append((label, int(step.seconds), step.target, step.kind == "rest"))


def _resolve_target_bounds(
    target: workout_dsl.ResolvedTarget,
    thresholds: workout_dsl.Thresholds,
    sport: workout_dsl.Sport,
) -> tuple[TargetChannel | None, float | None, float | None, str | None]:
    # 1. Power target
    if target.power_range_watts is not None:
        lo, hi = target.power_range_watts
        return "power", round(lo, 1), round(hi, 1), f"{round(lo)}–{round(hi)} W"
    if target.power_watts is not None and target.power_watts > 0:
        val = target.power_watts
        lo, hi = val * (1 - POINT_TOLERANCE), val * (1 + POINT_TOLERANCE)
        return "power", round(lo, 1), round(hi, 1), f"{round(val)} W"
    if target.power_fraction_ftp is not None and thresholds.ftp_watts and thresholds.ftp_watts > 0:
        val = target.power_fraction_ftp * thresholds.ftp_watts
        lo, hi = val * (1 - POINT_TOLERANCE), val * (1 + POINT_TOLERANCE)
        return "power", round(lo, 1), round(hi, 1), f"{round(lo)}–{round(hi)} W"

    # 2. Pace target (sec/km)
    if target.pace_range_sec_km is not None:
        lo, hi = sorted(target.pace_range_sec_km)
        return "pace", round(lo, 1), round(hi, 1), f"{_fmt_pace(lo)}–{_fmt_pace(hi)}/km"
    if target.pace_sec_km is not None and target.pace_sec_km > 0:
        val = target.pace_sec_km
        lo, hi = val * (1 - POINT_TOLERANCE), val * (1 + POINT_TOLERANCE)
        return "pace", round(lo, 1), round(hi, 1), f"{_fmt_pace(val)}/km"

    # 3. HR target (bpm)
    if target.hr_range_bpm is not None:
        lo, hi = sorted(target.hr_range_bpm)
        return "hr", round(lo, 1), round(hi, 1), f"{round(lo)}–{round(hi)} bpm"
    if target.hr_bpm is not None and target.hr_bpm > 0:
        val = target.hr_bpm
        lo, hi = val * (1 - POINT_TOLERANCE), val * (1 + POINT_TOLERANCE)
        return "hr", round(lo, 1), round(hi, 1), f"{round(val)} bpm"

    # 4. Fallback zone label without numeric thresholds
    if target.zone:
        # Try resolving zone numerically if thresholds exist
        if sport == "cycling" and thresholds.ftp_watts and thresholds.ftp_watts > 0:
            frac = workout_dsl.CYCLING_ZONE_FRACTIONS.get(target.zone)
            if frac:
                val = frac * thresholds.ftp_watts
                lo, hi = val * (1 - 0.08), val * (1 + 0.08)
                lbl = f"{target.zone} ({round(lo)}–{round(hi)} W)"
                return "power", round(lo, 1), round(hi, 1), lbl
        pace_thr = thresholds.threshold_pace_sec_km
        if sport == "running" and pace_thr and pace_thr > 0:
            frac = workout_dsl.RUNNING_ZONE_FRACTIONS.get(target.zone)
            if frac:
                val = pace_thr / frac
                lo, hi = val * (1 - 0.06), val * (1 + 0.06)
                lbl = f"{target.zone} ({_fmt_pace(lo)}–{_fmt_pace(hi)}/km)"
                return "pace", round(lo, 1), round(hi, 1), lbl
        return None, None, None, target.zone

    return None, None, None, None


def _fmt_pace(sec_km: float) -> str:
    total = max(0, round(sec_km))
    return f"{total // 60}:{total % 60:02d}"


def _status_for_pct(pct: float | None) -> StepStatus:
    if pct is None:
        return "unmeasured"
    if pct >= 80.0:
        return "hit"
    if pct >= 50.0:
        return "close"
    return "missed"


def compute_interval_breakdown(
    *,
    workout_id: str,
    workout_name: str,
    workout_dsl_text: str,
    sport: str,
    thresholds: workout_dsl.Thresholds,
    samples: list[Sample],
) -> dict[str, Any] | None:
    """Slice 1-second samples along planned DSL steps and compute adherence."""
    try:
        parsed = workout_dsl.parse_workout(workout_dsl_text, sport, thresholds)
    except workout_dsl.WorkoutDslError:
        return None

    flat: list[tuple[str, int, workout_dsl.ResolvedTarget, bool]] = []
    _flatten_steps(parsed.steps, flat)
    if not flat:
        return None

    step_rows: list[dict[str, Any]] = []
    cursor = 0
    total_measured_target_sec = 0
    total_in_zone_sec = 0

    for index, (label, planned_sec, target, is_rest) in enumerate(flat):
        start_sec = cursor
        end_sec = cursor + planned_sec
        cursor = end_sec

        window = [s for s in samples if start_sec <= s[0] < end_sec]
        powers = [s[1] for s in window if s[1] is not None]
        hrs = [s[2] for s in window if s[2] is not None]
        speeds = [s[3] for s in window if s[3] is not None and s[3] > 0.2]

        avg_power = round(sum(powers) / len(powers), 1) if powers else None
        avg_hr = round(sum(hrs) / len(hrs), 1) if hrs else None
        avg_pace = (
            round(1000.0 / (sum(speeds) / len(speeds)), 1) if speeds else None
        )

        channel, lo, hi, target_label = _resolve_target_bounds(target, thresholds, parsed.sport)
        in_zone_pct: float | None = None

        if channel is not None and lo is not None and hi is not None and not is_rest:
            values: list[float] = []
            if channel == "power":
                values = powers
            elif channel == "pace":
                values = [1000.0 / spd for spd in speeds]
            elif channel == "hr":
                values = hrs

            if values:
                hits = sum(1 for v in values if lo <= v <= hi)
                in_zone_pct = round((hits / len(values)) * 100.0, 1)
                total_measured_target_sec += len(values)
                total_in_zone_sec += hits

        step_rows.append(
            {
                "index": index + 1,
                "label": label,
                "is_rest": is_rest,
                "start_sec": start_sec,
                "planned_duration_sec": planned_sec,
                "actual_samples": len(window),
                "target_channel": channel,
                "target_min": lo,
                "target_max": hi,
                "target_label": target_label,
                "avg_power_w": avg_power,
                "avg_hr_bpm": avg_hr,
                "avg_pace_sec_km": avg_pace,
                "in_zone_pct": in_zone_pct,
                "status": _status_for_pct(in_zone_pct),
            }
        )

    overall_pct = (
        round((total_in_zone_sec / total_measured_target_sec) * 100.0, 1)
        if total_measured_target_sec > 0
        else None
    )

    return {
        "workout_id": workout_id,
        "workout_name": workout_name,
        "sport": parsed.sport,
        "overall_in_zone_pct": overall_pct,
        "steps": step_rows,
    }


def _find_matched_workout(db: Session, activity: Activity) -> PlannedWorkout | None:
    # 1. Explicit WorkoutMatch linking to this activity
    match = db.scalar(
        select(WorkoutMatch).where(
            WorkoutMatch.owner_id == activity.owner_id,
            WorkoutMatch.activity_id == activity.id,
            WorkoutMatch.mode != "unlinked",
        )
    )
    if match is not None:
        workout = db.get(PlannedWorkout, match.workout_id)
        if workout is not None and workout.workout_dsl:
            return workout

    # 2. Automatic match on activity date (±1 day for timezone safety)
    if activity.start_at is None:
        return None
    day = activity.start_at.date()
    candidates = list(
        db.scalars(
            select(PlannedWorkout).where(
                PlannedWorkout.owner_id == activity.owner_id,
                PlannedWorkout.scheduled_date.between(
                    day - timedelta(days=1), day + timedelta(days=1)
                ),
                PlannedWorkout.status != "skipped",
            )
        )
    )
    if not candidates:
        return None
    choices = workout_matching.load_choices(db, activity.owner_id, candidates)
    overrides = workout_matching.match_overrides(choices)
    matched = workout_matching.match_workouts(
        candidates, [activity], ZoneInfo("UTC"), overrides
    )
    for w in candidates:
        if matched.get(w.id) == activity.id and w.workout_dsl:
            return w
    return None


def activity_interval_breakdown(
    db: Session,
    activity: Activity,
    samples: list[Sample],
    thresholds: workout_dsl.Thresholds,
) -> dict[str, Any] | None:
    """Resolve the matched planned workout for an activity and compute breakdown."""
    if not samples:
        return None
    workout = _find_matched_workout(db, activity)
    if workout is None or not workout.workout_dsl:
        return None
    return compute_interval_breakdown(
        workout_id=str(workout.id),
        workout_name=workout.name,
        workout_dsl_text=workout.workout_dsl,
        sport=workout.sport,
        thresholds=thresholds,
        samples=samples,
    )
