"""Private state-window routes: priority order, morning check-in, compact window."""

from __future__ import annotations

from datetime import date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field, field_validator

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.integrations.garmin_calendar import titles_by_day
from endurance_api.models.planning import PlannedWorkout
from endurance_api.models.wellness import SubjectiveCheckin
from endurance_api.services import state_window as service
from endurance_api.services.context_tags import normalize_tags
from endurance_api.services.workout_matching import morning_query

router = APIRouter(prefix="/state-window")

Provider = Annotated[
    str, Field(min_length=1, max_length=32, pattern=r"^[a-z0-9][a-z0-9_]{0,31}$")
]


class PriorityIn(BaseModel):
    providers: list[Provider] = Field(default_factory=list, max_length=20)


class PriorityOut(BaseModel):
    providers: list[str]


class CheckinIn(BaseModel):
    date: date
    fatigue: int = Field(ge=1, le=5)
    sleep_quality: int | None = Field(default=None, ge=1, le=5)
    note: str | None = Field(default=None, max_length=280)
    tags: list[str] = Field(default_factory=list)

    @field_validator("tags")
    @classmethod
    def _tags(cls, value: list[str]) -> list[str]:
        return normalize_tags(value)


class CheckinOut(BaseModel):
    id: UUID
    date: date
    fatigue: int
    sleep_quality: int | None
    note: str | None
    tags: list[str]


class MetricOut(BaseModel):
    value: float
    unit: str
    provider: str
    source_app: str | None
    device: str | None
    device_id: str | None
    origin: str
    recorded_at: datetime | None


class BaselineOut(BaseModel):
    metric: str
    provider: str
    mean: float
    stdev: float
    samples: int
    z_score: float | None


class PersonalRangeOut(BaseModel):
    samples: int
    low: float | None
    high: float | None


class VerdictOut(BaseModel):
    code: str
    intensity: str
    reasons: list[str]
    score: int
    signals_used: int


class LoadOut(BaseModel):
    planned_seconds: float | None
    actual_seconds: float | None
    ratio: float | None
    status: str


class LoadBalanceOut(BaseModel):
    day: LoadOut
    week: LoadOut


class StateWindowOut(BaseModel):
    garmin_events: list[str] = Field(default_factory=list)
    date: date
    zone_offset: str
    verdict: VerdictOut
    metrics: dict[str, MetricOut | None]
    baselines: dict[str, BaselineOut | None]
    personal_ranges: dict[str, PersonalRangeOut]
    range_days: int
    range_min_days: int
    checkin: CheckinOut | None
    load: LoadBalanceOut
    missing: list[str]
    freshness: dict[str, service.MeasurementSource | None] | None = None


class RecoveryDayOut(BaseModel):
    date: date
    sleep_minutes: float | None
    hrv_ms: float | None
    resting_hr: float | None
    stress: float | None


class PeriodRecoverySummaryOut(BaseModel):
    start: date
    end: date
    days_total: int
    sleep_minutes_avg: float | None
    sleep_minutes_median: float | None = None
    sleep_minutes_min: float | None = None
    sleep_minutes_max: float | None = None
    sleep_days: int
    hrv_ms_avg: float | None
    hrv_ms_median: float | None = None
    hrv_ms_min: float | None = None
    hrv_ms_max: float | None = None
    hrv_metric: str | None
    hrv_days: int
    resting_hr_avg: float | None
    resting_hr_median: float | None = None
    resting_hr_min: float | None = None
    resting_hr_max: float | None = None
    resting_hr_days: int
    stress_avg: float | None
    stress_median: float | None = None
    stress_min: float | None = None
    stress_max: float | None = None
    stress_days: int
    sleep_score_avg: float | None
    sleep_score_days: int
    body_battery_avg: float | None
    body_battery_days: int
    planned_duration_sec: float | None
    planned_distance_m: float | None
    planned_sessions: int
    completed_planned_sessions: int
    days: list[RecoveryDayOut] = Field(default_factory=list)


def _checkin_out(row: SubjectiveCheckin) -> CheckinOut:
    return CheckinOut(
        id=row.id,
        date=row.local_date,
        fatigue=row.fatigue,
        sleep_quality=row.sleep_quality,
        note=row.note,
        tags=list(row.tags or []),
    )


def _metric_out(value: service.MetricValue | None) -> MetricOut | None:
    if value is None:
        return None
    return MetricOut(
        value=value.value,
        unit=value.unit,
        provider=value.provider,
        source_app=value.source_app,
        device=value.device,
        device_id=value.device_id,
        origin=value.origin,
        recorded_at=value.recorded_at,
    )


def _baseline_out(value: service.Baseline | None) -> BaselineOut | None:
    if value is None:
        return None
    return BaselineOut(
        metric=value.metric,
        provider=value.provider,
        mean=round(value.mean, 2),
        stdev=round(value.stdev, 2),
        samples=value.samples,
        z_score=None if value.z_score is None else round(value.z_score, 2),
    )


def _load_out(value: service.LoadPart) -> LoadOut:
    return LoadOut(
        planned_seconds=value.planned_seconds,
        actual_seconds=value.actual_seconds,
        ratio=value.ratio,
        status=value.status,
    )


@router.get("/priority")
def read_priority(actor: Actor, db: DB) -> PriorityOut:
    return PriorityOut(providers=service.get_priority(db, actor))


@router.put("/priority")
def write_priority(body: PriorityIn, actor: Actor, db: DB) -> PriorityOut:
    try:
        providers = service.replace_priority(db, actor, body.providers)
    except ValueError as exc:
        raise HTTPException(422, "Invalid state window input") from exc
    return PriorityOut(providers=providers)


@router.get("/checkin")
def read_checkin(
    day: Annotated[date, Query(alias="date")], actor: Actor, db: DB
) -> CheckinOut:
    row = service.get_checkin(db, actor, day)
    if row is None:
        raise HTTPException(404, "No check-in for this date")
    return _checkin_out(row)


@router.put("/checkin")
def write_checkin(body: CheckinIn, actor: Actor, db: DB) -> CheckinOut:
    row = service.save_checkin(
        db,
        actor,
        body.date,
        fatigue=body.fatigue,
        sleep_quality=body.sleep_quality,
        note=body.note,
        tags=body.tags,
    )
    return _checkin_out(row)


@router.get("/summary")
def read_recovery_summary(
    start: date,
    end: date,
    actor: Actor,
    db: DB,
    timezone: str = "UTC",
) -> PeriodRecoverySummaryOut:
    try:
        summary = service.period_recovery_summary(
            db, actor, start, end, tz_name=timezone
        )
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return PeriodRecoverySummaryOut(
        start=summary.start,
        end=summary.end,
        days_total=summary.days_total,
        sleep_minutes_avg=summary.sleep_minutes_avg,
        sleep_minutes_median=summary.sleep_minutes_median,
        sleep_minutes_min=summary.sleep_minutes_min,
        sleep_minutes_max=summary.sleep_minutes_max,
        sleep_days=summary.sleep_days,
        hrv_ms_avg=summary.hrv_ms_avg,
        hrv_ms_median=summary.hrv_ms_median,
        hrv_ms_min=summary.hrv_ms_min,
        hrv_ms_max=summary.hrv_ms_max,
        hrv_metric=summary.hrv_metric,
        hrv_days=summary.hrv_days,
        resting_hr_avg=summary.resting_hr_avg,
        resting_hr_median=summary.resting_hr_median,
        resting_hr_min=summary.resting_hr_min,
        resting_hr_max=summary.resting_hr_max,
        resting_hr_days=summary.resting_hr_days,
        stress_avg=summary.stress_avg,
        stress_median=summary.stress_median,
        stress_min=summary.stress_min,
        stress_max=summary.stress_max,
        stress_days=summary.stress_days,
        sleep_score_avg=summary.sleep_score_avg,
        sleep_score_days=summary.sleep_score_days,
        body_battery_avg=summary.body_battery_avg,
        body_battery_days=summary.body_battery_days,
        planned_duration_sec=summary.planned_duration_sec,
        planned_distance_m=summary.planned_distance_m,
        planned_sessions=summary.planned_sessions,
        completed_planned_sessions=summary.completed_planned_sessions,
        days=[
            RecoveryDayOut(
                date=day.date,
                sleep_minutes=day.sleep_minutes,
                hrv_ms=day.hrv_ms,
                resting_hr=day.resting_hr,
                stress=day.stress,
            )
            for day in summary.days
        ],
    )


@router.get("")
def read_state_window(
    request: Request,
    day: Annotated[date, Query(alias="date")],
    actor: Actor,
    db: DB,
    zone_offset: str = "+00:00",
    morning: bool = False,
    planned_duration_minutes: Annotated[float | None, Query(ge=0, le=100000)] = None,
    planned_week_minutes: Annotated[float | None, Query(ge=0, le=100000)] = None,
) -> StateWindowOut:
    try:
        state = service.build_state_window(
            db,
            actor,
            day,
            zone_offset=zone_offset,
            planned_duration_minutes=planned_duration_minutes,
            planned_week_minutes=planned_week_minutes,
        )
    except ValueError as exc:
        raise HTTPException(422, "Invalid state window input") from exc
    result = state_window_out(state)
    if morning:
        settings = request.app.state.settings
        result.garmin_events = titles_by_day(
            db, settings.garmin_personal_enabled_for(actor), actor, actor, day, day,
            local=lambda: (
                (day, name) for name in db.scalars(
                    morning_query(actor, day).with_only_columns(PlannedWorkout.name)
                )
            ),
        ).get(day, [])
        result.freshness = service.morning_freshness(db, actor, state)
        for metric in result.metrics.values():
            if metric is not None:
                metric.device_id = None
                metric.device = None
                metric.source_app = None
    return result


def state_window_out(state: service.StateWindow) -> StateWindowOut:
    return StateWindowOut(
        date=state.date,
        zone_offset=state.zone_offset,
        verdict=VerdictOut(
            code=state.verdict.code,
            intensity=state.verdict.intensity,
            reasons=state.verdict.reasons,
            score=state.verdict.score,
            signals_used=state.verdict.signals_used,
        ),
        metrics={name: _metric_out(value) for name, value in state.metrics.items()},
        baselines={
            name: _baseline_out(value) for name, value in state.baselines.items()
        },
        personal_ranges={
            key: PersonalRangeOut(samples=r.samples, low=r.low, high=r.high)
            for key, r in state.personal_ranges.items()
        },
        range_days=service.BASELINE_DAYS,
        range_min_days=service.MIN_BASELINE_SAMPLES,
        checkin=None if state.checkin is None else _checkin_out(state.checkin),
        load=LoadBalanceOut(
            day=_load_out(state.load_day), week=_load_out(state.load_week)
        ),
        missing=state.missing,
    )
