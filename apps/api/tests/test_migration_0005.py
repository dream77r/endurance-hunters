"""0005 adds the social tables and reverses on PostgreSQL 17 + TimescaleDB.

The test drives Alembic exactly as a deployment would: ``0004 -> 0005 -> 0004 ->
0005``.  Composite foreign keys must reject cross-owner cards, entries, surveys
and feedback even when SQL bypasses the API.  ``0001``-``0004`` stay intact.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import IntegrityError

ROOT = Path(__file__).resolve().parents[3]
NEW_TABLES = {
    "privacy_zones",
    "public_activity_cards",
    "clubs",
    "club_memberships",
    "challenges",
    "challenge_entries",
    "user_achievements",
    "post_workout_surveys",
    "workout_feedback_messages",
    "coach_showcase_entries",
}


def run_alembic(database_url: str, *args: str) -> None:
    subprocess.run(
        [sys.executable, "-m", "alembic", "-c", "apps/api/alembic.ini", *args],
        cwd=ROOT,
        check=True,
        env={**os.environ, "DATABASE_URL": database_url},
        stdout=subprocess.DEVNULL,
    )


def tables(engine: Engine) -> set[str]:
    with engine.connect() as db:
        return set(
            db.scalars(
                text(
                    "SELECT table_name FROM information_schema.tables "
                    "WHERE table_schema = 'public'"
                )
            ).all()
        )


def test_upgrade_from_0004_adds_social_and_reverses(database: Engine) -> None:
    name = "eh_mig5_" + uuid4().hex[:12]
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as db:
        db.execute(text(f'CREATE DATABASE "{name}"'))
    target = database.url.set(database=name).render_as_string(hide_password=False)
    engine = create_engine(target, hide_parameters=True)
    try:
        run_alembic(target, "upgrade", "0004")
        with engine.begin() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0004"
            assert NEW_TABLES.isdisjoint(tables(engine))
            athlete = db.scalar(
                text(
                    "INSERT INTO users (email, password_hash) "
                    "VALUES (:email, '$argon2id$stub') RETURNING id"
                ),
                {"email": "mig5-athlete@example.org"},
            )
            coach = db.scalar(
                text(
                    "INSERT INTO users (email, password_hash) "
                    "VALUES (:email, '$argon2id$stub') RETURNING id"
                ),
                {"email": "mig5-coach@example.org"},
            )
            activity = db.scalar(
                text(
                    "INSERT INTO activities (owner_id, sport, start_at, duration_sec) "
                    "VALUES (:owner, 'run', '2026-12-01T10:00:00Z', 1800) RETURNING id"
                ),
                {"owner": athlete},
            )

        run_alembic(target, "upgrade", "0005")
        with engine.begin() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0005"
            assert tables(engine) >= NEW_TABLES
            zone = db.scalar(
                text(
                    "INSERT INTO privacy_zones (owner_id, label, lat, lon, radius_m) "
                    "VALUES (:owner, 'Home', 55.75, 37.61, 200) RETURNING id"
                ),
                {"owner": athlete},
            )
            assert zone.version == 7
            club = db.scalar(
                text(
                    "INSERT INTO clubs (owner_id, slug, name, timezone) "
                    "VALUES (:owner, 'mig5-club', 'Club', 'Europe/Moscow') RETURNING id"
                ),
                {"owner": athlete},
            )
            assert club.version == 7
            membership = db.scalar(
                text(
                    "INSERT INTO club_memberships (owner_id, club_id, member_id, role) "
                    "VALUES (:owner, :club, :owner, 'owner') RETURNING id"
                ),
                {"owner": athlete, "club": club},
            )
            assert membership.version == 7
            challenge = db.scalar(
                text("""
                    INSERT INTO challenges (
                        owner_id, club_id, slug, name, mode, target_value,
                        starts_on, ends_on, reward_type, reward_code_template,
                        draw_date, require_device_file
                    ) VALUES (
                        :owner, :club, 'mig5-challenge', 'Challenge', 'moving_time',
                        3600, '2026-12-01', '2026-12-02', 'promo_code', 'EH-{athlete}',
                        '2026-12-20T12:00:00Z', true
                    ) RETURNING id
                """),
                {"owner": athlete, "club": club},
            )
            assert challenge.version == 7
            card = db.scalar(
                text("""
                    INSERT INTO public_activity_cards (
                        owner_id, activity_id, caption, clipped_track
                    ) VALUES (:owner, :activity, 'Morning', '[{"lat": 1, "lon": 2}]')
                    RETURNING id
                """),
                {"owner": athlete, "activity": activity},
            )
            assert card.version == 7
            # A card shared into a club is validated against membership, not
            # against the club owner: any member may publish there.
            db.execute(
                text(
                    "INSERT INTO club_memberships (owner_id, club_id, member_id, role) "
                    "VALUES (:owner, :club, :coach, 'member')"
                ),
                {"owner": athlete, "club": club, "coach": coach},
            )
            coach_activity = db.scalar(
                text(
                    "INSERT INTO activities (owner_id, sport, start_at, duration_sec) "
                    "VALUES (:owner, 'bike', '2026-12-01T12:00:00Z', 1800) RETURNING id"
                ),
                {"owner": coach},
            )
            member_card = db.scalar(
                text("""
                    INSERT INTO public_activity_cards (
                        owner_id, activity_id, club_id, clipped_track
                    ) VALUES (:coach, :activity, :club, '[]') RETURNING id
                """),
                {"coach": coach, "activity": coach_activity, "club": club},
            )
            assert member_card.version == 7
            stranger = db.scalar(
                text(
                    "INSERT INTO users (email, password_hash) "
                    "VALUES (:email, '$argon2id$stub') RETURNING id"
                ),
                {"email": "mig5-stranger@example.org"},
            )
            stranger_activity = db.scalar(
                text(
                    "INSERT INTO activities (owner_id, sport, start_at, duration_sec) "
                    "VALUES (:owner, 'run', '2026-12-01T13:00:00Z', 600) RETURNING id"
                ),
                {"owner": stranger},
            )
            with pytest.raises(IntegrityError), db.begin_nested():
                db.execute(
                    text("""
                        INSERT INTO public_activity_cards (
                            owner_id, activity_id, club_id, clipped_track
                        ) VALUES (:stranger, :activity, :club, '[]')
                    """),
                    {
                        "stranger": stranger,
                        "activity": stranger_activity,
                        "club": club,
                    },
                )
            entry = db.scalar(
                text("""
                    INSERT INTO challenge_entries (
                        owner_id, challenge_id, athlete_id, progress_value, completed
                    ) VALUES (:owner, :challenge, :owner, 3600, true) RETURNING id
                """),
                {"owner": athlete, "challenge": challenge},
            )
            assert entry.version == 7
            achievement = db.scalar(
                text("""
                    INSERT INTO user_achievements (
                        owner_id, achievement_key, category, awarded_on, details
                    ) VALUES (:owner, 'green_week_90pct', 'smart_discipline',
                              '2026-12-06', '{}') RETURNING id
                """),
                {"owner": athlete},
            )
            assert achievement.version == 7
            survey = db.scalar(
                text("""
                    INSERT INTO post_workout_surveys (
                        owner_id, activity_id, rpe, feel, pain_flag, note
                    ) VALUES (:owner, :activity, 7, 4, false, 'easy') RETURNING id
                """),
                {"owner": athlete, "activity": activity},
            )
            assert survey.version == 7
            message = db.scalar(
                text("""
                    INSERT INTO workout_feedback_messages (
                        owner_id, activity_id, sender_id, body
                    ) VALUES (:owner, :activity, :coach, 'Good pace') RETURNING id
                """),
                {"owner": athlete, "activity": activity, "coach": coach},
            )
            assert message.version == 7
            db.execute(
                text(
                    "INSERT INTO coach_athlete_links "
                    "(athlete_id, coach_id, role, can_read_health) "
                    "VALUES (:athlete, :coach, 'head', false)"
                ),
                {"athlete": athlete, "coach": coach},
            )
            showcase = db.scalar(
                text("""
                    INSERT INTO coach_showcase_entries (
                        athlete_id, coach_id, headline, metric_label, anonymized
                    ) VALUES (:athlete, :coach, 'Consistent season',
                              'training_hours_12w', true) RETURNING id
                """),
                {"athlete": athlete, "coach": coach},
            )
            assert showcase.version == 7

            for statement, params in (
                (
                    "INSERT INTO public_activity_cards (owner_id, activity_id, clipped_track) "
                    "VALUES (:other, :activity, '[]')",
                    {"other": coach, "activity": activity},
                ),
                (
                    "INSERT INTO challenge_entries "
                    "(owner_id, challenge_id, athlete_id, progress_value) "
                    "VALUES (:other, :challenge, :other, 10)",
                    {"other": coach, "challenge": challenge},
                ),
                (
                    "INSERT INTO post_workout_surveys "
                    "(owner_id, activity_id, rpe, feel) VALUES (:other, :activity, 5, 3)",
                    {"other": coach, "activity": activity},
                ),
                (
                    "INSERT INTO workout_feedback_messages "
                    "(owner_id, activity_id, sender_id, body) "
                    "VALUES (:other, :activity, :other, 'Cross')",
                    {"other": coach, "activity": activity},
                ),
                (
                    "INSERT INTO coach_showcase_entries "
                    "(athlete_id, coach_id, headline, metric_label) "
                    "VALUES (:athlete, :coach, 'No consent', 'plan_adherence_pct')",
                    {"athlete": coach, "coach": athlete},
                ),
                (
                    "INSERT INTO challenges "
                    "(owner_id, club_id, slug, name, mode, target_value, "
                    "starts_on, ends_on) VALUES (:other, :club, 'bad-mono', 'Mono', "
                    "'mono_sport_distance', 10, '2026-12-01', '2026-12-02')",
                    {"other": coach, "club": club},
                ),
                (
                    "INSERT INTO challenges "
                    "(owner_id, club_id, slug, name, mode, target_value, "
                    "starts_on, ends_on, reward_type) VALUES (:owner, :club, "
                    "'bad-promo', 'Promo', 'moving_time', 10, '2026-12-01', "
                    "'2026-12-02', 'promo_code')",
                    {"owner": athlete, "club": club},
                ),
            ):
                with pytest.raises(IntegrityError), db.begin_nested():
                    db.execute(text(statement), params)

        run_alembic(target, "downgrade", "0004")
        with engine.begin() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0004"
            assert NEW_TABLES.isdisjoint(tables(engine))
            assert {"macro_cycles", "planned_workouts", "activities"}.issubset(
                tables(engine)
            )
            assert UUID(str(activity)) == activity
            assert db.scalar(text("SELECT count(*) FROM activities")) == 3

        run_alembic(target, "upgrade", "0005")
        with engine.begin() as db:
            assert db.scalar(text("SELECT version_num FROM alembic_version")) == "0005"
            assert tables(engine) >= NEW_TABLES
            club = db.scalar(
                text(
                    "INSERT INTO clubs (owner_id, slug, name, timezone) "
                    "VALUES (:owner, 'mig5-again', 'Again', 'UTC') RETURNING id"
                ),
                {"owner": athlete},
            )
            assert club.version == 7
    finally:
        engine.dispose()
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()
