"""Run core metrics on contiguous seconds from one recording of a workout."""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta
from itertools import groupby
from typing import TYPE_CHECKING, Any
from uuid import UUID
from zoneinfo import ZoneInfo

import endurance_core
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity, ActivitySample
from endurance_api.models.planning import ThresholdVersion
from endurance_api.services import ingestion, interval_breakdown, planning, workout_dsl
from endurance_api.services.power_peaks import EXTENDED_WINDOWS_SEC, WINDOWS_SEC, power_peaks

if TYPE_CHECKING:
    from endurance_core import EfPoint, Sport, Streams, Thresholds

SPORTS: dict[str, Sport] = {
    "swim": "swimming",
    "swimming": "swimming",
    "run": "running",
    "running": "running",
    "bike": "cycling",
    "cycling": "cycling",
}
Sample = tuple[int, float | None, float | None, float | None, float | None]


def _samples(db: Session, activity: Activity, members: list[UUID]) -> list[Sample]:
    if activity.start_at is None:
        points = (activity.relative_stream or {}).get("points", [])
        if not isinstance(points, list):
            return []
        return [
            (
                p["timestamp_offset_sec"],
                p.get("power_watts"),
                p.get("heart_rate_bpm"),
                p.get("speed_mps"),
                p.get("altitude_m"),
            )
            for p in points
            if isinstance(p, dict) and isinstance(p.get("timestamp_offset_sec"), int)
        ]
    # Choose one recording, so time in a merged multisource workout counts once.
    best = db.scalar(
        select(ActivitySample.activity_id)
        .where(ActivitySample.activity_id.in_(members))
        .group_by(ActivitySample.activity_id)
        .order_by(func.count().desc(), ActivitySample.activity_id)
        .limit(1)
    )
    if best is None:
        return []
    recorded = db.get(Activity, best)
    if recorded is None or recorded.start_at is None:
        return []
    rows = db.execute(
        select(
            ActivitySample.sampled_at,
            ActivitySample.power_w,
            ActivitySample.heart_rate_bpm,
            ActivitySample.speed_mps,
            ActivitySample.altitude_m,
        )
        .where(ActivitySample.activity_id == best)
        .order_by(ActivitySample.sampled_at)
    )
    return [
        (int((t - recorded.start_at).total_seconds()), p, hr, speed, alt)
        for t, p, hr, speed, alt in rows
    ]


def _effective_threshold_date(activity: Activity) -> date | None:
    if activity.analytics_threshold_date is not None:
        return activity.analytics_threshold_date
    return activity.start_at.date() if activity.start_at else None


def workout_metrics(db: Session, activity: Activity) -> dict[str, Any]:
    sport = SPORTS.get(activity.sport.lower())
    day = _effective_threshold_date(activity)
    dated = planning.thresholds_on(db, activity.owner_id, day) if day else None
    pace = dated.threshold_pace_sec_km if dated else None
    ftp_watts = dated.ftp_watts if dated else None
    threshold_hr_bpm = (
        (dated.threshold_hr_for(sport) if sport else dated.threshold_hr_bpm)
        if dated
        else None
    )
    max_hr_bpm = (
        (dated.max_hr_for(sport) if sport else dated.max_hr_bpm)
        if dated
        else None
    )
    thresholds: Thresholds = {
        "ftp_watts": ftp_watts,
        "css_mps": dated.css_mps if dated else None,
        "threshold_speed_mps": 1000 / pace if pace and pace > 0 else None,
        "threshold_hr_bpm": threshold_hr_bpm,
        "max_hr_bpm": max_hr_bpm,
    }
    members = ingestion.group_members(db, activity)
    rows = _samples(db, activity, members)
    garmin = dict(activity.garmin_metrics or {})
    if len(members) > 1:
        summaries = db.scalars(
            select(Activity.garmin_metrics)
            .where(
                Activity.owner_id == activity.owner_id,
                Activity.id.in_(members),
                Activity.id != activity.id,
                Activity.garmin_metrics.is_not(None),
            )
            .order_by(Activity.created_at, Activity.id)
        )
        for summary in summaries:
            if summary:
                for key, value in summary.items():
                    garmin.setdefault(key, value)
    best_power: list[float | None] = [None] * len(WINDOWS_SEC)
    best_extended_power: list[float | None] = [None] * len(EXTENDED_WINDOWS_SEC)
    best_pace: list[float | None] = [None] * len(WINDOWS_SEC)
    zones = [0] * 5
    power_zones = [0] * 7
    hr_zones = [0] * 5
    has_power_zones = False
    has_hr_zones = False
    measured_power = [r[1] for r in rows if r[1] is not None]
    measured_hr = [r[2] for r in rows if r[2] is not None]
    hr_points = [(r[0], round(float(r[2]), 1)) for r in rows if r[2] is not None]
    if len(hr_points) > 120:
        bucket = (len(hr_points) + 119) // 120
        hr_series = []
        for start in range(0, len(hr_points), bucket):
            chunk = hr_points[start:start + bucket]
            hr_series.append({
                "t": chunk[len(chunk) // 2][0],
                "bpm": round(sum(bpm for _, bpm in chunk) / len(chunk), 1),
            })
    else:
        hr_series = [{"t": sec, "bpm": bpm} for sec, bpm in hr_points]
    average = sum(measured_power) / len(measured_power) if measured_power else None
    average_hr = sum(measured_hr) / len(measured_hr) if measured_hr else None
    normalized = intensity = None
    score = drift = None
    contiguous_runs = 0

    for _, run in groupby(enumerate(rows), key=lambda item: item[1][0] - item[0]):
        contiguous_runs += 1
        span = [row for _, row in run]
        power = [r[1] for r in span]
        hr = [r[2] for r in span]
        speed = [r[3] for r in span]
        grade: list[float | None] = []
        prior = None
        for _, _, _, velocity, altitude in span:
            grade.append(
                (altitude - prior) / velocity
                if altitude is not None and prior is not None and velocity and velocity > 0
                else None
            )
            prior = altitude
            if sport == "running" and velocity and velocity > 0 and pace:
                ratio = 1000 / velocity / pace
                zone = sum(ratio <= bound for bound in (1.29, 1.14, 1, 0.94))
                zones[zone] += 1
        streams: Streams = {
            "power_watts": power,
            "speed_mps": speed,
            "heart_rate_bpm": hr,
            "grade": grade,
        }
        if sport:
            streams["sport"] = sport
        m = endurance_core.compute_activity_metrics(streams, thresholds)
        for i in range(len(WINDOWS_SEC)):
            watts = m["mmp_watts"][i]
            value = m["mmpace_sec_km"][i]
            prior_power, prior_pace = best_power[i], best_pace[i]
            if watts is not None and (prior_power is None or watts > prior_power):
                best_power[i] = watts
            if (
                sport == "running"
                and value is not None
                and (prior_pace is None or value < prior_pace)
            ):
                best_pace[i] = value
        for i in range(len(EXTENDED_WINDOWS_SEC)):
            ext_watts = m["mmp_extended_watts"][i]
            prior_ext = best_extended_power[i]
            if ext_watts is not None and (prior_ext is None or ext_watts > prior_ext):
                best_extended_power[i] = round(float(ext_watts), 1)
        if m["power_zones_sec"] is not None:
            has_power_zones = True
            for i, secs in enumerate(m["power_zones_sec"]):
                power_zones[i] += int(secs)
        if m["hr_zones_sec"] is not None:
            has_hr_zones = True
            for i, secs in enumerate(m["hr_zones_sec"]):
                hr_zones[i] += int(secs)

        full = (
            len(span) == len(rows)
            and span[0][0] == 0
            and activity.duration_sec is not None
            and abs(activity.duration_sec - len(span)) <= 1
        )
        if full:
            if sport == "cycling" and None not in power:
                normalized = m["np_watts"]
                intensity = m["intensity_factor"]
                score = m["tss"]
            elif sport == "swimming" and None not in speed:
                score = m["stss"]
            elif sport == "running" and None not in speed and None not in grade[1:]:
                score = m["rtss"]
            if None not in hr:
                drift = m["decoupling_pct"]

    resolved_np = normalized if normalized is not None else garmin.get("normPower")
    ef = (
        round(float(resolved_np) / float(average_hr), 3)
        if resolved_np is not None and average_hr is not None and average_hr > 0
        else None
    )
    hr_zone_basis = (
        "lthr"
        if threshold_hr_bpm and threshold_hr_bpm > 0
        else ("max_hr" if max_hr_bpm and max_hr_bpm > 0 else None)
    )

    warnings: list[str] = []
    if activity.exclude_from_analytics:
        warnings.append("excluded_from_analytics")
    if len(rows) == 0:
        warnings.append("no_samples")
    else:
        if contiguous_runs > 1 or (
            activity.duration_sec is not None and activity.duration_sec - len(rows) > 5
        ):
            warnings.append("gaps_in_stream")
        if sport == "cycling" and not measured_power:
            warnings.append("missing_power")
        if not measured_hr:
            warnings.append("missing_hr")
        if measured_power and not (ftp_watts and ftp_watts > 0):
            warnings.append("missing_ftp")
        if measured_hr and hr_zone_basis is None:
            warnings.append("missing_hr_threshold")

    dsl_thresholds = workout_dsl.Thresholds(
        ftp_watts=ftp_watts,
        threshold_hr_bpm=dated.threshold_hr_bpm if dated else None,
        max_hr_bpm=dated.max_hr_bpm if dated else None,
        running_threshold_hr_bpm=dated.running_threshold_hr_bpm if dated else None,
        running_max_hr_bpm=dated.running_max_hr_bpm if dated else None,
        cycling_threshold_hr_bpm=dated.cycling_threshold_hr_bpm if dated else None,
        cycling_max_hr_bpm=dated.cycling_max_hr_bpm if dated else None,
        swimming_threshold_hr_bpm=dated.swimming_threshold_hr_bpm if dated else None,
        swimming_max_hr_bpm=dated.swimming_max_hr_bpm if dated else None,
        css_mps=dated.css_mps if dated else None,
        threshold_pace_sec_km=pace,
    )
    breakdown = interval_breakdown.activity_interval_breakdown(
        db, activity, rows, dsl_thresholds
    )

    return {
        "threshold_date": day,
        "analytics_threshold_date": activity.analytics_threshold_date,
        "exclude_from_analytics": activity.exclude_from_analytics,
        "windows_sec": WINDOWS_SEC,
        "power_watts": best_power,
        "extended_windows_sec": list(EXTENDED_WINDOWS_SEC),
        "extended_power_watts": best_extended_power,
        "average_power_watts": average if average is not None else garmin.get("avgPower"),
        "average_hr_bpm": (
            round(average_hr, 1) if average_hr is not None else garmin.get("averageHR")
        ),
        "heart_rate_series": hr_series or None,
        "max_hr_bpm": (
            round(max(measured_hr), 1) if measured_hr else garmin.get("maxHR")
        ),
        "np_watts": resolved_np,
        "intensity_factor": intensity if intensity is not None else garmin.get("intensityFactor"),
        "ef": ef,
        "pace_sec_km": best_pace,
        "zones_seconds": zones if sum(zones) else None,
        "power_zones_sec": power_zones if has_power_zones else None,
        "hr_zones_sec": hr_zones if has_hr_zones else None,
        "hr_zone_basis": hr_zone_basis if has_hr_zones else None,
        "score": score if score is not None else garmin.get("trainingStressScore"),
        "training_load": garmin.get("activityTrainingLoad"),
        "elevation_gain_m": garmin.get("elevationGain"),
        "calories": garmin.get("calories"),
        "aerobic_training_effect": garmin.get("aerobicTrainingEffect"),
        "anaerobic_training_effect": garmin.get("anaerobicTrainingEffect"),
        "vo2max": garmin.get("vO2MaxValue"),
        "drift_pct": drift,
        "samples": len(rows),
        "warnings": warnings,
        "interval_breakdown": breakdown,
    }


def recorded_volume(db: Session, actor: UUID, end: date, zone: ZoneInfo, days: int):
    start = end - timedelta(days=days - 1)
    stop = end + timedelta(days=1)
    local_day = func.date(func.timezone(zone.key, Activity.start_at))
    rows = db.execute(
        select(
            local_day,
            func.sum(Activity.duration_sec),
            func.count(),
            func.count(Activity.duration_sec),
        )
        .where(
            Activity.owner_id == actor,
            Activity.merged_into_id.is_(None),
            Activity.exclude_from_analytics.is_(False),
            Activity.start_at >= datetime.combine(start, time.min, zone),
            Activity.start_at < datetime.combine(stop, time.min, zone),
        )
        .group_by(local_day)
        .order_by(local_day)
    ).all()
    if not rows:
        return []
    by_day = {
        day: seconds / 60 if known == total and seconds is not None else None
        for day, seconds, total, known in rows
    }
    first = rows[0][0]
    dates = [first + timedelta(days=n) for n in range((end - first).days + 1)]
    loads = [by_day.get(day, 0.0) for day in dates]
    return [
        {"date": day, "minutes": load, **values}
        for day, load, values in zip(
            dates, loads, endurance_core.compute_pmc_series(loads), strict=True
        )
    ]


def weekly_zones(
    db: Session, actor: UUID, end: date, zone: ZoneInfo, days: int = 84
) -> dict[str, Any]:
    """Weekly aggregation of 7 cycling power zones and 5 HR zones over included activities."""
    start = end - timedelta(days=days - 1)
    stop = end + timedelta(days=1)
    activities = db.scalars(
        select(Activity)
        .where(
            Activity.owner_id == actor,
            Activity.merged_into_id.is_(None),
            Activity.exclude_from_analytics.is_(False),
            Activity.start_at >= datetime.combine(start, time.min, zone),
            Activity.start_at < datetime.combine(stop, time.min, zone),
        )
        .order_by(Activity.start_at)
    ).all()

    weeks_map: dict[date, dict[str, Any]] = {}
    total_power = [0] * 7
    total_hr = [0] * 5
    has_total_power = False
    has_total_hr = False
    included_activities = 0

    for activity in activities:
        if activity.start_at is None:
            continue
        metrics = workout_metrics(db, activity)
        p_zones: list[int] | None = metrics["power_zones_sec"]
        h_zones: list[int] | None = metrics["hr_zones_sec"]
        if p_zones is None and h_zones is None:
            continue
        included_activities += 1
        local_date = activity.start_at.astimezone(zone).date()
        week_start = local_date - timedelta(days=local_date.weekday())
        bucket = weeks_map.setdefault(
            week_start,
            {
                "week_start": week_start,
                "power_zones_sec": None,
                "hr_zones_sec": None,
                "activities": 0,
            },
        )
        bucket["activities"] += 1
        if p_zones is not None:
            has_total_power = True
            if bucket["power_zones_sec"] is None:
                bucket["power_zones_sec"] = [0] * 7
            for i, secs in enumerate(p_zones):
                bucket["power_zones_sec"][i] += secs
                total_power[i] += secs
        if h_zones is not None:
            has_total_hr = True
            if bucket["hr_zones_sec"] is None:
                bucket["hr_zones_sec"] = [0] * 5
            for i, secs in enumerate(h_zones):
                bucket["hr_zones_sec"][i] += secs
                total_hr[i] += secs

    ordered_weeks = [weeks_map[wk] for wk in sorted(weeks_map)]
    return {
        "days": days,
        "end": end,
        "activities": included_activities,
        "power_zones_sec": total_power if has_total_power else None,
        "hr_zones_sec": total_hr if has_total_hr else None,
        "weeks": ordered_weeks,
    }


def ef_trend(db: Session, actor: UUID, end: date, days: int = 84) -> dict[str, Any]:
    """4-week vs 12-week Efficiency Factor (NP/HR) trend over aerobic power+HR rides."""
    start = end - timedelta(days=days - 1)
    stop = end + timedelta(days=1)
    activities = db.scalars(
        select(Activity)
        .where(
            Activity.owner_id == actor,
            Activity.merged_into_id.is_(None),
            Activity.exclude_from_analytics.is_(False),
            Activity.start_at >= datetime.combine(start, time.min, tzinfo=UTC),
            Activity.start_at < datetime.combine(stop, time.min, tzinfo=UTC),
        )
        .order_by(Activity.start_at)
    ).all()

    points_out: list[dict[str, Any]] = []
    core_points: list[EfPoint] = []
    for activity in activities:
        if activity.start_at is None:
            continue
        metrics = workout_metrics(db, activity)
        np_watts = metrics["np_watts"]
        avg_hr = metrics["average_hr_bpm"]
        samples = int(metrics["samples"] or 0)
        # Require at least 5 minutes of measured 1 Hz samples with both power and HR.
        if (
            np_watts is None
            or avg_hr is None
            or avg_hr <= 0
            or np_watts <= 0
            or samples < 300
        ):
            continue
        ef_value = round(float(np_watts) / float(avg_hr), 3)
        act_date = activity.start_at.date()
        day_offset = (act_date - end).days
        core_points.append({"day_offset": day_offset, "ef": ef_value})
        points_out.append(
            {
                "activity_id": str(activity.id),
                "date": act_date.isoformat(),
                "name": activity.name,
                "ef": ef_value,
                "np_watts": round(float(np_watts), 1),
                "average_hr_bpm": round(float(avg_hr), 1),
                "duration_sec": activity.duration_sec,
            }
        )

    trend = endurance_core.compute_ef_trend(core_points)
    return {
        "days": days,
        "end": end.isoformat(),
        "is_estimate": True,
        "assumptions": [
            "ef_np_over_avg_hr",
            "min_duration_300s",
            "windows_4w_vs_12w_iqr_band",
            "verdict_threshold_2pct",
        ],
        "points": points_out,
        "window_4w_median": (
            round(float(trend["window_4w_median"]), 3)
            if trend["window_4w_median"] is not None
            else None
        ),
        "window_12w_median": (
            round(float(trend["window_12w_median"]), 3)
            if trend["window_12w_median"] is not None
            else None
        ),
        "band_low": (
            round(float(trend["band_low"]), 3) if trend["band_low"] is not None else None
        ),
        "band_high": (
            round(float(trend["band_high"]), 3) if trend["band_high"] is not None else None
        ),
        "delta_pct": (
            round(float(trend["delta_pct"]), 1) if trend["delta_pct"] is not None else None
        ),
        "sample_count_4w": int(trend["sample_count_4w"]),
        "sample_count_12w": int(trend["sample_count_12w"]),
        "verdict": trend["verdict"],
    }


def ftp_tte_summary(db: Session, actor: UUID, end: date, days: int = 84) -> dict[str, Any]:
    """Current confirmed FTP/TTE, 12-week history, and deterministic peak-based estimate."""
    peaks = power_peaks(db, actor, days=days, anchor_date=end)
    ext_windows = list(EXTENDED_WINDOWS_SEC)
    ext_power = list(peaks["extended_power_watts"])  # type: ignore[arg-type]
    peak_act_ids: list[str | None] = list(peaks["peak_activity_ids"])  # type: ignore[arg-type]

    dated = planning.thresholds_on(db, actor, end)
    estimate = endurance_core.estimate_ftp_tte(ext_windows, ext_power, dated.ftp_watts)

    basis_activity_id: str | None = None
    basis_activity_name: str | None = None
    basis_activity_date: str | None = None
    basis_window = estimate["basis_window_sec"]
    if basis_window is not None and basis_window in ext_windows:
        idx = ext_windows.index(basis_window)
        basis_activity_id = peak_act_ids[idx]
        if basis_activity_id is not None:
            act = db.get(Activity, UUID(basis_activity_id))
            if act is not None:
                basis_activity_name = act.name
                basis_activity_date = act.start_at.date().isoformat() if act.start_at else None

    window_start = end - timedelta(days=days)
    all_thresholds = db.scalars(
        select(ThresholdVersion)
        .where(
            ThresholdVersion.owner_id == actor,
            ThresholdVersion.metric.in_(("ftp_watts", "tte_sec")),
            ThresholdVersion.effective_from <= end,
        )
        .order_by(ThresholdVersion.effective_from, ThresholdVersion.created_at)
    ).all()

    def _history(metric: str) -> list[dict[str, object]]:
        rows = [row for row in all_thresholds if row.metric == metric]
        before = [row for row in rows if row.effective_from < window_start]
        within = [row for row in rows if row.effective_from >= window_start]
        selected = ([before[-1]] if before else []) + within
        return [planning.threshold_dict(row) for row in selected]

    ftp_history = _history("ftp_watts")
    tte_history = _history("tte_sec")
    current_ftp_row = ftp_history[-1] if ftp_history else None
    current_tte_row = tte_history[-1] if tte_history else None

    return {
        "days": days,
        "end": end.isoformat(),
        "is_estimate": True,
        "assumptions": [
            "ftp_95pct_20m_or_60m_or_cp",
            "tte_log_time_mmp_interpolation",
            "manual_confirmation_required",
        ],
        "confirmed_ftp_watts": dated.ftp_watts,
        "confirmed_ftp_effective_from": (
            current_ftp_row["effective_from"] if current_ftp_row else None
        ),
        "confirmed_ftp_source": current_ftp_row["source"] if current_ftp_row else None,
        "confirmed_ftp_basis": current_ftp_row["basis"] if current_ftp_row else None,
        "confirmed_tte_sec": dated.tte_sec,
        "confirmed_tte_effective_from": (
            current_tte_row["effective_from"] if current_tte_row else None
        ),
        "estimated_ftp_watts": (
            round(float(estimate["estimated_ftp_watts"]), 1)
            if estimate["estimated_ftp_watts"] is not None
            else None
        ),
        "estimated_tte_sec": estimate["estimated_tte_sec"],
        "basis": estimate["basis"],
        "basis_window_sec": basis_window,
        "basis_peak_watts": (
            round(float(estimate["basis_peak_watts"]), 1)
            if estimate["basis_peak_watts"] is not None
            else None
        ),
        "basis_activity_id": basis_activity_id,
        "basis_activity_name": basis_activity_name,
        "basis_activity_date": basis_activity_date,
        "weight_kg": dated.weight_kg,
        "ftp_history": ftp_history,
        "tte_history": tte_history,
    }
