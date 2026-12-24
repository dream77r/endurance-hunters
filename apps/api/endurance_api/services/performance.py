"""Run core metrics on contiguous seconds from one recording of a workout."""

from datetime import date, datetime, time, timedelta
from itertools import groupby
from typing import TYPE_CHECKING, Any
from uuid import UUID
from zoneinfo import ZoneInfo

import endurance_core
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity, ActivitySample
from endurance_api.services import ingestion, planning
from endurance_api.services.power_peaks import WINDOWS_SEC

if TYPE_CHECKING:
    from endurance_core import Sport, Streams, Thresholds

SPORTS: dict[str, "Sport"] = {"swim": "swimming", "run": "running", "bike": "cycling"}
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


def workout_metrics(db: Session, activity: Activity) -> dict[str, Any]:
    sport = SPORTS.get(activity.sport)
    day = activity.start_at.date() if activity.start_at else None
    dated = planning.thresholds_on(db, activity.owner_id, day) if day else None
    pace = dated.threshold_pace_sec_km if dated else None
    thresholds: Thresholds = {
        "ftp_watts": dated.ftp_watts if dated else None,
        "css_mps": dated.css_mps if dated else None,
        "threshold_speed_mps": 1000 / pace if pace and pace > 0 else None,
    }
    members = ingestion.group_members(db, activity)
    rows = _samples(db, activity, members) if sport else []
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
    best_pace: list[float | None] = [None] * len(WINDOWS_SEC)
    zones = [0] * 5
    measured = [r[1] for r in rows if r[1] is not None]
    average = sum(measured) / len(measured) if measured else None
    normalized = intensity = None
    score = drift = None
    for _, run in groupby(enumerate(rows), key=lambda item: item[1][0] - item[0]):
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
    return {
        "threshold_date": day,
        "windows_sec": WINDOWS_SEC,
        "power_watts": best_power,
        "average_power_watts": average if average is not None else garmin.get("avgPower"),
        "np_watts": normalized if normalized is not None else garmin.get("normPower"),
        "intensity_factor": intensity if intensity is not None else garmin.get("intensityFactor"),
        "pace_sec_km": best_pace,
        "zones_seconds": zones if sum(zones) else None,
        "score": score if score is not None else garmin.get("trainingStressScore"),
        "training_load": garmin.get("activityTrainingLoad"),
        "drift_pct": drift,
        "samples": len(rows),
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
