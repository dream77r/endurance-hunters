"""Local JSON adapter for the Open Wearables unified health model (MIT).

Contract pinned to upstream commit ``99ee4e25572983a84455b962a33abf04d000b4fb``:

* ``backend/app/schemas/responses/activity/summaries.py`` — ``SleepSummary``
  (``date``, ``source``, ``duration_minutes``, ``stages``,
  ``avg_hrv_rmssd_ms``/``avg_hrv_sdnn_ms``) and ``RecoverySummary``
  (``resting_heart_rate_bpm``, separate RMSSD/SDNN).
* ``backend/app/schemas/utils/metadata.py`` — ``SourceMetadata``
  (``provider``/``source``/``device``/``device_id``).
* ``backend/app/schemas/model_crud/activities/health_score.py`` — a stress
  score is ``category == "stress"`` with ``value``, ``recorded_at`` and
  ``zone_offset``.
* ``backend/app/constants/health_scores.py`` — Garmin stress is 0–100.
* ``backend/app/schemas/enums/series_types.py`` — ``steps`` is ``count``;
  ``garmin_stress_level`` is a 1–100 ``score``.

Accept sleep, recovery with explicit per-metric sources, Garmin stress health
scores, and source-specific daily series for steps, stress, RHR, SpO2 and respiration.
Weight goes to dated athlete thresholds, preserving manual entries.
Open Wearables may fill recovery and activity metrics from other sources while
keeping the summary's original source label. Unattributed recovery metrics and
activity summaries are skipped. ``TimeSeriesSample`` also accepts flat local aliases.
There are no SDK calls, tokens, network requests or cloud services.  External
``user_id``/``owner_id`` fields are ignored; the owner always comes from the
JWT.  Sleep HRV wins over recovery HRV, and the health-score stress wins over
the timeseries value; both only fill a gap instead of overwriting valid data.
Imports serialize by owner before upserting rows on
``(owner, local date, metric, provider)``.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Generic, Literal, TypeVar
from uuid import UUID

from pydantic import AliasChoices, BaseModel, ConfigDict, Field
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import Session

from endurance_api.models.planning import ThresholdVersion
from endurance_api.models.wellness import DailyWellnessLog
from endurance_api.services.planning import lock_athlete
from endurance_api.services.state_window import (
    METRIC_UNITS,
    ZERO_ALLOWED_METRICS,
    get_priority,
    local_date_for,
    resolve_zone,
)

PROVIDER_PATTERN = r"^[a-z0-9][a-z0-9_]{0,31}$"
GARMIN_STRESS_MIN = 1
GARMIN_STRESS_MAX = 100
MAX_DAY_MINUTES = 1440
DAILY_SERIES = {
    "resting_heart_rate": ("resting_heart_rate_bpm", "bpm"),
    "oxygen_saturation": ("avg_spo2_pct", "percent"),
    "respiratory_rate": ("awake_respiration_rate", "brpm"),
}
SUPPORTED_SERIES = frozenset({"steps", "garmin_stress_level", *DAILY_SERIES})
type RecoveryField = Literal[
    "sleep_duration_seconds", "resting_heart_rate_bpm", "avg_hrv_rmssd_ms", "avg_hrv_sdnn_ms"
]


class SourceIn(BaseModel):
    """``SourceMetadata`` from upstream; ``device_type`` is accepted and ignored."""

    model_config = ConfigDict(extra="ignore")

    provider: str = Field(pattern=PROVIDER_PATTERN)
    source: str | None = None
    device: str | None = None
    device_type: str | None = None
    device_id: str | None = None


class SleepStagesIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    awake_minutes: int | None = None
    light_minutes: int | None = None
    deep_minutes: int | None = None
    rem_minutes: int | None = None


class SleepSummaryIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    date: date
    source: SourceIn
    duration_minutes: int | None = None
    stages: SleepStagesIn | None = None
    avg_hrv_rmssd_ms: float | None = None
    avg_hrv_sdnn_ms: float | None = None


class RecoverySummaryIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    date: date
    source: SourceIn
    sleep_duration_seconds: int | None = None
    resting_heart_rate_bpm: int | None = None
    avg_hrv_rmssd_ms: float | None = None
    avg_hrv_sdnn_ms: float | None = None
    metric_sources: dict[RecoveryField, SourceIn] = Field(default_factory=dict)


class HealthScoreIn(BaseModel):
    model_config = ConfigDict(extra="ignore")

    category: str
    value: float | None = None
    recorded_at: datetime
    zone_offset: str | None = None
    provider: str | None = None
    source: SourceIn | None = None


class TimeSeriesIn(BaseModel):
    """``TimeSeriesSample`` with nested ``source``; flat legacy fields still parse."""

    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    series_type: str = Field(validation_alias=AliasChoices("type", "series_type"))
    value: float | None = None
    recorded_at: datetime = Field(
        validation_alias=AliasChoices("timestamp", "recorded_at")
    )
    period_end: datetime | None = None
    zone_offset: str | None = None
    is_daily_total: bool | None = None
    unit: str | None = None
    source: SourceIn | str | None = None
    provider: str | None = None
    device_model: str | None = None
    device_id: str | None = None


ItemT = TypeVar("ItemT", bound=BaseModel)


class Envelope(BaseModel, Generic[ItemT]):  # noqa: UP046
    """Upstream data endpoints wrap items as ``{"data": [...]}``."""

    model_config = ConfigDict(extra="ignore")

    data: list[ItemT]


class ImportPayload(BaseModel):
    """Exact accepted input; any other top-level key is ignored."""

    model_config = ConfigDict(extra="ignore")

    sleep: list[SleepSummaryIn] | Envelope[SleepSummaryIn] | None = None
    recovery: list[RecoverySummaryIn] | Envelope[RecoverySummaryIn] | None = None
    health_scores: list[HealthScoreIn] | Envelope[HealthScoreIn] | None = None
    timeseries: list[TimeSeriesIn] | Envelope[TimeSeriesIn] | None = None


class DailySummaryPayload(ImportPayload):
    # Only internal adapters build normalized daily summaries.
    daily_values: dict[date, dict[str, float]]
    daily_source: SourceIn


class GarminSummaryPayload(DailySummaryPayload):
    daily_source: SourceIn = SourceIn(provider="garmin", source="Garmin Connect")


@dataclass(frozen=True)
class ImportResult:
    created: int
    updated: int
    unchanged: int
    skipped: int


@dataclass
class _Counts:
    created: int = 0
    updated: int = 0
    unchanged: int = 0
    skipped: int = 0


def _items(  # noqa: UP047
    section: list[ItemT] | Envelope[ItemT] | None,
) -> list[ItemT]:
    if section is None:
        return []
    if isinstance(section, Envelope):
        return section.data
    return section


def _provider(source: SourceIn | None, fallback: str | None) -> str:
    provider = (source.provider if source is not None else None) or fallback
    if provider is None or re.fullmatch(PROVIDER_PATTERN, provider) is None:
        raise ValueError("invalid provider")
    return provider


def _utc(value: datetime) -> datetime:
    """Same instant in UTC, so a naive replay compares equal to the stored value."""
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    try:
        return value.astimezone(UTC)
    except OverflowError as exc:
        raise ValueError("date out of range") from exc


def _write(
    db: Session,
    owner_id: UUID,
    counts: _Counts,
    *,
    day: date,
    metric: str,
    provider: str,
    value: float | int | None,
    unit: str,
    origin: str,
    overwrite: bool,
    source_app: str | None = None,
    device: str | None = None,
    device_id: str | None = None,
    recorded_at: datetime | None = None,
    zone_offset: str | None = None,
) -> None:
    if value is None:
        counts.skipped += 1
        return
    if unit != METRIC_UNITS[metric]:
        raise ValueError("invalid unit")
    numeric = float(value)
    if not math.isfinite(numeric):
        raise ValueError("invalid value")
    if metric == "daytime_stress":
        if not 0 <= numeric <= GARMIN_STRESS_MAX:
            raise ValueError("invalid stress score")
    elif metric == "steps":
        if numeric < 0:
            raise ValueError("invalid step count")
    elif metric in ZERO_ALLOWED_METRICS:
        # A measured zero stage is valid, but minutes cannot exceed a day.
        if not 0 <= numeric <= MAX_DAY_MINUTES:
            raise ValueError("invalid stage minutes")
    elif numeric <= 0:
        # A zero sleep/HRV/RHR reading is not a valid measurement.
        counts.skipped += 1
        return
    elif metric == "sleep_duration_minutes" and numeric > MAX_DAY_MINUTES:
        raise ValueError("invalid sleep duration")

    record = {
        "owner_id": owner_id,
        "local_date": day,
        "metric": metric,
        "provider": provider,
        "source_app": source_app,
        "device": device,
        "device_id": device_id,
        "value": numeric,
        "unit": unit,
        "recorded_at": None if recorded_at is None else _utc(recorded_at),
        "zone_offset": zone_offset,
        "origin": origin,
    }
    key = ["owner_id", "local_date", "metric", "provider"]
    for _ in range(2):
        # INSERT ... ON CONFLICT makes two first imports of the same key safe: the
        # loser reads the winner's row instead of failing the unique constraint.
        inserted_id = db.scalar(
            pg_insert(DailyWellnessLog)
            .values(**record)
            .on_conflict_do_nothing(index_elements=key)
            .returning(DailyWellnessLog.id)
        )
        if inserted_id is not None:
            counts.created += 1
            return
        existing = db.scalar(
            select(DailyWellnessLog)
            .where(
                DailyWellnessLog.owner_id == owner_id,
                DailyWellnessLog.local_date == day,
                DailyWellnessLog.metric == metric,
                DailyWellnessLog.provider == provider,
            )
            .with_for_update()
        )
        if existing is None:
            # The conflicting row was removed concurrently; try the insert again.
            continue
        if not overwrite:
            counts.skipped += 1
            return
        changed = (
            existing.value != numeric
            or existing.unit != unit
            or existing.origin != origin
            or existing.source_app != source_app
            or existing.device != device
            or existing.device_id != device_id
            or existing.recorded_at != record["recorded_at"]
            or existing.zone_offset != zone_offset
        )
        if not changed:
            counts.unchanged += 1
            return
        existing.value = numeric
        existing.unit = unit
        existing.origin = origin
        existing.source_app = source_app
        existing.device = device
        existing.device_id = device_id
        existing.recorded_at = record["recorded_at"]
        existing.zone_offset = zone_offset
        existing.updated_at = datetime.now(UTC)
        counts.updated += 1
        return
    raise RuntimeError("wellness row vanished during upsert")


def _ingest_sleep(
    db: Session, owner_id: UUID, item: SleepSummaryIn, counts: _Counts
) -> None:
    provider = item.source.provider
    values: list[tuple[str, float | int | None]] = [
        ("sleep_duration_minutes", item.duration_minutes),
        ("hrv_rmssd_ms", item.avg_hrv_rmssd_ms),
        ("hrv_sdnn_ms", item.avg_hrv_sdnn_ms),
    ]
    if item.stages is not None:
        values.extend(
            [
                ("sleep_awake_minutes", item.stages.awake_minutes),
                ("sleep_light_minutes", item.stages.light_minutes),
                ("sleep_deep_minutes", item.stages.deep_minutes),
                ("sleep_rem_minutes", item.stages.rem_minutes),
            ]
        )
    wrote = False
    for metric, value in values:
        if value is None:
            continue
        _write(
            db,
            owner_id,
            counts,
            day=item.date,
            metric=metric,
            provider=provider,
            value=value,
            unit=METRIC_UNITS[metric],
            origin="sleep_summary",
            overwrite=True,
            source_app=item.source.source,
            device=item.source.device,
            device_id=item.source.device_id,
        )
        wrote = True
    if not wrote:
        counts.skipped += 1


def _ingest_recovery(
    db: Session, owner_id: UUID, item: RecoverySummaryIn, counts: _Counts
) -> None:
    metrics: tuple[tuple[RecoveryField, str, float | int | None], ...] = (
        ("resting_heart_rate_bpm", "resting_heart_rate_bpm", item.resting_heart_rate_bpm),
        ("sleep_duration_seconds", "sleep_duration_minutes", item.sleep_duration_seconds),
        ("avg_hrv_rmssd_ms", "hrv_rmssd_ms", item.avg_hrv_rmssd_ms),
        ("avg_hrv_sdnn_ms", "hrv_sdnn_ms", item.avg_hrv_sdnn_ms),
    )
    if all(value is None for _, _, value in metrics):
        counts.skipped += 1
    for field, metric, value in metrics:
        if value is None:
            continue
        source = item.metric_sources.get(field)
        if source is None or source.provider == "unknown":
            counts.skipped += 1
            continue
        if field == "sleep_duration_seconds":
            value = value / 60.0
        _write(
            db,
            owner_id,
            counts,
            day=item.date,
            metric=metric,
            provider=source.provider,
            value=value,
            unit=METRIC_UNITS[metric],
            origin="recovery_summary",
            overwrite=field == "resting_heart_rate_bpm",
            source_app=source.source,
            device=source.device,
            device_id=source.device_id,
        )


def _ingest_health_score(
    db: Session, owner_id: UUID, item: HealthScoreIn, counts: _Counts
) -> None:
    if item.category != "stress":
        counts.skipped += 1
        return
    if item.value is None:
        counts.skipped += 1
        return
    provider = _provider(item.source, item.provider)
    if provider != "garmin":
        # Upstream documents the stress health score for Garmin only (0-100).
        counts.skipped += 1
        return
    _, normalized_offset = resolve_zone(item.recorded_at, item.zone_offset)
    _write(
        db,
        owner_id,
        counts,
        day=local_date_for(item.recorded_at, item.zone_offset),
        metric="daytime_stress",
        provider=provider,
        value=item.value,
        unit=METRIC_UNITS["daytime_stress"],
        origin="health_score",
        overwrite=True,
        source_app=item.source.source if item.source is not None else None,
        device=item.source.device if item.source is not None else None,
        device_id=item.source.device_id if item.source is not None else None,
        recorded_at=item.recorded_at,
        zone_offset=normalized_offset,
    )


def _ingest_timeseries(
    db: Session, owner_id: UUID, item: TimeSeriesIn, counts: _Counts
) -> None:
    if item.series_type not in SUPPORTED_SERIES:
        counts.skipped += 1
        return
    if item.value is None:
        counts.skipped += 1
        return
    source = item.source if isinstance(item.source, SourceIn) else None
    if item.series_type in DAILY_SERIES:
        # These readings are not daily totals. A one-day bucket names its
        # source and carries a period end. Leave raw and multi-day samples out.
        if source is None or source.provider == "unknown" or item.period_end is None:
            counts.skipped += 1
            return
        start = _utc(item.recorded_at)
        period = _utc(item.period_end) - start
        zone, normalized_offset = resolve_zone(item.recorded_at, item.zone_offset)
        day = local_date_for(item.recorded_at, item.zone_offset)
        if start.astimezone(zone).time() != time.min or not (
            timedelta(hours=23) <= period <= timedelta(hours=25)
        ):
            counts.skipped += 1
            return
        metric, input_unit = DAILY_SERIES[item.series_type]
        if item.unit != input_unit:
            raise ValueError("invalid unit")
        if metric == "avg_spo2_pct" and item.value > 100:
            counts.skipped += 1
            return
        _write(
            db,
            owner_id,
            counts,
            day=day,
            metric=metric,
            provider=source.provider,
            value=item.value,
            unit=METRIC_UNITS[metric],
            origin="timeseries",
            overwrite=True,
            source_app=source.source,
            device=source.device,
            device_id=source.device_id,
            recorded_at=item.recorded_at,
            zone_offset=normalized_offset,
        )
        return
    provider = _provider(source, item.provider)
    _, normalized_offset = resolve_zone(item.recorded_at, item.zone_offset)
    day = local_date_for(item.recorded_at, item.zone_offset)
    source_app = source.source if source is not None else (
        item.source if isinstance(item.source, str) else None
    )
    device = (source.device if source is not None else None) or item.device_model
    device_id = (source.device_id if source is not None else None) or item.device_id
    if not item.is_daily_total:
        # Intraday samples are not a provider daily total and are not aggregated here.
        counts.skipped += 1
        return
    if item.series_type == "steps":
        _write(
            db,
            owner_id,
            counts,
            day=day,
            metric="steps",
            provider=provider,
            value=item.value,
            unit=item.unit or METRIC_UNITS["steps"],
            origin="timeseries",
            overwrite=True,
            source_app=source_app,
            device=device,
            device_id=device_id,
            recorded_at=item.recorded_at,
            zone_offset=normalized_offset,
        )
        return
    if provider != "garmin":
        # ``garmin_stress_level`` is a Garmin-specific series.
        counts.skipped += 1
        return
    if item.unit not in (None, METRIC_UNITS["daytime_stress"]):
        raise ValueError("invalid unit")
    numeric = float(item.value)
    if not math.isfinite(numeric):
        raise ValueError("invalid value")
    if not GARMIN_STRESS_MIN <= numeric <= GARMIN_STRESS_MAX:
        # Garmin reports 0/-1 when it has no stress measurement for the day.
        counts.skipped += 1
        return
    _write(
        db,
        owner_id,
        counts,
        day=day,
        metric="daytime_stress",
        provider=provider,
        value=numeric,
        unit=METRIC_UNITS["daytime_stress"],
        origin="timeseries",
        overwrite=False,
        source_app=source_app,
        device=device,
        device_id=device_id,
        recorded_at=item.recorded_at,
        zone_offset=normalized_offset,
    )


def _sync_weights(
    db: Session, owner: UUID, counts: _Counts, weights: dict[date, dict[str, float]]
) -> None:
    """Select one provider per date. Manual and legacy entries always win."""
    if not weights:
        return
    lock_athlete(db, owner)
    priority = {name: i for i, name in enumerate(get_priority(db, owner))}

    def rank(provider: str) -> tuple[int, str]:
        return priority.get(provider, len(priority)), provider

    existing = db.scalars(select(ThresholdVersion).where(
        ThresholdVersion.owner_id == owner,
        ThresholdVersion.metric == "weight_kg",
        ThresholdVersion.effective_from.in_(weights.keys()),
    )).all()
    by_date = {row.effective_from: row for row in existing}
    for day, readings in weights.items():
        provider = min(readings, key=rank)
        kg = readings[provider]
        row = by_date.get(day)
        if row is None:
            db.add(ThresholdVersion(owner_id=owner, metric="weight_kg", effective_from=day,
                                    value=kg, source=provider))
            counts.created += 1
        elif (row.source not in ("garmin", "intervals_icu")
              or rank(row.source) < rank(provider)):
            counts.skipped += 1
        elif row.value == kg and row.source == provider:
            counts.unchanged += 1
        else:
            row.source, row.value = provider, kg
            counts.updated += 1


def ingest(db: Session, owner_id: UUID, payload: ImportPayload) -> ImportResult:
    """Store the accepted subset for the authenticated owner, idempotently."""
    # Batches can overlap in any order. Lock the owner before taking row locks.
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:owner_key, 0))"),
        {"owner_key": f"wellness:{owner_id}"},
    )
    counts = _Counts()
    for item in _items(payload.sleep):
        _ingest_sleep(db, owner_id, item, counts)
    for item in _items(payload.recovery):
        _ingest_recovery(db, owner_id, item, counts)
    for item in _items(payload.health_scores):
        _ingest_health_score(db, owner_id, item, counts)
    weights: dict[date, dict[str, float]] = {}
    samples = _items(payload.timeseries)
    for sample in sorted((s for s in samples if s.series_type == "weight"),
                         key=lambda s: _utc(s.recorded_at)):
        source = sample.source
        provider = source.provider if isinstance(source, SourceIn) else sample.provider
        if (provider not in ("garmin", "intervals_icu") or sample.unit != "kg"
                or sample.value is None or not 1 <= sample.value <= 700):
            counts.skipped += 1
            continue
        day = local_date_for(sample.recorded_at, sample.zone_offset)
        weights.setdefault(day, {})[provider] = sample.value
    for item in samples:
        if item.series_type != "weight":
            _ingest_timeseries(db, owner_id, item, counts)
    if isinstance(payload, DailySummaryPayload):
        source = payload.daily_source
        for day, readings in payload.daily_values.items():
            for metric, value in readings.items():
                if metric == "weight_kg":
                    weights.setdefault(day, {})[source.provider] = value
                    continue
                _write(db, owner_id, counts, day=day, metric=metric, provider=source.provider,
                       value=value, unit=METRIC_UNITS[metric], origin="health_score",
                       overwrite=True, source_app=source.source)
    _sync_weights(db, owner_id, counts, weights)
    db.flush()
    return ImportResult(
        created=counts.created,
        updated=counts.updated,
        unchanged=counts.unchanged,
        skipped=counts.skipped,
    )
