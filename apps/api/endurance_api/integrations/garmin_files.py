"""Garmin daily summary and sleep JSON. Preserve the calendar date supplied by Garmin."""

import math
from datetime import date

from endurance_api.integrations.open_wearables_adapter import GarminSummaryPayload


def number(row: dict, key: str) -> int | None:
    value = row.get(key)
    return value if type(value) is int and value >= 0 else None


def wellness_payload(data: object, *, allow_empty: bool = False) -> GarminSummaryPayload:
    rows = data if isinstance(data, list) else [data]
    if len(rows) > 10000:
        raise ValueError("Too many days")
    source = {"provider": "garmin", "source": "Garmin Connect"}
    sleep, recovery, steps, stress = [], [], [], []
    details: dict[str, dict[str, float]] = {}
    weight_times: dict[str, int] = {}
    for row in rows:
        if not isinstance(row, dict) or not isinstance(row.get("calendarDate"), str):
            raise ValueError("Missing Garmin calendar date")
        day = date.fromisoformat(row["calendarDate"]).isoformat()
        raw_weight = row.get("weight")
        timestamp = number(row, "timestampGMT") or 0
        if (isinstance(raw_weight, int | float) and not isinstance(raw_weight, bool)
                and timestamp >= weight_times.get(day, 0)):
            # Personal API uses kg, Connect exports also use grams.
            kg = raw_weight / 1000 if 1000 <= raw_weight <= 700000 else raw_weight
            if 1 <= kg <= 700:
                details.setdefault(day, {})["weight_kg"] = round(kg, 3)
                weight_times[day] = timestamp
        sleep_scores = row.get("sleepScores")
        overall = sleep_scores.get("overall") if isinstance(sleep_scores, dict) else None
        readings = [
            ("min_heart_rate_bpm", row.get("minHeartRate"), None),
            ("max_heart_rate_bpm", row.get("maxHeartRate"), None),
            ("body_battery_at_wake", row.get("bodyBatteryAtWakeTime"), 100),
            ("avg_spo2_pct", row.get("averageSpo2"), 100),
            ("awake_respiration_rate", row.get("avgWakingRespirationValue"), None),
            ("sleep_score", overall.get("value") if isinstance(overall, dict) else None, 100),
        ]
        for metric, value, maximum in readings:
            if (
                type(value) in (int, float)
                and math.isfinite(value)
                and value > 0
                and (maximum is None or value <= maximum)
            ):
                details.setdefault(day, {})[metric] = value
        nightly = number(row, "lastNightAvg")
        if nightly:
            sleep.append(dict(date=day, source=source, avg_hrv_rmssd_ms=nightly))
        day_start = day + "T00:00:00Z"
        bpm = number(row, "restingHeartRate")
        if bpm:
            recovery.append(
                dict(
                    date=day,
                    source=source,
                    resting_heart_rate_bpm=bpm,
                    metric_sources={"resting_heart_rate_bpm": source},
                )
            )
        if (count := number(row, "totalSteps")) is not None:
            steps.append(
                dict(
                    type="steps",
                    value=count,
                    source=source,
                    timestamp=day_start,
                    is_daily_total=True,
                    unit="count",
                )
            )
        avg = number(row, "averageStressLevel")
        if avg is None and isinstance(summary := row.get("allDayStress"), dict):
            avg = summary.get("averageStressLevel")
        if type(avg) is int and 0 <= avg <= 100:
            stress.append(dict(category="stress", value=avg, source=source, recorded_at=day_start))
        stages = {
            stage: sec
            for stage in ("deep", "light", "rem", "awake")
            if (sec := number(row, stage + "SleepSeconds")) is not None
        }
        total = number(row, "sleepTimeSeconds")
        if total is None and all(stage in stages for stage in ("deep", "light", "rem")):
            total = sum(stages[stage] for stage in ("deep", "light", "rem"))
        if stages or total:
            sleep.append(
                dict(
                    date=day,
                    source=source,
                    duration_minutes=None if total is None else round(total / 60),
                    stages={k + "_minutes": round(v / 60) for k, v in stages.items()},
                )
            )
    if not allow_empty and not (sleep or recovery or steps or stress or details):
        raise ValueError("No supported measurements")
    return GarminSummaryPayload.model_validate(
        dict(
            sleep=sleep,
            recovery=recovery,
            timeseries=steps,
            health_scores=stress,
            daily_values=details,
        )
    )
