"""Tests for GET /api/v1/state-window/summary period recovery averages."""

from __future__ import annotations

from datetime import UTC, date, datetime
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.orm import Session

from endurance_api.core.db import Base
from endurance_api.models.planning import PlannedWorkout
from endurance_api.models.wellness import DailyWellnessLog, DeviceSourcePriority
from endurance_api.services.state_window import METRIC_UNITS, period_recovery_summary

SUMMARY = "/api/v1/state-window/summary"


def _add_log(
    db: Session,
    owner_id: UUID,
    day: date,
    metric: str,
    value: float,
    provider: str = "garmin",
) -> None:
    now = datetime.now(UTC)
    db.add(
        DailyWellnessLog(
            id=uuid4(),
            owner_id=owner_id,
            local_date=day,
            metric=metric,
            value=value,
            unit=METRIC_UNITS[metric],
            provider=provider,
            origin="sleep_summary" if "sleep" in metric or "hrv" in metric else "recovery_summary",
            created_at=now,
            updated_at=now,
        )
    )


def test_period_recovery_summary_empty_returns_nones(client: TestClient, signup) -> None:
    _, headers = signup("rec-empty")
    res = client.get(SUMMARY, params={"start": "2026-12-14", "end": "2026-12-20"}, headers=headers)
    assert res.status_code == 200
    body = res.json()
    assert body["days_total"] == 7
    assert body["sleep_minutes_avg"] is None
    assert body["sleep_days"] == 0
    assert body["hrv_ms_avg"] is None
    assert body["hrv_metric"] is None
    assert body["resting_hr_avg"] is None
    assert body["stress_avg"] is None
    assert len(body["days"]) == 7
    assert all(day["sleep_minutes"] is None and day["hrv_ms"] is None for day in body["days"])


def test_period_recovery_summary_respects_priority_and_separates_hrv_kinds(
    client: TestClient, database: Engine, signup
) -> None:
    user_id, headers = signup("rec-prio")
    owner = UUID(user_id)
    with Session(database) as db:
        now = datetime.now(UTC)
        db.add(
            DeviceSourcePriority(
                id=uuid4(), owner_id=owner, provider="oura", position=0, updated_at=now
            )
        )
        db.add(
            DeviceSourcePriority(
                id=uuid4(), owner_id=owner, provider="garmin", position=1, updated_at=now
            )
        )
        # Day 1: both oura and garmin provide sleep & rhr; oura wins.
        _add_log(db, owner, date(2026, 12, 14), "sleep_duration_minutes", 480.0, provider="oura")
        _add_log(db, owner, date(2026, 12, 14), "sleep_duration_minutes", 360.0, provider="garmin")
        _add_log(db, owner, date(2026, 12, 14), "resting_heart_rate_bpm", 46.0, provider="oura")
        _add_log(db, owner, date(2026, 12, 14), "resting_heart_rate_bpm", 54.0, provider="garmin")
        _add_log(db, owner, date(2026, 12, 14), "hrv_rmssd_ms", 60.0, provider="oura")
        _add_log(db, owner, date(2026, 12, 14), "hrv_sdnn_ms", 90.0, provider="garmin")
        # Day 2: only garmin has sleep & rhr & stress, plus RMSSD.
        _add_log(db, owner, date(2026, 12, 15), "sleep_duration_minutes", 420.0, provider="garmin")
        _add_log(db, owner, date(2026, 12, 15), "resting_heart_rate_bpm", 50.0, provider="garmin")
        _add_log(db, owner, date(2026, 12, 15), "hrv_rmssd_ms", 50.0, provider="garmin")
        _add_log(db, owner, date(2026, 12, 15), "daytime_stress", 28.0, provider="garmin")
        # Outside window: must be ignored.
        _add_log(db, owner, date(2026, 12, 13), "sleep_duration_minutes", 100.0, provider="oura")
        db.commit()

    res = client.get(SUMMARY, params={"start": "2026-12-14", "end": "2026-12-20"}, headers=headers)
    assert res.status_code == 200
    body = res.json()
    assert body["sleep_minutes_avg"] == 450.0  # (480 + 420) / 2
    assert body["sleep_days"] == 2
    assert body["resting_hr_avg"] == 48.0  # (46 + 50) / 2
    assert body["resting_hr_days"] == 2
    # Never mixes RMSSD (60, 50) with SDNN (90)
    assert body["hrv_metric"] == "hrv_rmssd_ms"
    assert body["hrv_ms_avg"] == 55.0
    assert body["hrv_days"] == 2
    assert body["stress_avg"] == 28.0
    assert body["stress_days"] == 1
    # Daily series carries only measured days and never invents zeros.
    assert [day["date"] for day in body["days"]] == [
        "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17",
        "2026-12-18", "2026-12-19", "2026-12-20",
    ]
    assert body["days"][0] == {
        "date": "2026-12-14",
        "sleep_minutes": 480.0,
        "hrv_ms": 60.0,
        "resting_hr": 46.0,
        "stress": None,
    }
    assert body["days"][1] == {
        "date": "2026-12-15",
        "sleep_minutes": 420.0,
        "hrv_ms": 50.0,
        "resting_hr": 50.0,
        "stress": 28.0,
    }
    assert body["days"][2]["sleep_minutes"] is None
    assert body["days"][2]["hrv_ms"] is None
    assert body["days"][2]["stress"] is None


def test_period_recovery_summary_validates_bounds(client: TestClient, signup) -> None:
    _, headers = signup("rec-invalid")
    bad_order = client.get(
        SUMMARY, params={"start": "2026-12-20", "end": "2026-12-14"}, headers=headers
    )
    assert bad_order.status_code == 422
    too_long = client.get(
        SUMMARY, params={"start": "2025-01-01", "end": "2026-12-31"}, headers=headers
    )
    assert too_long.status_code == 422


def test_period_recovery_summary_service_unit() -> None:
    """In-memory SQLite verification of priority resolution, HRV separation, and bounds."""
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(
        engine,
        tables=[
            Base.metadata.tables[DailyWellnessLog.__tablename__],
            Base.metadata.tables[DeviceSourcePriority.__tablename__],
        ],
    )
    with engine.begin() as conn:
        conn.execute(
            text(
                """
                CREATE TABLE planned_workouts (
                    id TEXT PRIMARY KEY,
                    owner_id TEXT NOT NULL,
                    plan_id TEXT NOT NULL,
                    meso_block_id TEXT,
                    scheduled_date DATE NOT NULL,
                    sport TEXT NOT NULL,
                    name TEXT NOT NULL,
                    intervals_event_ref TEXT,
                    workout_dsl TEXT NOT NULL,
                    duration_sec REAL,
                    distance_m REAL,
                    target_power_watts REAL,
                    target_pace_sec_km REAL,
                    target_hr_bpm REAL,
                    status TEXT NOT NULL,
                    load_override_reason TEXT,
                    created_at DATETIME NOT NULL,
                    updated_at DATETIME NOT NULL
                )
                """
            )
        )
        conn.execute(
            text(
                """
                CREATE TABLE activities (
                    id TEXT PRIMARY KEY,
                    owner_id TEXT NOT NULL,
                    merged_into_id TEXT,
                    merge_suppressed BOOLEAN DEFAULT 0,
                    sport TEXT NOT NULL,
                    name TEXT,
                    start_at DATETIME,
                    duration_sec REAL,
                    moving_time_sec REAL,
                    distance_m REAL,
                    garmin_metrics TEXT,
                    relative_stream TEXT,
                    tags TEXT,
                    rpe INTEGER,
                    interval_rpe TEXT,
                    auto_share_blocked BOOLEAN DEFAULT 0,
                    exclude_from_analytics BOOLEAN DEFAULT 0,
                    analytics_threshold_date DATE,
                    created_at DATETIME NOT NULL
                )
                """
            )
        )
        conn.execute(
            text(
                """
                CREATE TABLE workout_matches (
                    workout_id TEXT PRIMARY KEY,
                    owner_id TEXT NOT NULL,
                    activity_id TEXT,
                    revision TEXT,
                    mode TEXT NOT NULL,
                    timezone TEXT
                )
                """
            )
        )
    owner = uuid4()

    with Session(engine) as db:
        empty = period_recovery_summary(db, owner, date(2026, 12, 14), date(2026, 12, 20))
        assert empty.days_total == 7
        assert empty.sleep_minutes_avg is None
        assert empty.hrv_ms_avg is None
        assert empty.resting_hr_avg is None
        assert empty.planned_sessions == 0
        assert empty.planned_duration_sec is None
        assert empty.completed_planned_sessions == 0

        now = datetime.now(UTC)
        db.add(
            DeviceSourcePriority(
                id=uuid4(), owner_id=owner, provider="oura", position=0, updated_at=now
            )
        )
        db.add(
            DeviceSourcePriority(
                id=uuid4(), owner_id=owner, provider="garmin", position=1, updated_at=now
            )
        )
        _add_log(db, owner, date(2026, 12, 14), "sleep_duration_minutes", 480.0, provider="oura")
        _add_log(db, owner, date(2026, 12, 14), "sleep_duration_minutes", 360.0, provider="garmin")
        _add_log(db, owner, date(2026, 12, 15), "sleep_duration_minutes", 420.0, provider="garmin")
        _add_log(db, owner, date(2026, 12, 14), "hrv_rmssd_ms", 60.0, provider="oura")
        _add_log(db, owner, date(2026, 12, 14), "hrv_sdnn_ms", 95.0, provider="garmin")
        _add_log(db, owner, date(2026, 12, 15), "hrv_rmssd_ms", 50.0, provider="garmin")
        _add_log(db, owner, date(2026, 12, 14), "resting_heart_rate_bpm", 46.0, provider="oura")
        _add_log(db, owner, date(2026, 12, 15), "resting_heart_rate_bpm", 50.0, provider="garmin")
        plan_id = uuid4()
        db.add(
            PlannedWorkout(
                id=uuid4(),
                owner_id=owner,
                plan_id=plan_id,
                scheduled_date=date(2026, 12, 14),
                sport="run",
                name="Easy Run",
                workout_dsl="45m Z2",
                duration_sec=2700.0,
                distance_m=8000.0,
                status="completed",
                created_at=now,
                updated_at=now,
            )
        )
        db.add(
            PlannedWorkout(
                id=uuid4(),
                owner_id=owner,
                plan_id=plan_id,
                scheduled_date=date(2026, 12, 16),
                sport="cycling",
                name="Tempo Bike",
                workout_dsl="60m Z3",
                duration_sec=3600.0,
                distance_m=30000.0,
                status="planned",
                created_at=now,
                updated_at=now,
            )
        )
        db.add(
            PlannedWorkout(
                id=uuid4(),
                owner_id=owner,
                plan_id=plan_id,
                scheduled_date=date(2026, 12, 17),
                sport="run",
                name="Skipped Run",
                workout_dsl="30m Z1",
                duration_sec=1800.0,
                distance_m=None,
                status="skipped",
                created_at=now,
                updated_at=now,
            )
        )
        db.commit()

        res = period_recovery_summary(db, owner, date(2026, 12, 14), date(2026, 12, 20))
        assert res.sleep_minutes_avg == 450.0
        assert res.sleep_minutes_median == 450.0
        assert res.sleep_minutes_min == 420.0
        assert res.sleep_minutes_max == 480.0
        assert res.sleep_days == 2
        assert res.hrv_metric == "hrv_rmssd_ms"
        assert res.hrv_ms_avg == 55.0
        assert res.hrv_ms_median == 55.0
        assert res.hrv_ms_min == 50.0
        assert res.hrv_ms_max == 60.0
        assert res.hrv_days == 2
        assert res.resting_hr_avg == 48.0
        assert res.resting_hr_median == 48.0
        assert res.resting_hr_min == 46.0
        assert res.resting_hr_max == 50.0
        assert res.resting_hr_days == 2
        assert res.planned_sessions == 2
        assert res.completed_planned_sessions == 1
        assert res.planned_duration_sec == 6300.0
        assert res.planned_distance_m == 38000.0

        with pytest.raises(ValueError):
            period_recovery_summary(db, owner, date(2026, 12, 20), date(2026, 12, 14))
        with pytest.raises(ValueError):
            period_recovery_summary(db, owner, date(2025, 1, 1), date(2026, 12, 31))
