"""Tests for full Garmin analytics, FIT queueing, and built-in AI coach data access."""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from unittest.mock import Mock
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.orm import Session

from endurance_api.integrations import garmin_personal
from endurance_api.models.activity import Activity, ActivitySample
from endurance_api.models.planning import ThresholdVersion
from endurance_api.models.user import User
from endurance_api.models.wellness import DailyWellnessLog
from endurance_api.services import ai_coach_llm as llm
from endurance_api.services import coach_analytics, performance


def test_garmin_import_activities_keeps_hr_elevation_te_vo2max(monkeypatch):
    stored = Mock(garmin_metrics=None, merged_into_id=None)
    monkeypatch.setattr(
        garmin_personal.ingestion,
        "record_external_activity",
        Mock(return_value=(stored, True)),
    )
    rows = [
        {
            "activityId": 99123,
            "activityName": "Tempo Run",
            "startTimeGMT": "2026-12-28T07:00:00Z",
            "duration": 3600,
            "movingDuration": 3550,
            "distance": 12000,
            "activityType": {"typeKey": "running"},
            "avgPower": 265,
            "normPower": 272,
            "trainingStressScore": 74.5,
            "intensityFactor": 0.86,
            "activityTrainingLoad": 112.0,
            "averageHR": 154,
            "maxHR": 176,
            "averageSpeed": 3.33,
            "maxSpeed": 4.1,
            "elevationGain": 185.0,
            "elevationLoss": 180.0,
            "calories": 820,
            "averageRunningCadenceInStepsPerMinute": 178,
            "aerobicTrainingEffect": 3.8,
            "anaerobicTrainingEffect": 1.2,
            "vO2MaxValue": 56.0,
        }
    ]
    report = garmin_personal.import_activities(Mock(), uuid4(), rows)
    assert report.imported == 1
    assert stored.garmin_metrics == {
        "avgPower": 265,
        "normPower": 272,
        "trainingStressScore": 74.5,
        "intensityFactor": 0.86,
        "activityTrainingLoad": 112.0,
        "averageHR": 154,
        "maxHR": 176,
        "averageSpeed": 3.33,
        "maxSpeed": 4.1,
        "elevationGain": 185.0,
        "elevationLoss": 180.0,
        "calories": 820,
        "averageRunningCadenceInStepsPerMinute": 178,
        "aerobicTrainingEffect": 3.8,
        "anaerobicTrainingEffect": 1.2,
        "vO2MaxValue": 56.0,
    }


def test_coach_analytics_tools_and_snapshot_on_real_db(database):
    owner_id = uuid4()
    other_id = uuid4()
    today = date.today()

    with Session(database) as db, db.begin():
        db.add(User(id=owner_id, email="coach-full@example.com"))
        db.add(User(id=other_id, email="coach-other@example.com"))
        db.flush()

        # Thresholds: FTP + 90-day weight history from Garmin.
        db.add_all(
            [
                ThresholdVersion(
                    owner_id=owner_id,
                    metric="ftp_watts",
                    value=250.0,
                    effective_from=today - timedelta(days=91),
                    source="manual",
                ),
                ThresholdVersion(
                    owner_id=owner_id,
                    metric="threshold_hr_bpm",
                    value=168.0,
                    effective_from=today - timedelta(days=91),
                    source="manual",
                ),
                ThresholdVersion(
                    owner_id=owner_id,
                    metric="weight_kg",
                    value=86.0,
                    effective_from=today - timedelta(days=77),
                    source="garmin",
                ),
                ThresholdVersion(
                    owner_id=owner_id,
                    metric="weight_kg",
                    value=85.0,
                    effective_from=today - timedelta(days=41),
                    source="garmin",
                ),
                ThresholdVersion(
                    owner_id=owner_id,
                    metric="weight_kg",
                    value=84.6,
                    effective_from=today - timedelta(days=4),
                    source="garmin",
                ),
            ]
        )

        # Wellness: sleep, phases, sleep_score, HRV, RHR, stress, steps, Body Battery, SpO2.
        wellness_rows = [
            ("sleep_duration_minutes", 455.0, "minutes"),
            ("sleep_deep_minutes", 92.0, "minutes"),
            ("sleep_rem_minutes", 104.0, "minutes"),
            ("sleep_score", 84.0, "score"),
            ("hrv_rmssd_ms", 62.0, "ms"),
            ("resting_heart_rate_bpm", 49.0, "bpm"),
            ("daytime_stress", 24.0, "score"),
            ("steps", 9800.0, "count"),
            ("body_battery_at_wake", 88.0, "score"),
            ("avg_spo2_pct", 97.5, "percent"),
        ]
        for day_offset in (0, 1, 2):
            day = today - timedelta(days=day_offset)
            for metric, val, unit in wellness_rows:
                db.add(
                    DailyWellnessLog(
                        owner_id=owner_id,
                        local_date=day,
                        metric=metric,
                        provider="garmin",
                        value=val,
                        unit=unit,
                        origin="health_score",
                    )
                )

        # Garmin health reports: VO2max and fitness age.
        vo2_json = '[{"generic": {"vo2MaxPreciseValue": 54.3}}]'
        db.execute(
            text("""
                INSERT INTO garmin_health_reports (owner_id, day, kind, payload)
                VALUES
                    (:owner, :day, 'vo2max', CAST(:vo2 AS jsonb)),
                    (:owner, :day, 'fitness_age', CAST('{"fitnessAge": 31.5}' AS jsonb)),
                    (:owner, :day, 'weight_goal', CAST('[{"goalValue": 80000}]' AS jsonb))
            """),
            {"owner": owner_id, "day": today - timedelta(days=1), "vo2": vo2_json},
        )

        # Detailed cycling activity with 1 Hz samples + Garmin summary metrics.
        act_start = datetime.combine(
            today - timedelta(days=2), datetime.min.time(), tzinfo=UTC
        ).replace(hour=8)
        activity = Activity(
            owner_id=owner_id,
            sport="bike",
            name="Endurance Ride",
            start_at=act_start,
            duration_sec=600.0,
            moving_time_sec=600.0,
            distance_m=5000.0,
            tags=["endurance"],
            rpe=5,
            garmin_metrics={
                "avgPower": 200.0,
                "normPower": 205.0,
                "trainingStressScore": 45.0,
                "intensityFactor": 0.82,
                "activityTrainingLoad": 68.0,
                "averageHR": 144.0,
                "maxHR": 162.0,
                "elevationGain": 120.0,
                "calories": 510.0,
                "aerobicTrainingEffect": 3.4,
                "anaerobicTrainingEffect": 0.4,
                "vO2MaxValue": 54.0,
            },
        )
        other_activity = Activity(
            owner_id=other_id,
            sport="run",
            name="Secret Run",
            start_at=act_start,
            duration_sec=1800.0,
            distance_m=5000.0,
            tags=[],
        )
        db.add_all([activity, other_activity])
        db.flush()

        db.add_all(
            [
                ActivitySample(
                    activity_id=activity.id,
                    sampled_at=act_start + timedelta(seconds=sec),
                    power_w=200.0,
                    heart_rate_bpm=145.0,
                    speed_mps=8.33,
                    altitude_m=100.0,
                )
                for sec in range(600)
            ]
        )
        activity_id = activity.id
        other_activity_id = other_activity.id

    with Session(database) as db:
        assert "get_activity_details" in llm.BUILTIN_COACH_TOOLS
        assert "get_athlete_analytics" in llm.BUILTIN_COACH_TOOLS

        # 1. Detailed activity analytics tool
        details = llm.run_coach_tool(
            db, owner_id, "get_activity_details", {"activity_id": str(activity_id)}, []
        )
        assert details["name"] == "Endurance Ride"
        assert details["metrics"]["average_hr_bpm"] == 145.0
        assert details["metrics"]["max_hr_bpm"] == 145.0
        assert details["metrics"]["average_power_watts"] == 200.0
        assert details["metrics"]["hr_zones_sec"] is not None
        assert details["metrics"]["power_zones_sec"] is not None
        assert details["metrics"]["elevation_gain_m"] == 120.0
        assert details["metrics"]["aerobic_training_effect"] == 3.4
        assert details["metrics"]["samples"] == 600

        # Ownership isolation
        denied = llm.run_coach_tool(
            db, owner_id, "get_activity_details", {"activity_id": str(other_activity_id)}, []
        )
        assert "error" in denied

        # 2. Enriched training history includes HR/power/TSS/TE/has_samples
        hist = llm.run_coach_tool(db, owner_id, "get_training_history", {"limit": 10}, [])
        act_item = hist["activities"][0]
        assert act_item["avg_hr_bpm"] == 145.0
        assert act_item["avg_power_w"] == 200.0
        assert act_item["tss"] == 45.0
        assert act_item["training_load"] == 68.0
        assert act_item["aerobic_te"] == 3.4
        assert act_item["has_samples"] is True

        # 3. Full athlete analytics tool (90 days)
        analytics = llm.run_coach_tool(
            db,
            owner_id,
            "get_athlete_analytics",
            {"days": 90, "end_date": today.isoformat()},
            [],
        )
        assert analytics["recovery"]["sleep_minutes_avg"] == 455.0
        assert analytics["recovery"]["hrv_ms_avg"] == 62.0
        assert analytics["recovery"]["resting_hr_avg"] == 49.0
        assert analytics["recovery"]["body_battery_avg"] == 88.0
        assert analytics["weight"]["latest_kg"] == 84.6
        assert analytics["weight"]["avg_90d_kg"] == 85.2
        assert analytics["weight"]["delta_90d_kg"] == -1.4
        assert analytics["weight"]["ftp_w_per_kg"] == 2.96
        assert analytics["garmin_reports"]["vo2max"] == 54.3
        assert analytics["garmin_reports"]["fitness_age"] == 31.5
        assert analytics["garmin_reports"]["weight_goal_kg"] == 80.0
        assert analytics["volume_by_sport"]["bike"]["count"] == 1
        assert analytics["pmc"]["ctl"] is not None
        assert len(analytics["daily_wellness"]) == 3

        # 4. System prompt snapshot includes recovery, weight, VO2max, and enriched activities
        prompt = llm._system_prompt(db, owner_id, "ru", None)
        assert "85.2" in prompt
        assert "54.3" in prompt
        assert "body_battery_at_wake" in prompt
        assert "get_activity_details" in prompt
        assert "get_athlete_analytics" in prompt

        # 5. Performance workout_metrics falls back to Garmin HR when no samples exist
        no_sample_act = Activity(
            owner_id=owner_id,
            sport="run",
            name="Easy Run",
            start_at=datetime.combine(
                today - timedelta(days=1), datetime.min.time(), tzinfo=UTC
            ).replace(hour=8),
            duration_sec=1800.0,
            distance_m=5000.0,
            tags=[],
            garmin_metrics={"averageHR": 138.0, "maxHR": 151.0, "elevationGain": 45.0},
        )
        db.add(no_sample_act)
        db.flush()
        metrics_fallback = performance.workout_metrics(db, no_sample_act)
        assert metrics_fallback["average_hr_bpm"] == 138.0
        assert metrics_fallback["max_hr_bpm"] == 151.0
        assert metrics_fallback["elevation_gain_m"] == 45.0

        # Ensure helper works directly too
        snap = coach_analytics.compact_coach_snapshot(db, owner_id, today)
        assert snap["weight"]["avg_90d_kg"] == 85.2
