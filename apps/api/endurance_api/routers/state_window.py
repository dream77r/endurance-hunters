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
from endurance_api.models.wellness import SubjectiveCheckin
from endurance_api.services import state_window as service
from endurance_api.services.context_tags import normalize_tags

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
            db, settings.garmin_personal_enabled_for(actor), actor, actor, day, day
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
