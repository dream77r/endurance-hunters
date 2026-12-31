"""Aggregated training, recovery, weight, and Garmin analytics for the AI coach."""

from __future__ import annotations

from dataclasses import asdict
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from uuid import UUID

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity, ActivitySample, ActivitySegmentLap
from endurance_api.models.planning import ThresholdVersion
from endurance_api.models.wellness import DailyWellnessLog
from endurance_api.services import performance, planning, state_window


def _round(value: object, digits: int = 1) -> float | None:
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return round(float(value), digits)


def activity_sample_aggregates(
    db: Session, activity_ids: list[UUID]
) -> dict[UUID, dict[str, Any]]:
    """Batch-aggregate 1 Hz sample stats for a page of activities without N+1 queries."""
    if not activity_ids:
        return {}
    rows = db.execute(
        select(
            ActivitySample.activity_id,
            func.count(),
            func.avg(ActivitySample.heart_rate_bpm),
            func.max(ActivitySample.heart_rate_bpm),
            func.avg(ActivitySample.power_w),
        )
        .where(ActivitySample.activity_id.in_(activity_ids))
        .group_by(ActivitySample.activity_id)
    ).all()
    result: dict[UUID, dict[str, Any]] = {}
    for activity_id, sample_count, avg_hr, max_hr, avg_power in rows:
        result[activity_id] = {
            "samples": int(sample_count),
            "avg_hr_bpm": _round(avg_hr, 1),
            "max_hr_bpm": _round(max_hr, 1),
            "avg_power_w": _round(avg_power, 1),
        }
    return result


def enrich_activity_summary(
    row: Activity, sample_agg: dict[str, Any] | None
) -> dict[str, Any]:
    """Build non-null physiological summary fields for one activity row."""
    garmin = row.garmin_metrics if isinstance(row.garmin_metrics, dict) else {}
    agg = sample_agg or {}
    avg_hr = agg.get("avg_hr_bpm") if agg.get("avg_hr_bpm") is not None else _round(
        garmin.get("averageHR"), 1
    )
    max_hr = agg.get("max_hr_bpm") if agg.get("max_hr_bpm") is not None else _round(
        garmin.get("maxHR"), 1
    )
    avg_power = agg.get("avg_power_w") if agg.get("avg_power_w") is not None else _round(
        garmin.get("avgPower"), 1
    )
    extra: dict[str, Any] = {}
    for key, value in (
        ("avg_hr_bpm", avg_hr),
        ("max_hr_bpm", max_hr),
        ("avg_power_w", avg_power),
        ("np_watts", _round(garmin.get("normPower"), 1)),
        ("tss", _round(garmin.get("trainingStressScore"), 1)),
        ("intensity_factor", _round(garmin.get("intensityFactor"), 2)),
        ("training_load", _round(garmin.get("activityTrainingLoad"), 1)),
        ("elevation_gain_m", _round(garmin.get("elevationGain"), 1)),
        ("aerobic_te", _round(garmin.get("aerobicTrainingEffect"), 1)),
        ("anaerobic_te", _round(garmin.get("anaerobicTrainingEffect"), 1)),
        ("calories", _round(garmin.get("calories"), 0)),
    ):
        if value is not None:
            extra[key] = value
    if agg.get("samples"):
        extra["has_samples"] = True
    return extra


def activity_details(
    db: Session,
    owner: UUID,
    activity_id: UUID,
    *,
    allow_private: bool = True,
) -> dict[str, Any]:
    """Return full physiological analytics for one workout (FIT samples + Garmin summary)."""
    activity = db.get(Activity, activity_id)
    if (
        activity is None
        or activity.owner_id != owner
        or activity.merged_into_id is not None
        or (not allow_private and activity.auto_share_blocked)
    ):
        raise LookupError("Activity not found")
    laps = list(
        db.scalars(
            select(ActivitySegmentLap)
            .where(
                ActivitySegmentLap.owner_id == owner,
                ActivitySegmentLap.activity_id == activity.id,
            )
            .order_by(ActivitySegmentLap.position)
        ).all()
    )
    metrics = performance.workout_metrics(db, activity)
    windows = metrics.get("windows_sec") or []
    power_peaks = {
        f"{sec}s": _round(val, 1)
        for sec, val in zip(windows, metrics.get("power_watts") or [], strict=False)
        if val is not None
    }
    pace_peaks = {
        f"{sec}s": _round(val, 1)
        for sec, val in zip(windows, metrics.get("pace_sec_km") or [], strict=False)
        if val is not None
    }
    return {
        "id": str(activity.id),
        "name": activity.name,
        "sport": activity.sport,
        "start_at": activity.start_at.isoformat() if activity.start_at else None,
        "duration_sec": activity.duration_sec,
        "moving_time_sec": activity.moving_time_sec,
        "distance_m": activity.distance_m,
        "tags": list(activity.tags or []),
        "rpe": activity.rpe,
        "interval_rpe": activity.interval_rpe,
        "stages": [
            {
                "sport": lap.sport,
                "position": lap.position,
                "duration_sec": lap.duration_sec,
                "distance_m": lap.distance_m,
            }
            for lap in laps
        ],
        "metrics": {
            "average_hr_bpm": metrics.get("average_hr_bpm"),
            "max_hr_bpm": metrics.get("max_hr_bpm"),
            "hr_zones_sec": metrics.get("hr_zones_sec"),
            "hr_zone_basis": metrics.get("hr_zone_basis"),
            "average_power_watts": _round(metrics.get("average_power_watts"), 1),
            "np_watts": _round(metrics.get("np_watts"), 1),
            "intensity_factor": _round(metrics.get("intensity_factor"), 2),
            "power_zones_sec": metrics.get("power_zones_sec"),
            "power_peaks_watts": power_peaks or None,
            "run_pace_zones_sec": metrics.get("zones_seconds"),
            "run_pace_peaks_sec_km": pace_peaks or None,
            "score": _round(metrics.get("score"), 1),
            "training_load": _round(metrics.get("training_load"), 1),
            "ef": metrics.get("ef"),
            "drift_pct": _round(metrics.get("drift_pct"), 1),
            "elevation_gain_m": _round(metrics.get("elevation_gain_m"), 1),
            "calories": _round(metrics.get("calories"), 0),
            "aerobic_training_effect": _round(metrics.get("aerobic_training_effect"), 1),
            "anaerobic_training_effect": _round(metrics.get("anaerobic_training_effect"), 1),
            "vo2max": _round(metrics.get("vo2max"), 1),
            "samples": metrics.get("samples", 0),
            "warnings": metrics.get("warnings", []),
        },
        "garmin_metrics": activity.garmin_metrics,
    }


def weight_summary(
    db: Session,
    owner: UUID,
    end_day: date,
    *,
    include_history: bool = False,
) -> dict[str, Any] | None:
    """Summarize dated weight history over 7, 30, and 90 days plus W/kg when FTP exists."""
    start_90 = end_day - timedelta(days=89)
    rows = list(
        db.scalars(
            select(ThresholdVersion)
            .where(
                ThresholdVersion.owner_id == owner,
                ThresholdVersion.metric == "weight_kg",
                ThresholdVersion.effective_from <= end_day,
            )
            .order_by(ThresholdVersion.effective_from.asc(), ThresholdVersion.created_at.asc())
        ).all()
    )
    if not rows:
        return None
    latest = rows[-1]

    def _window(days: int) -> list[ThresholdVersion]:
        cutoff = end_day - timedelta(days=days - 1)
        return [r for r in rows if r.effective_from >= cutoff]

    w7 = _window(7)
    w30 = _window(30)
    w90 = [r for r in rows if r.effective_from >= start_90]

    def _avg(items: list[ThresholdVersion]) -> float | None:
        return round(sum(r.value for r in items) / len(items), 2) if items else None

    def _delta(items: list[ThresholdVersion]) -> float | None:
        return round(items[-1].value - items[0].value, 2) if len(items) > 1 else None

    dated = planning.thresholds_on(db, owner, end_day)
    ftp_wkg = (
        round(dated.ftp_watts / latest.value, 2)
        if dated.ftp_watts is not None and latest.value > 0
        else None
    )
    result: dict[str, Any] = {
        "latest_kg": round(latest.value, 2),
        "latest_date": latest.effective_from.isoformat(),
        "source": latest.source,
        "avg_7d_kg": _avg(w7),
        "avg_30d_kg": _avg(w30),
        "avg_90d_kg": _avg(w90),
        "delta_30d_kg": _delta(w30),
        "delta_90d_kg": _delta(w90),
        "min_90d_kg": round(min(r.value for r in w90), 2) if w90 else None,
        "max_90d_kg": round(max(r.value for r in w90), 2) if w90 else None,
        "readings_90d": len(w90),
        "ftp_w_per_kg": ftp_wkg,
    }
    if include_history:
        result["recent_readings"] = [
            {"date": r.effective_from.isoformat(), "kg": round(r.value, 2), "source": r.source}
            for r in w90[-15:]
        ]
    return result


def _extract_vo2max(payload: object) -> float | None:
    items = payload if isinstance(payload, list) else [payload]
    for item in items:
        if not isinstance(item, dict):
            continue
        for section_key in ("generic", "cycling", "running"):
            section = item.get(section_key)
            if isinstance(section, dict):
                for key in ("vo2MaxPreciseValue", "vo2MaxValue"):
                    val = _round(section.get(key), 1)
                    if val is not None and val > 0:
                        return val
        for key in ("vo2MaxPreciseValue", "vo2MaxValue"):
            val = _round(item.get(key), 1)
            if val is not None and val > 0:
                return val
    return None


def _extract_fitness_age(payload: object) -> float | None:
    items = payload if isinstance(payload, list) else [payload]
    for item in items:
        if not isinstance(item, dict):
            continue
        for key in ("fitnessAge", "achievableFitnessAge"):
            val = _round(item.get(key), 1)
            if val is not None and val > 0:
                return val
    return None


def _extract_weight_goal_kg(payload: object) -> float | None:
    items = payload if isinstance(payload, list) else [payload]
    for item in items:
        if not isinstance(item, dict):
            continue
        raw = item.get("goalValue")
        if raw is None:
            raw = item.get("targetWeight")
        if isinstance(raw, bool) or not isinstance(raw, int | float):
            continue
        kg = raw / 1000.0 if 1000 <= raw <= 700000 else float(raw)
        if 1 <= kg <= 700:
            return round(kg, 2)
    return None


def garmin_profile_summary(
    db: Session, owner: UUID, end_day: date, days: int = 30
) -> dict[str, Any] | None:
    """Extract compact scalar health indicators from stored garmin_health_reports."""
    start_day = end_day - timedelta(days=max(days - 1, 0))
    rows = db.execute(
        text("""
            SELECT day, kind, payload
            FROM garmin_health_reports
            WHERE owner_id = :owner
              AND day BETWEEN :start AND :end
              AND kind IN ('vo2max', 'fitness_age', 'weight_goal', 'hydration')
            ORDER BY day DESC
        """),
        {"owner": owner, "start": start_day, "end": end_day},
    ).all()
    if not rows:
        return None
    summary: dict[str, Any] = {}
    hydration_ml: list[float] = []
    for day_val, kind, payload in rows:
        if kind == "vo2max" and "vo2max" not in summary:
            val = _extract_vo2max(payload)
            if val is not None:
                summary["vo2max"] = val
                summary["vo2max_date"] = day_val.isoformat()
        elif kind == "fitness_age" and "fitness_age" not in summary:
            val = _extract_fitness_age(payload)
            if val is not None:
                summary["fitness_age"] = val
        elif kind == "weight_goal" and "weight_goal_kg" not in summary:
            val = _extract_weight_goal_kg(payload)
            if val is not None:
                summary["weight_goal_kg"] = val
        elif kind == "hydration" and isinstance(payload, list):
            for entry in payload:
                if isinstance(entry, dict):
                    ml = _round(entry.get("valueInML"), 0)
                    if ml is not None and ml > 0:
                        hydration_ml.append(ml)
    if hydration_ml:
        summary["hydration_ml_avg"] = round(sum(hydration_ml) / len(hydration_ml))
    return summary or None


def daily_wellness_series(
    db: Session, owner: UUID, start_day: date, end_day: date
) -> list[dict[str, Any]]:
    """Return compact per-day wellness rows resolved by source priority."""
    order = state_window.ordered_providers(db, owner)
    rank = {provider: idx for idx, provider in enumerate(order)}
    rows = db.scalars(
        select(DailyWellnessLog)
        .where(
            DailyWellnessLog.owner_id == owner,
            DailyWellnessLog.local_date >= start_day,
            DailyWellnessLog.local_date <= end_day,
        )
        .order_by(DailyWellnessLog.local_date.asc())
    ).all()
    chosen: dict[tuple[date, str], tuple[int, str, float]] = {}
    for row in rows:
        key = (row.local_date, row.metric)
        r = rank.get(row.provider, len(rank))
        prev = chosen.get(key)
        if prev is None or (r, row.provider) < (prev[0], prev[1]):
            chosen[key] = (r, row.provider, row.value)
    by_day: dict[date, dict[str, Any]] = {}
    for (day_val, metric), (_, _, val) in chosen.items():
        by_day.setdefault(day_val, {"date": day_val.isoformat()})[metric] = round(val, 2)
    return [by_day[d] for d in sorted(by_day)]


def _compact_recovery(summary: state_window.PeriodRecoverySummary) -> dict[str, Any] | None:
    raw = asdict(summary)
    compact = {
        k: v
        for k, v in raw.items()
        if v is not None and k not in ("start", "end", "days_total")
        and not (isinstance(v, int) and v == 0 and k.endswith(("_days", "_sessions")))
    }
    if not compact:
        return None
    compact["start"] = summary.start.isoformat()
    compact["end"] = summary.end.isoformat()
    return compact


def athlete_analytics(
    db: Session,
    owner: UUID,
    *,
    days: int = 90,
    end_date: date | None = None,
    zone_offset: str = "+00:00",
) -> dict[str, Any]:
    """Comprehensive period analytics for AI coach recommendations."""
    end_day = end_date or datetime.now(UTC).date()
    start_day = end_day - timedelta(days=days - 1)
    zone, _ = state_window.parse_zone_offset(zone_offset)
    recovery = state_window.period_recovery_summary(db, owner, start_day, end_day)

    # Volume by sport across the period
    start_dt = datetime.combine(start_day, time.min, tzinfo=zone).astimezone(UTC)
    end_dt = datetime.combine(end_day + timedelta(days=1), time.min, tzinfo=zone).astimezone(UTC)
    activities = list(
        db.scalars(
            select(Activity)
            .where(
                Activity.owner_id == owner,
                Activity.merged_into_id.is_(None),
                Activity.exclude_from_analytics.is_(False),
                Activity.start_at.is_not(None),
                Activity.start_at >= start_dt,
                Activity.start_at < end_dt,
            )
            .order_by(Activity.start_at.asc())
        ).all()
    )
    volume_by_sport: dict[str, dict[str, Any]] = {}
    for act in activities:
        bucket = volume_by_sport.setdefault(
            act.sport, {"count": 0, "duration_min": 0.0, "distance_km": 0.0}
        )
        bucket["count"] += 1
        if act.duration_sec is not None:
            bucket["duration_min"] = round(bucket["duration_min"] + act.duration_sec / 60.0, 1)
        if act.distance_m is not None:
            bucket["distance_km"] = round(bucket["distance_km"] + act.distance_m / 1000.0, 2)

    from zoneinfo import ZoneInfo

    pmc_series = performance.recorded_volume(
        db, owner, end_day, ZoneInfo("UTC"), max(days, 42)
    )
    pmc = None
    if pmc_series:
        last = pmc_series[-1]
        pmc = {
            "date": last["date"].isoformat(),
            "ctl": _round(last.get("ctl"), 1),
            "atl": _round(last.get("atl"), 1),
            "tsb": _round(last.get("tsb"), 1),
        }

    zone_days = min(days, 90)
    zones_raw = performance.weekly_zones(db, owner, end_day, ZoneInfo("UTC"), days=zone_days)
    zones = (
        {
            "days": zone_days,
            "activities": zones_raw["activities"],
            "hr_zones_sec": zones_raw["hr_zones_sec"],
            "power_zones_sec": zones_raw["power_zones_sec"],
        }
        if zones_raw["activities"] > 0
        else None
    )

    ef_raw = performance.ef_trend(db, owner, end_day, days=min(days, 90))
    ef = (
        {
            "verdict": ef_raw["verdict"],
            "window_4w_median": ef_raw["window_4w_median"],
            "window_12w_median": ef_raw["window_12w_median"],
            "delta_pct": ef_raw["delta_pct"],
            "samples_12w": ef_raw["sample_count_12w"],
        }
        if ef_raw["sample_count_12w"] > 0
        else None
    )

    ftp_raw = performance.ftp_tte_summary(db, owner, end_day, days=min(days, 90))
    ftp_estimate = {
        "confirmed_ftp_watts": ftp_raw["confirmed_ftp_watts"],
        "estimated_ftp_watts": ftp_raw["estimated_ftp_watts"],
        "estimated_tte_sec": ftp_raw["estimated_tte_sec"],
        "basis": ftp_raw["basis"],
    }

    wellness_start = end_day - timedelta(days=min(days, 90) - 1)
    return {
        "start": start_day.isoformat(),
        "end": end_day.isoformat(),
        "days": days,
        "recovery": asdict(recovery),
        "daily_wellness": daily_wellness_series(db, owner, wellness_start, end_day),
        "weight": weight_summary(db, owner, end_day, include_history=True),
        "volume_by_sport": volume_by_sport,
        "pmc": pmc,
        "zones": zones,
        "ef_trend": ef,
        "ftp_estimate": ftp_estimate,
        "garmin_reports": garmin_profile_summary(db, owner, end_day, days=max(days, 30)),
    }


def compact_coach_snapshot(
    db: Session, owner: UUID, ref_day: date
) -> dict[str, Any]:
    """Compact recovery, weight, Garmin profile, and PMC snapshot for the system prompt."""
    from zoneinfo import ZoneInfo

    snapshot: dict[str, Any] = {}
    rec_7 = _compact_recovery(
        state_window.period_recovery_summary(db, owner, ref_day - timedelta(days=6), ref_day)
    )
    if rec_7:
        snapshot["recovery_7d"] = rec_7
    rec_30 = _compact_recovery(
        state_window.period_recovery_summary(db, owner, ref_day - timedelta(days=29), ref_day)
    )
    if rec_30:
        snapshot["recovery_30d"] = rec_30
    weight = weight_summary(db, owner, ref_day, include_history=False)
    if weight:
        snapshot["weight"] = weight
    garmin_profile = garmin_profile_summary(db, owner, ref_day, days=30)
    if garmin_profile:
        snapshot["garmin_profile"] = garmin_profile
    pmc_series = performance.recorded_volume(db, owner, ref_day, ZoneInfo("UTC"), 42)
    if pmc_series:
        last = pmc_series[-1]
        snapshot["pmc"] = {
            "ctl": _round(last.get("ctl"), 1),
            "atl": _round(last.get("atl"), 1),
            "tsb": _round(last.get("tsb"), 1),
        }
    return snapshot
