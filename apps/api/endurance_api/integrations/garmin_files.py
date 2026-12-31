"""Garmin daily summary and sleep JSON. Preserve the calendar date supplied by Garmin."""

import math
from datetime import UTC, date, datetime

from endurance_api.integrations.open_wearables_adapter import GarminSummaryPayload


def number(row: dict, key: str) -> int | None:
    value = row.get(key)
    return value if type(value) is int and value >= 0 else None


def _timestamp_ms(value: object) -> int:
    if type(value) is int and value >= 0:
        return value
    if isinstance(value, str):
        raw = value.strip()
        if raw.isdigit():
            return int(raw)
        try:
            dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        except ValueError:
            return 0
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=UTC)
        return max(0, int(dt.timestamp() * 1000))
    return 0


def _weight_kg(value: object) -> float | None:
    if not isinstance(value, int | float) or isinstance(value, bool) or not math.isfinite(value):
        return None
    kg = value / 1000 if 1000 <= value <= 700000 else float(value)
    if 1 <= kg <= 700:
        return round(kg, 3)
    return None


def extract_weight_rows(
    payload: object, oldest: date, newest: date
) -> list[dict[str, object]]:
    """Normalize Garmin weight payloads (all/range/dateRange) into rows in [oldest, newest]."""
    candidates: list[tuple[str | None, dict]] = []
    if isinstance(payload, list):
        for item in payload:
            if isinstance(item, dict):
                candidates.append((None, item))
    elif isinstance(payload, dict):
        summaries = payload.get("dailyWeightSummaries")
        if isinstance(summaries, list):
            for summary in summaries:
                if not isinstance(summary, dict):
                    continue
                fallback_day = (
                    summary.get("summaryDate")
                    if isinstance(summary.get("summaryDate"), str)
                    else None
                )
                metrics = summary.get("allWeightMetrics")
                added = False
                if isinstance(metrics, list):
                    for metric in metrics:
                        if isinstance(metric, dict):
                            candidates.append((fallback_day, metric))
                            added = True
                latest = summary.get("latestWeight")
                if not added and isinstance(latest, dict):
                    candidates.append((fallback_day, latest))
        date_list = payload.get("dateWeightList")
        if isinstance(date_list, list):
            for item in date_list:
                if isinstance(item, dict):
                    candidates.append((None, item))
    oldest_iso = oldest.isoformat()
    newest_iso = newest.isoformat()
    rows: list[dict[str, object]] = []
    for fallback_day, item in candidates:
        raw_date = item.get("calendarDate")
        raw_day = raw_date if isinstance(raw_date, str) else fallback_day
        if not raw_day:
            continue
        try:
            day_iso = date.fromisoformat(raw_day[:10]).isoformat()
        except ValueError:
            continue
        if not (oldest_iso <= day_iso <= newest_iso):
            continue
        kg = _weight_kg(item.get("weight"))
        if kg is None:
            continue
        rows.append(
            {
                "calendarDate": day_iso,
                "weight": kg,
                "timestampGMT": _timestamp_ms(item.get("timestampGMT") or item.get("date")),
            }
        )
    return rows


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
        kg = _weight_kg(row.get("weight"))
        timestamp = _timestamp_ms(row.get("timestampGMT"))
        if kg is not None and timestamp >= weight_times.get(day, 0):
            details.setdefault(day, {})["weight_kg"] = kg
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
