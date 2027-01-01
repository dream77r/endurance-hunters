"""Noise-free state window: one source per metric, a 30-day personal norm.

MVP rules, all explicit on purpose:

* A provider is a *source*.  Saved priority order wins; providers without a
  saved position follow alphabetically, so the merge is deterministic.
* Metrics are never summed across providers.  Steps ``0`` and daytime stress
  ``0`` are real values; a missing metric is ``None`` and never a fake zero.
* Personal norm = the 30 calendar days before the anchor date (today excluded).
  A Z-score needs at least 14 values with a non-zero sample standard deviation
  and the same metric (RMSSD is never compared with SDNN) and provenance.
* Sleep HRV is preferred over recovery HRV, and the health-score stress value
  over the Garmin timeseries one; the import layer enforces that precedence.
* Training fact = canonical top-level activities only (``merged_into_id IS
  NULL``, absolute ``start_at``).  Relative FIT records and multi-sport stage
  rows are never counted twice.  Plan and fact use seconds.
* The day and ISO week are local to the request's fixed ``zone_offset``.
"""

from __future__ import annotations

import re
import statistics
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta, timezone, tzinfo
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity
from endurance_api.models.planning import PlannedWorkout
from endurance_api.models.wellness import (
    DailyWellnessLog,
    DeviceSourcePriority,
    SubjectiveCheckin,
)
from endurance_api.services import workout_matching

METRICS = (
    "sleep_duration_minutes",
    "sleep_awake_minutes",
    "sleep_light_minutes",
    "sleep_deep_minutes",
    "sleep_rem_minutes",
    "hrv_rmssd_ms",
    "hrv_sdnn_ms",
    "resting_heart_rate_bpm",
    "steps",
    "daytime_stress",
)
ADDITIONAL_UNITS = {
    "min_heart_rate_bpm": "bpm", "max_heart_rate_bpm": "bpm",
    "body_battery_at_wake": "score", "avg_spo2_pct": "percent",
    "awake_respiration_rate": "breaths/min", "sleep_score": "score",
}
METRIC_UNITS = {
    **ADDITIONAL_UNITS,
    "sleep_duration_minutes": "minutes",
    "sleep_awake_minutes": "minutes",
    "sleep_light_minutes": "minutes",
    "sleep_deep_minutes": "minutes",
    "sleep_rem_minutes": "minutes",
    "hrv_rmssd_ms": "ms",
    "hrv_sdnn_ms": "ms",
    "resting_heart_rate_bpm": "bpm",
    "steps": "count",
    "daytime_stress": "score",
}
# A measured zero is meaningful only for these metrics; a zero sleep/HRV/RHR
# value is a missing measurement and never becomes a row.
ZERO_ALLOWED_METRICS = frozenset(
    {
        "steps",
        "daytime_stress",
        "sleep_awake_minutes",
        "sleep_light_minutes",
        "sleep_deep_minutes",
        "sleep_rem_minutes",
    }
)
BASELINE_METRICS = (
    "sleep_duration_minutes",
    "hrv_rmssd_ms",
    "hrv_sdnn_ms",
    "resting_heart_rate_bpm",
)
BASELINE_DAYS = 30
MIN_BASELINE_SAMPLES = 14
Z_LOW = -1.0
Z_VERY_LOW = -1.5
Z_HIGH = 1.0
Z_VERY_HIGH = 1.5
STRESS_MEDIUM = 51
STRESS_HIGH = 76
SLEEP_SHORT_MINUTES = 330
SLEEP_LOW_MINUTES = 390
SLEEP_NORM_FRACTION = 0.85
FATIGUE_POINTS = {5: 3, 4: 2, 3: 1}
MAX_PRIORITY_PROVIDERS = 20
_OFFSET_RE = re.compile(r"^([+-])(\d{2}):(\d{2})$")


@dataclass(frozen=True)
class MetricValue:
    value: float
    unit: str
    provider: str
    source_app: str | None
    device: str | None
    device_id: str | None
    origin: str
    recorded_at: datetime | None


@dataclass(frozen=True)
class Baseline:
    metric: str
    provider: str
    mean: float
    stdev: float
    samples: int
    z_score: float | None


@dataclass(frozen=True)
class PersonalRange:
    samples: int
    low: float | None
    high: float | None


@dataclass(frozen=True)
class LoadPart:
    planned_seconds: float | None
    actual_seconds: float | None
    ratio: float | None
    status: str


@dataclass(frozen=True)
class Verdict:
    code: str
    intensity: str
    reasons: list[str]
    score: int
    signals_used: int


@dataclass(frozen=True)
class StateWindow:
    date: date
    zone_offset: str
    verdict: Verdict
    metrics: dict[str, MetricValue | None]
    baselines: dict[str, Baseline | None]
    personal_ranges: dict[str, PersonalRange]
    checkin: SubjectiveCheckin | None
    load_day: LoadPart
    load_week: LoadPart
    missing: list[str]


@dataclass(frozen=True)
class MeasurementSource:
    local_date: date
    provider: str
    recorded_at: datetime | None


SUMMARY_METRICS = (
    "sleep_duration_minutes",
    "hrv_rmssd_ms",
    "hrv_sdnn_ms",
    "resting_heart_rate_bpm",
    "daytime_stress",
    "sleep_score",
    "body_battery_at_wake",
)
MAX_SUMMARY_DAYS = 366


@dataclass(frozen=True)
class RecoveryDay:
    date: date
    sleep_minutes: float | None
    hrv_ms: float | None
    resting_hr: float | None
    stress: float | None


@dataclass(frozen=True)
class PeriodRecoverySummary:
    start: date
    end: date
    days_total: int
    sleep_minutes_avg: float | None
    sleep_minutes_median: float | None
    sleep_minutes_min: float | None
    sleep_minutes_max: float | None
    sleep_days: int
    hrv_ms_avg: float | None
    hrv_ms_median: float | None
    hrv_ms_min: float | None
    hrv_ms_max: float | None
    hrv_metric: str | None
    hrv_days: int
    resting_hr_avg: float | None
    resting_hr_median: float | None
    resting_hr_min: float | None
    resting_hr_max: float | None
    resting_hr_days: int
    stress_avg: float | None
    stress_median: float | None
    stress_min: float | None
    stress_max: float | None
    stress_days: int
    sleep_score_avg: float | None
    sleep_score_days: int
    body_battery_avg: float | None
    body_battery_days: int
    planned_duration_sec: float | None
    planned_distance_m: float | None
    planned_sessions: int
    completed_planned_sessions: int
    days: list[RecoveryDay]


def morning_freshness(
    db: Session, owner_id: UUID, state: StateWindow
) -> dict[str, MeasurementSource | None]:
    """Reuse the verdict's selection. For gaps return only the last source, never a value."""
    log, priority = DailyWellnessLog, DeviceSourcePriority
    result: dict[str, MeasurementSource | None] = {}
    for name, keys in {
        "sleep": ("sleep_duration_minutes",),
        "hrv": ("hrv_rmssd_ms", "hrv_sdnn_ms"),
        "rhr": ("resting_heart_rate_bpm",),
    }.items():
        current = next((state.metrics[k] for k in keys if state.metrics[k] is not None), None)
        if current is not None:
            result[name] = MeasurementSource(state.date, current.provider, current.recorded_at)
            continue
        row = db.execute(
            select(log.local_date, log.provider, log.recorded_at)
            .outerjoin(priority, (priority.owner_id == log.owner_id)
                       & (priority.provider == log.provider))
            .where(log.owner_id == owner_id, log.local_date < state.date, log.metric.in_(keys))
            .order_by(log.local_date.desc(), (log.metric == keys[0]).desc(),
                      priority.position.nulls_last(), log.provider)
            .limit(1)
        ).first()
        result[name] = MeasurementSource(*row) if row else None
    return result


def parse_zone_offset(value: str | None) -> tuple[tzinfo, str]:
    """Parse ``+03:00``/``Z``; reject anything outside the ISO offset shape."""
    if value in (None, "", "Z"):
        return UTC, "+00:00"
    match = _OFFSET_RE.fullmatch(value)
    if match is None:
        raise ValueError("invalid zone offset")
    sign, hours_text, minutes_text = match.groups()
    hours, minutes = int(hours_text), int(minutes_text)
    if hours > 14 or minutes > 59:
        raise ValueError("invalid zone offset")
    delta = timedelta(hours=hours, minutes=minutes)
    offset = -delta if sign == "-" else delta
    return timezone(offset), f"{sign}{hours:02d}:{minutes:02d}"


def _offset_text(offset: timedelta) -> str:
    total = int(offset.total_seconds())
    sign = "+" if total >= 0 else "-"
    total = abs(total)
    hours, remainder = divmod(total, 3600)
    minutes = remainder // 60
    if hours > 14 or minutes > 59:
        raise ValueError("invalid zone offset")
    return f"{sign}{hours:02d}:{minutes:02d}"


def resolve_zone(
    recorded_at: datetime, zone_offset: str | None
) -> tuple[tzinfo, str]:
    """Explicit ``zone_offset`` wins; otherwise an aware timestamp keeps its own offset."""
    if zone_offset not in (None, "", "Z"):
        return parse_zone_offset(zone_offset)
    if recorded_at.tzinfo is not None:
        offset = recorded_at.utcoffset()
        if offset is not None and offset != timedelta(0):
            return timezone(offset), _offset_text(offset)
    return UTC, "+00:00"


def local_date_for(recorded_at: datetime, zone_offset: str | None) -> date:
    """Calendar date of an instant in its own or the explicit offset; naive means UTC."""
    zone, _ = resolve_zone(recorded_at, zone_offset)
    aware = recorded_at.replace(tzinfo=UTC) if recorded_at.tzinfo is None else recorded_at
    try:
        return aware.astimezone(zone).date()
    except OverflowError as exc:
        raise ValueError("date out of range") from exc


def ordered_providers(db: Session, owner_id: UUID) -> list[str]:
    saved = list(
        db.scalars(
            select(DeviceSourcePriority.provider)
            .where(DeviceSourcePriority.owner_id == owner_id)
            .order_by(DeviceSourcePriority.position)
        ).all()
    )
    seen = list(
        db.scalars(
            select(DailyWellnessLog.provider)
            .where(DailyWellnessLog.owner_id == owner_id)
            .distinct()
            .order_by(DailyWellnessLog.provider)
        ).all()
    )
    return saved + [provider for provider in seen if provider not in saved]


def get_priority(db: Session, owner_id: UUID) -> list[str]:
    return list(
        db.scalars(
            select(DeviceSourcePriority.provider)
            .where(DeviceSourcePriority.owner_id == owner_id)
            .order_by(DeviceSourcePriority.position)
        ).all()
    )


def replace_priority(db: Session, owner_id: UUID, providers: list[str]) -> list[str]:
    if len(providers) > MAX_PRIORITY_PROVIDERS:
        raise ValueError("too many providers")
    if len(set(providers)) != len(providers):
        raise ValueError("duplicate providers")
    db.execute(delete(DeviceSourcePriority).where(DeviceSourcePriority.owner_id == owner_id))
    db.flush()
    for position, provider in enumerate(providers):
        db.add(
            DeviceSourcePriority(owner_id=owner_id, provider=provider, position=position)
        )
    db.flush()
    return providers


def get_checkin(db: Session, owner_id: UUID, day: date) -> SubjectiveCheckin | None:
    return db.scalar(
        select(SubjectiveCheckin).where(
            SubjectiveCheckin.owner_id == owner_id,
            SubjectiveCheckin.local_date == day,
        )
    )


def save_checkin(
    db: Session,
    owner_id: UUID,
    day: date,
    *,
    fatigue: int,
    sleep_quality: int | None,
    note: str | None,
    tags: list[str] | None = None,
) -> SubjectiveCheckin:
    row = get_checkin(db, owner_id, day)
    if row is None:
        row = SubjectiveCheckin(
            owner_id=owner_id,
            local_date=day,
            fatigue=fatigue,
            sleep_quality=sleep_quality,
            note=note,
            tags=list(tags or []),
        )
        db.add(row)
    else:
        row.fatigue = fatigue
        row.sleep_quality = sleep_quality
        row.note = note
        row.tags = list(tags or [])
        row.updated_at = datetime.now(UTC)
    db.flush()
    return row


def _selected_metrics(
    db: Session, owner_id: UUID, day: date, order: list[str]
) -> dict[str, MetricValue | None]:
    rows = db.scalars(
        select(DailyWellnessLog).where(
            DailyWellnessLog.owner_id == owner_id,
            DailyWellnessLog.local_date == day,
        )
    ).all()
    by_key = {(row.metric, row.provider): row for row in rows}
    result: dict[str, MetricValue | None] = {}
    additional = {row.metric for row in rows if row.metric in ADDITIONAL_UNITS}
    for metric in (*METRICS, *sorted(additional)):
        chosen = next(
            (by_key[(metric, provider)] for provider in order if (metric, provider) in by_key),
            None,
        )
        result[metric] = (
            None
            if chosen is None
            else MetricValue(
                value=chosen.value,
                unit=chosen.unit,
                provider=chosen.provider,
                source_app=chosen.source_app,
                device=chosen.device,
                device_id=chosen.device_id,
                origin=chosen.origin,
                recorded_at=chosen.recorded_at,
            )
        )
    return result


def _comparable_history(
    db: Session, owner_id: UUID, day: date, metrics: dict[str, MetricValue | None]
) -> dict[str, list[float]]:
    selected = {k: v for k, v in metrics.items() if v is not None}
    history: dict[str, list[float]] = {k: [] for k in selected}
    if not selected:
        return history
    start = date.fromordinal(max(1, day.toordinal() - BASELINE_DAYS))
    log = DailyWellnessLog
    rows = db.execute(select(
        log.metric, log.value, log.provider, log.origin, log.device_id, log.device, log.source_app,
    ).where(
        log.owner_id == owner_id, log.metric.in_(selected.keys()),
        log.local_date >= start, log.local_date < day,
    ).order_by(log.local_date))
    for metric, value, provider, origin, device_id, device, app in rows:
        current = selected[metric]
        if (provider, origin, device_id, device, app) == (
            current.provider, current.origin, current.device_id, current.device, current.source_app
        ):
            history[metric].append(value)
    return history


def _personal_range(values: list[float]) -> PersonalRange:
    if len(values) < MIN_BASELINE_SAMPLES:
        return PersonalRange(len(values), None, None)
    deciles = statistics.quantiles(values, n=10, method="inclusive")
    return PersonalRange(len(values), deciles[0], deciles[-1])


def _baseline(metric: str, current: MetricValue, values: list[float]) -> Baseline | None:
    if len(values) < MIN_BASELINE_SAMPLES:
        return None
    mean = statistics.fmean(values)
    stdev = statistics.stdev(values)
    if stdev <= 0:
        return None
    return Baseline(
        metric=metric,
        provider=current.provider,
        mean=mean,
        stdev=stdev,
        samples=len(values),
        z_score=(current.value - mean) / stdev,
    )


def _sum_duration(
    db: Session, owner_id: UUID, start: datetime, end: datetime | None
) -> float | None:
    """Canonical seconds in the interval; ``None`` means no fact was recorded."""
    conditions = [
        Activity.owner_id == owner_id,
        Activity.merged_into_id.is_(None),
        Activity.start_at.is_not(None),
        Activity.start_at >= start,
    ]
    if end is not None:
        conditions.append(Activity.start_at < end)
    total, count = db.execute(
        select(func.sum(Activity.duration_sec), func.count(Activity.duration_sec)).where(
            *conditions
        )
    ).one()
    return None if not count or total is None else float(total)


def _end_of_period(start: datetime, days: int) -> datetime | None:
    try:
        return start + timedelta(days=days)
    except OverflowError:
        # The calendar ends before another full day/week; use an open interval.
        return None


def _load_part(
    planned_minutes: float | None, actual_seconds: float | None
) -> LoadPart:
    if planned_minutes is None:
        return LoadPart(None, actual_seconds, None, "unknown")
    planned_seconds = float(planned_minutes) * 60.0
    if actual_seconds is None:
        return LoadPart(planned_seconds, None, None, "unknown")
    if planned_seconds <= 0:
        status = "on_target" if actual_seconds == 0 else "over"
        return LoadPart(planned_seconds, actual_seconds, None, status)
    ratio = round(actual_seconds / planned_seconds, 3)
    status = "under" if ratio < 0.8 else "over" if ratio > 1.2 else "on_target"
    return LoadPart(planned_seconds, actual_seconds, ratio, status)


def _planned_minutes(
    db: Session, owner_id: UUID, start: date, end: date | None
) -> float | None:
    """Planned seconds of active workouts in a local-date interval, in minutes."""
    conditions = [
        PlannedWorkout.owner_id == owner_id,
        PlannedWorkout.status == "planned",
        PlannedWorkout.scheduled_date >= start,
    ]
    if end is not None:
        conditions.append(PlannedWorkout.scheduled_date < end)
    total, count = db.execute(
        select(
            func.sum(PlannedWorkout.duration_sec),
            func.count(PlannedWorkout.duration_sec),
        ).where(*conditions)
    ).one()
    if not count or total is None:
        return None
    return float(total) / 60.0


def _date_after(start: date, days: int) -> date | None:
    try:
        return start + timedelta(days=days)
    except OverflowError:
        return None


def _load_balance(
    db: Session,
    owner_id: UUID,
    day: date,
    zone: tzinfo,
    planned_duration_minutes: float | None,
    planned_week_minutes: float | None,
) -> tuple[LoadPart, LoadPart]:
    week_start_day = day - timedelta(days=day.weekday())
    # An omitted query parameter falls back to the athlete's planned workouts.
    # No planned rows at all keeps ``None``; a real zero stays zero.
    day_planned = (
        _planned_minutes(db, owner_id, day, _date_after(day, 1))
        if planned_duration_minutes is None
        else planned_duration_minutes
    )
    week_planned = (
        _planned_minutes(db, owner_id, week_start_day, _date_after(week_start_day, 7))
        if planned_week_minutes is None
        else planned_week_minutes
    )
    day_start = datetime.combine(day, time.min, tzinfo=zone)
    day_end = _end_of_period(day_start, 1)
    week_start = datetime.combine(week_start_day, time.min, tzinfo=zone)
    week_end = _end_of_period(week_start, 7)
    return (
        _load_part(day_planned, _sum_duration(db, owner_id, day_start, day_end)),
        _load_part(week_planned, _sum_duration(db, owner_id, week_start, week_end)),
    )


def _sleep_points(value: float, baseline: Baseline | None) -> int:
    if value < SLEEP_SHORT_MINUTES:
        return 2
    if value < SLEEP_LOW_MINUTES:
        return 1
    if baseline is not None and value < baseline.mean * SLEEP_NORM_FRACTION:
        return 1
    return 0


def _low_z_points(z_score: float | None) -> int:
    if z_score is None:
        return 0
    if z_score <= Z_VERY_LOW:
        return 2
    if z_score <= Z_LOW:
        return 1
    return 0


def _high_z_points(z_score: float | None) -> int:
    if z_score is None:
        return 0
    if z_score >= Z_VERY_HIGH:
        return 2
    if z_score >= Z_HIGH:
        return 1
    return 0


def _verdict(
    metrics: dict[str, MetricValue | None],
    baselines: dict[str, Baseline | None],
    checkin: SubjectiveCheckin | None,
    load_day: LoadPart,
    load_week: LoadPart,
) -> Verdict:
    points = 0
    reasons: list[str] = []
    signals = 0

    sleep = metrics["sleep_duration_minutes"]
    if sleep is not None:
        signals += 1
        sleep_points = _sleep_points(sleep.value, baselines["sleep_duration_minutes"])
        points += sleep_points
        if sleep_points:
            reasons.append("sleep_below_norm")

    hrv_metric = (
        "hrv_rmssd_ms" if metrics["hrv_rmssd_ms"] is not None else "hrv_sdnn_ms"
    )
    hrv = metrics[hrv_metric]
    if hrv is not None:
        hrv_baseline = baselines[hrv_metric]
        # Without a comparable personal norm there is no HRV evaluation signal.
        if hrv_baseline is not None:
            signals += 1
            hrv_points = _low_z_points(hrv_baseline.z_score)
            points += hrv_points
            if hrv_points:
                reasons.append("hrv_below_baseline")

    rhr = metrics["resting_heart_rate_bpm"]
    if rhr is not None:
        rhr_baseline = baselines["resting_heart_rate_bpm"]
        if rhr_baseline is not None:
            signals += 1
            rhr_points = _high_z_points(rhr_baseline.z_score)
            points += rhr_points
            if rhr_points:
                reasons.append("resting_heart_rate_above_baseline")

    stress = metrics["daytime_stress"]
    if stress is not None:
        signals += 1
        if stress.value >= STRESS_HIGH:
            points += 2
            reasons.append("high_daytime_stress")
        elif stress.value >= STRESS_MEDIUM:
            points += 1
            reasons.append("daytime_stress_elevated")

    if checkin is not None:
        signals += 1
        manual_points = FATIGUE_POINTS.get(checkin.fatigue, 0)
        if checkin.sleep_quality == 1:
            manual_points += 1
        points += manual_points
        if manual_points:
            reasons.append("subjective_fatigue")

    if load_day.status == "over" or load_week.status == "over":
        points += 1
        reasons.append("load_above_plan")

    if signals == 0:
        return Verdict("insufficient_data", "unknown", ["no_signals"], 0, 0)
    if points >= 4:
        return Verdict("recover", "rest", reasons, points, signals)
    if points >= 2:
        return Verdict("caution", "reduce", reasons, points, signals)
    return Verdict("ready", "as_planned", reasons, points, signals)


def build_state_window(
    db: Session,
    owner_id: UUID,
    day: date,
    *,
    zone_offset: str | None = None,
    planned_duration_minutes: float | None = None,
    planned_week_minutes: float | None = None,
) -> StateWindow:
    zone, normalized_offset = parse_zone_offset(zone_offset)
    metrics = _selected_metrics(db, owner_id, day, ordered_providers(db, owner_id))
    history = _comparable_history(db, owner_id, day, metrics)
    baselines: dict[str, Baseline | None] = {}
    for metric in BASELINE_METRICS:
        selected = metrics[metric]
        baselines[metric] = (
            None if selected is None else _baseline(metric, selected, history[metric])
        )
    checkin = get_checkin(db, owner_id, day)
    load_day, load_week = _load_balance(
        db, owner_id, day, zone, planned_duration_minutes, planned_week_minutes
    )
    return StateWindow(
        date=day,
        zone_offset=normalized_offset,
        verdict=_verdict(metrics, baselines, checkin, load_day, load_week),
        metrics=metrics,
        baselines=baselines,
        personal_ranges={k: _personal_range(v) for k, v in history.items()},
        checkin=checkin,
        load_day=load_day,
        load_week=load_week,
        missing=[metric for metric in METRICS if metrics[metric] is None],
    )


def period_recovery_summary(
    db: Session,
    owner_id: UUID,
    start: date,
    end: date,
    *,
    tz_name: str = "UTC",
) -> PeriodRecoverySummary:
    """Average wellness metrics and planned volume over an inclusive local-date window.

    Uses the saved provider priority order per (day, metric) so metrics are
    never summed across providers. Never mixes RMSSD and SDNN in one average.
    Missing metrics stay ``None``.
    """
    if start > end:
        raise ValueError("start must be on or before end")
    days_total = (end - start).days + 1
    if days_total > MAX_SUMMARY_DAYS:
        raise ValueError("period exceeds maximum span")
    try:
        zone = ZoneInfo(tz_name or "UTC")
    except ZoneInfoNotFoundError as exc:
        raise ValueError("invalid timezone") from exc

    order = ordered_providers(db, owner_id)
    rank = {provider: idx for idx, provider in enumerate(order)}
    rows = db.scalars(
        select(DailyWellnessLog).where(
            DailyWellnessLog.owner_id == owner_id,
            DailyWellnessLog.local_date >= start,
            DailyWellnessLog.local_date <= end,
            DailyWellnessLog.metric.in_(SUMMARY_METRICS),
        )
    ).all()

    chosen: dict[tuple[date, str], DailyWellnessLog] = {}
    for row in rows:
        key = (row.local_date, row.metric)
        prev = chosen.get(key)
        row_key = (rank.get(row.provider, len(rank)), row.provider)
        if prev is None:
            chosen[key] = row
        else:
            prev_key = (rank.get(prev.provider, len(rank)), prev.provider)
            if row_key < prev_key:
                chosen[key] = row

    by_metric: dict[str, list[float]] = {m: [] for m in SUMMARY_METRICS}
    for (_, metric), row in chosen.items():
        by_metric[metric].append(row.value)

    def _stats(
        values: list[float],
    ) -> tuple[float | None, float | None, float | None, float | None, int]:
        if not values:
            return None, None, None, None, 0
        return (
            round(sum(values) / len(values), 1),
            round(float(statistics.median(values)), 1),
            round(min(values), 1),
            round(max(values), 1),
            len(values),
        )

    sleep_avg, sleep_med, sleep_min, sleep_max, sleep_days = _stats(
        by_metric["sleep_duration_minutes"]
    )
    if by_metric["hrv_rmssd_ms"]:
        hrv_metric: str | None = "hrv_rmssd_ms"
        hrv_avg, hrv_med, hrv_min, hrv_max, hrv_days = _stats(
            by_metric["hrv_rmssd_ms"]
        )
    elif by_metric["hrv_sdnn_ms"]:
        hrv_metric = "hrv_sdnn_ms"
        hrv_avg, hrv_med, hrv_min, hrv_max, hrv_days = _stats(
            by_metric["hrv_sdnn_ms"]
        )
    else:
        hrv_metric = None
        hrv_avg = hrv_med = hrv_min = hrv_max = None
        hrv_days = 0

    rhr_avg, rhr_med, rhr_min, rhr_max, rhr_days = _stats(
        by_metric["resting_heart_rate_bpm"]
    )
    stress_avg, stress_med, stress_min, stress_max, stress_days = _stats(
        by_metric["daytime_stress"]
    )

    def _day_value(day: date, metric: str | None) -> float | None:
        if metric is None:
            return None
        row = chosen.get((day, metric))
        return round(float(row.value), 1) if row is not None else None

    daily: list[RecoveryDay] = []
    for offset in range(days_total):
        day = start + timedelta(days=offset)
        daily.append(
            RecoveryDay(
                date=day,
                sleep_minutes=_day_value(day, "sleep_duration_minutes"),
                hrv_ms=_day_value(day, hrv_metric),
                resting_hr=_day_value(day, "resting_heart_rate_bpm"),
                stress=_day_value(day, "daytime_stress"),
            )
        )
    sleep_score_avg, _, _, _, sleep_score_days = _stats(by_metric["sleep_score"])
    battery_avg, _, _, _, battery_days = _stats(by_metric["body_battery_at_wake"])

    planned_workouts = list(
        db.scalars(workout_matching.plan_query(owner_id, start, end))
    )
    planned_dur_vals = [
        float(w.duration_sec)
        for w in planned_workouts
        if w.duration_sec is not None and w.duration_sec > 0
    ]
    planned_dist_vals = [
        float(w.distance_m)
        for w in planned_workouts
        if w.distance_m is not None and w.distance_m > 0
    ]
    planned_duration_sec = round(sum(planned_dur_vals), 1) if planned_dur_vals else None
    planned_distance_m = round(sum(planned_dist_vals), 1) if planned_dist_vals else None
    planned_sessions = len(planned_workouts)
    completed_planned_sessions = 0
    if planned_workouts:
        period_activities = list(
            db.scalars(workout_matching.activity_query(owner_id, start, end, zone))
        )
        choices = workout_matching.load_choices(db, owner_id, planned_workouts)
        completed_planned_sessions = len(
            workout_matching.completed_ids(
                planned_workouts, period_activities, zone, choices
            )
        )

    return PeriodRecoverySummary(
        start=start,
        end=end,
        days_total=days_total,
        sleep_minutes_avg=sleep_avg,
        sleep_minutes_median=sleep_med,
        sleep_minutes_min=sleep_min,
        sleep_minutes_max=sleep_max,
        sleep_days=sleep_days,
        hrv_ms_avg=hrv_avg,
        hrv_ms_median=hrv_med,
        hrv_ms_min=hrv_min,
        hrv_ms_max=hrv_max,
        hrv_metric=hrv_metric,
        hrv_days=hrv_days,
        resting_hr_avg=rhr_avg,
        resting_hr_median=rhr_med,
        resting_hr_min=rhr_min,
        resting_hr_max=rhr_max,
        resting_hr_days=rhr_days,
        stress_avg=stress_avg,
        stress_median=stress_med,
        stress_min=stress_min,
        stress_max=stress_max,
        stress_days=stress_days,
        sleep_score_avg=sleep_score_avg,
        sleep_score_days=sleep_score_days,
        body_battery_avg=battery_avg,
        body_battery_days=battery_days,
        planned_duration_sec=planned_duration_sec,
        planned_distance_m=planned_distance_m,
        planned_sessions=planned_sessions,
        completed_planned_sessions=completed_planned_sessions,
        days=daily,
    )
