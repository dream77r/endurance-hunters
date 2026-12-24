"""Idempotent demo seed for Endurance Hunters self-host and Cloud Beta preview.

Creates two demo athletes (alex@demo.endurancehunters.org and maya@demo.endurancehunters.org),
30 days of realistic wellness history, a Spring Half Marathon season with Base/Build mesoblocks,
planned + completed workouts, and a 2-seat Training Pod ("Spring Half Crew").

Usage:
    docker compose exec api .venv/bin/python -m endurance_api.seed_demo
"""

from __future__ import annotations

import os
from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session

from endurance_api.core.config import database_url
from endurance_api.core.security import DEMO_OWNER, DEMO_PARTNER
from endurance_api.models.activity import Activity
from endurance_api.models.planning import MesoBlock, PlannedWorkout, ThresholdVersion
from endurance_api.models.pods import TrainingPod, TrainingPodMember, TrainingPodNote
from endurance_api.models.user import User
from endurance_api.models.wellness import DailyWellnessLog, SubjectiveCheckin
from endurance_api.services import planning

DEMO_EMAIL = os.getenv("DEMO_EMAIL", "alex@demo.endurancehunters.org")
PARTNER_EMAIL = "maya@demo.endurancehunters.org"


def _get_or_create_user(db: Session, user_id: UUID, email: str) -> User:
    user = db.get(User, user_id)
    if user is not None:
        return user
    # Existing mailboxes (including older demo installs) are never adopted.
    if db.scalar(select(User.id).where(User.email == email)) is not None:
        email = f"{user_id}@demo.invalid"
    user = User(id=user_id, email=email, password_hash="!disabled")
    db.add(user)
    db.flush()
    return user


def seed_session(db: Session, *, today: date | None = None) -> User:
    db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended('eh-seed-demo', 0))"))
    # Cover every guest's local date from UTC-12 through UTC+14.
    today = today or datetime.now(UTC).date()
    first_local_day = today - timedelta(days=1)
    last_local_day = today + timedelta(days=1)
    alex = _get_or_create_user(db, DEMO_OWNER, DEMO_EMAIL)
    maya = _get_or_create_user(db, DEMO_PARTNER, PARTNER_EMAIL)

    if not planning.list_thresholds(db, alex.id):
        eff = today - timedelta(days=30)
        for metric, val in (
            ("threshold_hr_bpm", 171.0),
            ("threshold_pace_sec_km", 265.0),
            ("ftp_watts", 255.0),
            ("css_mps", 0.95),
        ):
            db.add(
                ThresholdVersion(
                    owner_id=alex.id,
                    metric=metric,
                    value=val,
                    effective_from=eff,
                )
            )
        db.flush()

    existing_days = set(
        db.scalars(
            select(DailyWellnessLog.local_date).distinct().where(
                DailyWellnessLog.owner_id == alex.id,
                DailyWellnessLog.local_date.between(today - timedelta(days=30), last_local_day),
            )
        ).all()
    )
    for offset in range(30, -2, -1):
        day = today - timedelta(days=offset)
        if day in existing_days:
            continue
        tired = day >= first_local_day
        entries = [
            (
                "sleep_duration_minutes",
                "oura",
                375.0 if tired else 440.0 + (offset % 5) * 9.0,
                "minutes",
                "sleep_summary",
            ),
            (
                "hrv_rmssd_ms",
                "oura",
                44.0 if tired else 58.0 + (offset % 6) * 2.0,
                "ms",
                "sleep_summary",
            ),
            (
                "resting_heart_rate_bpm",
                "oura",
                56.0 if tired else 49.0 + (offset % 3),
                "bpm",
                "recovery_summary",
            ),
            (
                "daytime_stress",
                "garmin",
                62.0 if tired else 26.0 + (offset % 5) * 4.0,
                "score",
                "health_score",
            ),
        ]
        for metric, provider, value, unit, origin in entries:
            db.add(
                DailyWellnessLog(
                    owner_id=alex.id,
                    local_date=day,
                    metric=metric,
                    provider=provider,
                    value=value,
                    unit=unit,
                    origin=origin,
                )
            )

    if (
        db.scalar(
            select(SubjectiveCheckin.id).where(
                SubjectiveCheckin.owner_id == alex.id,
                SubjectiveCheckin.local_date == today,
            )
        )
        is None
    ):
        db.add(
            SubjectiveCheckin(
                owner_id=alex.id,
                local_date=today,
                fatigue=3,
                sleep_quality=3,
                note="Busy work week, legs slightly heavy.",
            )
        )

    plans = planning.list_plans(db, alex.id)
    schedule = [
        (-1, "cycling", "Endurance Spin", "- 60m Z2"),
        (0, "running", "Steady Z2 + Strides", "- 45m Z2"),
        (1, "running", "Easy Aerobic Run", "- 45m Z2"),
    ]
    if plans:
        season = plans[0]
        if season.end_date < last_local_day:
            season.end_date = today + timedelta(days=120)
        if season.start_date > first_local_day:
            season.start_date = first_local_day
    else:
        season = planning.create_plan(
            db,
            alex.id,
            name="Spring Half Marathon & 70.3 Base",
            goal="endurance",
            experience="amateur_1_3y",
            season_structure="pyramid",
            intensity_distribution="polarized_80_20",
            workout_focus="endurance",
            start_date=today - timedelta(days=21),
            end_date=today + timedelta(days=120),
        )
        db.add_all(
            [
                MesoBlock(
                    owner_id=alex.id,
                    plan_id=season.id,
                    position=1,
                    name="Aerobic Base 1",
                    focus="base",
                    start_date=today - timedelta(days=21),
                    end_date=today + timedelta(days=28),
                ),
                MesoBlock(
                    owner_id=alex.id,
                    plan_id=season.id,
                    position=2,
                    name="Threshold Build",
                    focus="build",
                    start_date=today + timedelta(days=29),
                    end_date=today + timedelta(days=90),
                ),
            ]
        )
        db.flush()
        schedule.extend([
            (-3, "running", "Easy Aerobic Run", "- 45m Z2"),
            (2, "swimming", "CSS Aerobic Set", "- 40m Z2"),
            (4, "running", "Long Easy Run", "- 75m Z2"),
        ])

    scheduled_days = set(db.scalars(
        select(PlannedWorkout.scheduled_date).where(
            PlannedWorkout.owner_id == alex.id,
            PlannedWorkout.plan_id == season.id,
            PlannedWorkout.status == "planned",
            PlannedWorkout.scheduled_date.between(first_local_day, last_local_day),
        )
    ))
    for delta, sport, name, dsl in schedule:
        day = today + timedelta(days=delta)
        if day not in scheduled_days:
            planning.add_workout(
                db,
                alex.id,
                season.id,
                scheduled_date=day,
                sport=sport,
                name=name,
                workout_dsl_text=dsl,
                override=True,
                override_reason="Demo seed schedule",
            )

    if db.scalar(select(Activity.id).where(Activity.owner_id == alex.id)) is None:
        for delta, sport, name, sec, dist in (
            (-3, "run", "Morning Z2 Run", 2720.0, 8200.0),
            (-1, "bike", "Indoor Endurance Ride", 3600.0, 31500.0),
        ):
            start_at = datetime.combine(
                today + timedelta(days=delta), datetime.min.time(), tzinfo=UTC
            ) + timedelta(hours=7)
            db.add(
                Activity(
                    owner_id=alex.id,
                    sport=sport,
                    name=name,
                    start_at=start_at,
                    duration_sec=sec,
                    moving_time_sec=sec,
                    distance_m=dist,
                )
            )

    pod = db.scalar(select(TrainingPod).where(TrainingPod.owner_id == alex.id))
    if pod is None:
        code = "DEMO2026"
        if db.scalar(select(TrainingPod.id).where(TrainingPod.invite_code == code)):
            code = "EHDEMO26"
        pod = TrainingPod(
            owner_id=alex.id,
            invite_code=code,
            name="Spring Half Crew",
            goal_label="Sub-1:45 Half · work + family · 5-6 h/wk",
            target_race_date=today + timedelta(days=120),
            timezone="UTC",
            max_members=2,
        )
        db.add(pod)
        db.flush()
        db.add_all(
            [
                TrainingPodMember(
                    pod_id=pod.id, member_id=alex.id, display_name="Alex K.", role="owner"
                ),
                TrainingPodMember(
                    pod_id=pod.id, member_id=maya.id, display_name="Maya S.", role="member"
                ),
            ]
        )
        db.add(
            TrainingPodNote(
                pod_id=pod.id,
                author_id=maya.id,
                local_date=today,
                body="Rest day on the plan today — saving legs for weekend long run!",
            )
        )
    db.flush()
    return alex


def seed(db_url: str | None = None) -> tuple[str, str]:
    engine = create_engine(db_url or database_url(), pool_pre_ping=True)
    with Session(engine) as db:
        user = seed_session(db)
        code = db.scalar(select(TrainingPod.invite_code).where(TrainingPod.owner_id == user.id))
        assert user.email and code
        result = user.email, code
        db.commit()
    engine.dispose()
    return result


if __name__ == "__main__":
    email, code = seed()
    print(f"Demo seed ready: {email} (read-only, Pod: {code})")
