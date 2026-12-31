"""Unified achievement progression: rules, points, privacy and migration.

All fixtures are synthetic and use the real HTTP/database surface.
"""

from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from uuid import UUID

from sqlalchemy import Engine, text
from sqlalchemy.orm import Session
from test_social_challenges_achievements import (
    ACHIEVEMENTS,
    add_activity,
    add_plan,
    join_challenge,
    make_challenge,
    make_club,
)

from endurance_api.services import achievements_engine

PROGRESS = f"{ACHIEVEMENTS}/progress"
SETTINGS = f"{ACHIEVEMENTS}/settings"


def progress(client, headers, timezone: str = "UTC") -> dict:
    response = client.get(PROGRESS, headers=headers, params={"timezone": timezone})
    assert response.status_code == 200, response.text
    return response.json()


def evaluate(client, headers, **params) -> list[dict]:
    response = client.post(f"{ACHIEVEMENTS}/evaluate", headers=headers, params=params)
    assert response.status_code == 200, response.text
    return response.json()["awarded"]


def entry(data: dict, key: str) -> dict:
    return next(item for item in data["collection"] if item["key"] == key)


def add_weeks(database: Engine, owner: str, *, weeks: int, sessions: int, start_day: date) -> None:
    for week in range(weeks):
        monday = start_day + timedelta(weeks=week)
        for index in range(sessions):
            day = monday + timedelta(days=index * (7 // max(1, sessions)))
            add_activity(
                database, owner, start=f"{day.isoformat()}T07:00:00Z",
                duration=3600, distance=1000, sport="run" if index % 2 == 0 else "bike",
            )


def test_catalog_inventory_keeps_legacy_album_and_thresholds(client, signup):
    _owner, headers = signup("catalog-inventory")
    data = progress(client, headers)
    assert data["counts"]["priority"] == 30
    assert data["level"]["number"] == 1
    assert data["level"]["thresholds"] == [0, 10, 25, 45, 70, 100, 145, 200, 280, 400]
    visuals = {item["visual_id"] or item["key"] for item in data["collection"]}
    # Old 56 album goals remain available alongside the new 2 km swim step.
    legacy_visuals = [
        "run1000", "run5000", "run10000", "run21097.5", "run42195", "run50000", "run100000",
        "bike10000", "bike25000", "bike50000", "bike100000", "bike160934.4", "bike200000",
        "swim500", "swim1000", "swim1500", "swim1900", "swim3800", "swim5000", "swim10000",
        "totalRun100000", "totalRun500000", "totalRun1000000", "totalRun5000000",
        "totalBike500000", "totalBike1000000", "totalBike5000000", "totalBike10000000",
        "totalSwim10000", "totalSwim50000", "totalSwim100000", "totalSwim500000",
        "weeks4", "sessions1", "sessions10", "sessions25", "sessions50", "sessions100",
        "sessions250", "sessions500", "sessions1000", "days30", "days100", "days365",
        "days1000", "trio", "multi", "fullYear", "newYear", "finale", "leap", "weekend",
    ]
    for visual in legacy_visuals:
        assert visual in visuals
    # 100 mi is stored as 160934.4 m; swim 1500/1900 stay preserved without points.
    assert entry(data, "bike160934.4")["progress"]["target"] == 160934.4
    assert entry(data, "swim2000")["points"] == 3
    assert entry(data, "swim1500")["points"] == 0
    assert entry(data, "sessions25")["points"] == 0
    assert entry(data, "weeks4")["points"] == 0
    # Deduplicated identities: marathon maps to the old album visual, not a second medal.
    assert entry(data, "marathon_finisher")["visual_id"] == "run42195"
    assert entry(data, "first_century_ride")["visual_id"] == "bike100000"
    assert entry(data, "comeback_14d")["visual_id"] == "comeback"
    # Legacy /achievements catalog still answers the old four keys.
    legacy = client.get(ACHIEVEMENTS, headers=headers).json()
    assert {item["key"] for item in legacy["catalog"]} == {
        "challenge_finisher", "first_century_ride", "marathon_finisher", "green_week_90pct",
    }


def test_regular_28_day_2_3_5_cadence_is_volume_neutral_and_capped(client, signup, database):
    start = date(2026, 9, 7)
    totals = {}
    for sessions in (2, 3, 5):
        owner, headers = signup(f"cadence-{sessions}")
        assert client.put(SETTINGS, headers=headers, json={
            "weekly_target_days": sessions,
        }).status_code == 200
        add_weeks(database, owner, weeks=4, sessions=sessions, start_day=start)
        awarded = evaluate(client, headers, timezone="UTC")
        assert awarded is not None
        data = progress(client, headers)
        assert entry(data, "week_active_2_days")["earned"] is True
        assert entry(data, "week_goal_met")["earned"] is True
        assert entry(data, "four_week_streak")["earned"] is True
        with database.connect() as db:
            rows = db.execute(text("""
                SELECT occurrence_id, points FROM user_achievements
                WHERE owner_id=:owner AND kind='regular'
                  AND occurrence_id LIKE '%:week:%'
            """), {"owner": owner}).all()
            notif = db.scalar(text(
                "SELECT count(*) FROM achievement_notifications WHERE owner_id=:owner"
            ), {"owner": owner})
        # Historical backfilled weeks are silent; live imports have their own test.
        assert notif == 0
        week_points: dict[str, int] = {}
        for occurrence, points in rows:
            week = occurrence.rsplit(":", 1)[-1]
            week_points[week] = week_points.get(week, 0) + points
        assert all(0 <= points <= 3 for points in week_points.values())
        assert max(week_points.values()) == 3
        # Four routine weeks: 3 points each, never extra for more sessions or volume.
        routine = sum(points for _, points in rows)
        assert routine == 12
        totals[sessions] = routine
    assert len(set(totals.values())) == 1


def test_weekly_goal_waits_for_closed_week_while_two_day_milestone_is_live(
    client, signup, database,
):
    owner, headers = signup("closed-week")
    today = datetime.now(UTC).date()
    monday = today - timedelta(days=today.weekday())
    add_activity(database, owner, start=f"{monday.isoformat()}T08:00:00Z")
    add_activity(database, owner, start=f"{(monday + timedelta(days=1)).isoformat()}T08:00:00Z")
    evaluate(client, headers, timezone="UTC", week_start=monday.isoformat())
    data = progress(client, headers)
    assert entry(data, "week_active_2_days")["earned"] is True
    assert entry(data, "week_goal_met")["earned"] is False


def test_first_planned_recognition_is_collection_only_not_duplicate_reward(
    client, signup, database,
):
    owner, headers = signup("first-planned")
    add_plan(database, owner, [
        ("2026-10-05", "running", 1800, "planned"),
        ("2026-10-07", "running", 1800, "planned"),
    ])
    add_activity(database, owner, sport="run", start="2026-10-05T08:00:00Z", duration=1800)
    evaluate(client, headers, timezone="UTC", week_start="2026-10-05")
    evaluate(client, headers, timezone="UTC", week_start="2026-10-05")
    data = progress(client, headers)
    first = entry(data, "week_first_planned_done")
    assert first["earned"] is True
    assert first["points"] == 0
    assert first["earned_points"] == 0
    assert first["occurrences"] == 1
    assert entry(data, "week_goal_met")["earned"] is False


def test_checkins_are_explicit_only_with_no_health_score(client, signup, database):
    owner, headers = signup("checkins-explicit")
    for day in ("2026-10-05", "2026-10-06", "2026-10-07"):
        with database.begin() as db:
            db.execute(text("""
                INSERT INTO subjective_checkins (owner_id, local_date, fatigue, tags)
                VALUES (:owner, :day, 5, '[]'::jsonb)
            """), {"owner": owner, "day": day})
    evaluate(client, headers, timezone="UTC", week_start="2026-10-05")
    data = progress(client, headers)
    item = entry(data, "week_checkin_3_days")
    assert item["earned"] is True
    assert item["points"] == 1
    assert item["can_share"] is False
    assert "fatigue" not in str(item)
    # No check-ins and no plan: no rest reward pressure or inferred recovery.
    other, other_headers = signup("checkins-empty")
    assert client.post(f"{ACHIEVEMENTS}/rest-day", headers=other_headers,
                       json={"local_date": "2026-10-05"}).status_code == 200
    evaluate(client, other_headers, timezone="UTC", week_start="2026-10-05")
    other_data = progress(client, other_headers)
    assert entry(other_data, "week_checkin_3_days")["earned"] is False
    assert entry(other_data, "week_rest_confirmed")["earned"] is False


def test_rest_confirmation_and_planned_variety_need_a_plan(client, signup, database):
    owner, headers = signup("rest-variety")
    add_plan(database, owner, [
        ("2026-10-05", "running", 1800, "planned"),
        ("2026-10-06", "cycling", 1800, "planned"),
    ])
    add_activity(database, owner, sport="run", start="2026-10-05T08:00:00Z", duration=1800)
    add_activity(database, owner, sport="bike", start="2026-10-06T08:00:00Z", duration=1800)
    assert client.post(f"{ACHIEVEMENTS}/rest-day", headers=headers,
                       json={"local_date": "2026-10-07"}).status_code == 200
    evaluate(client, headers, timezone="UTC", week_start="2026-10-05")
    data = progress(client, headers)
    assert entry(data, "week_rest_confirmed")["earned"] is True
    assert entry(data, "week_variety_2_sports")["earned"] is True
    assert entry(data, "week_rest_confirmed")["can_share"] is False


def test_comeback_once_per_quarter_and_never_for_first_absence(client, signup, database):
    owner, headers = signup("comeback-quarter")
    add_activity(database, owner, start="2026-01-01T08:00:00Z")
    add_activity(database, owner, start="2026-01-20T08:00:00Z")
    add_activity(database, owner, start="2026-02-15T08:00:00Z")
    add_activity(database, owner, start="2026-05-10T08:00:00Z")
    evaluate(client, headers, timezone="UTC")
    data = progress(client, headers)
    item = entry(data, "comeback_14d")
    assert item["occurrences"] == 2  # Q1 and Q2; the second Q1 gap is ignored
    with database.connect() as db:
        occurrences = [row[0] for row in db.execute(text("""
            SELECT occurrence_id FROM user_achievements
            WHERE owner_id=:owner AND achievement_key='comeback_14d'
            ORDER BY awarded_on
        """), {"owner": owner}).all()]
    assert occurrences == [
        "comeback_14d:quarter:2026-Q1", "comeback_14d:quarter:2026-Q2",
    ]
    loner, loner_headers = signup("comeback-loner")
    add_activity(database, loner, start="2026-03-01T08:00:00Z")
    evaluate(client, loner_headers, timezone="UTC")
    assert entry(progress(client, loner_headers), "comeback_14d")["earned"] is False


def test_challenge_finishes_use_actual_entry_id_historical_date_and_quarter_collection(
    client, signup, database,
):
    owner, headers = signup("seasonal-owner")
    club = make_club(client, headers, name="Seasonal club")
    ids = []
    for index, (start, end) in enumerate((
        ("2026-01-05", "2026-01-10"),
        ("2026-02-02", "2026-02-07"),
        ("2026-03-02", "2026-03-07"),
    )):
        challenge = make_challenge(
            client, headers, str(club["id"]), slug=f"season-{index}",
            mode="workouts", target=1, starts=start, ends=end,
        )
        add_activity(database, owner, start=f"{start}T09:00:00Z", duration=1800)
        entry_row = join_challenge(client, headers, str(challenge["id"]))
        assert entry_row["completed"] is True
        ids.append(str(challenge["id"]))
    first = evaluate(client, headers, timezone="UTC")
    assert sum(1 for item in first if item["achievement_key"] == "challenge_finish") == 3
    assert sum(1 for item in first if item["achievement_key"] == "season_challenge_collection") == 1
    with database.connect() as db:
        rows = db.execute(text("""
            SELECT achievement_key, awarded_on, points, occurrence_id
            FROM user_achievements
            WHERE owner_id=:owner
              AND achievement_key IN ('challenge_finish','season_challenge_collection')
            ORDER BY awarded_on, occurrence_id
        """), {"owner": owner}).all()
    finishes = [row for row in rows if row[0] == "challenge_finish"]
    assert len(finishes) == 3
    assert [str(row[1]) for row in finishes] == ["2026-01-10", "2026-02-07", "2026-03-07"]
    assert all(str(row[3]).startswith("challenge_finish:entry:") for row in finishes)
    collection = next(row for row in rows if row[0] == "season_challenge_collection")
    assert str(collection[1]) == "2026-03-07"
    assert collection[2] == 5
    # Repeated evaluation never duplicates an entry or a tier.
    assert evaluate(client, headers, timezone="UTC") == []
    data = progress(client, headers)
    assert entry(data, "challenge_finish")["occurrences"] == 3
    assert entry(data, "season_challenge_collection")["earned"] is True


def test_legacy_backfill_dry_run_reconciles_duplicates_and_ambiguous_badge(
    client, signup, database,
):
    owner, headers = signup("legacy-reconcile")
    club = make_club(client, headers, name="Legacy club")
    for index, (start, end) in enumerate((("2025-01-06", "2025-01-11"),
                                          ("2025-01-13", "2025-01-18"))):
        challenge = make_challenge(
            client, headers, str(club["id"]), slug=f"legacy-{index}",
            mode="workouts", target=1, starts=start, ends=end,
        )
        add_activity(database, owner, start=f"{start}T09:00:00Z", duration=1800)
        assert join_challenge(client, headers, str(challenge["id"]))["completed"] is True
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO user_achievements
                (owner_id, achievement_key, category, awarded_on, details)
            VALUES
                (:owner, 'challenge_finisher', 'competition', '2026-12-30',
                 '{"legacy": true}'::jsonb),
                (:owner, 'challenge_finisher', 'competition', '2026-12-31',
                 '{"legacy": true}'::jsonb),
                (:owner, 'first_century_ride', 'milestone', '2025-01-01',
                 '{"distance_m": 100000}'::jsonb),
                (:owner, 'first_century_ride', 'milestone', '2025-01-02',
                 '{"distance_m": 100000}'::jsonb)
        """), {"owner": owner})
    dry = client.post(f"{ACHIEVEMENTS}/backfill", headers=headers,
                      params={"dry_run": True, "timezone": "UTC"})
    assert dry.status_code == 200, dry.text
    report = dry.json()
    assert report["dry_run"] is True
    assert report["reconcile"]["ambiguous_challenge_badges"] == 1
    assert report["reconcile"]["duplicates"] >= 2
    assert report["notifications_created"] == 0
    with database.connect() as db:
        before = db.execute(text("""
            SELECT count(*), count(occurrence_id), sum(points)
            FROM user_achievements WHERE owner_id=:owner
        """), {"owner": owner}).one()
    assert before == (4, 0, 0)  # dry-run changed nothing
    applied = client.post(f"{ACHIEVEMENTS}/backfill", headers=headers,
                          params={"dry_run": False, "timezone": "UTC"})
    assert applied.status_code == 200, applied.text
    second = applied.json()
    assert second["notifications_created"] == 0
    with database.connect() as db:
        after = db.execute(text("""
            SELECT count(*), count(*) FILTER (WHERE occurrence_id IS NULL),
                   sum(points)
            FROM user_achievements WHERE owner_id=:owner
        """), {"owner": owner}).one()
        rows = db.execute(text("""
            SELECT achievement_key, points, occurrence_id, details
            FROM user_achievements
            WHERE owner_id=:owner AND achievement_key IN
                ('challenge_finisher','first_century_ride')
            ORDER BY achievement_key, awarded_on
        """), {"owner": owner}).all()
        notif = db.scalar(text(
            "SELECT count(*) FROM achievement_notifications WHERE owner_id=:owner"
        ), {"owner": owner})
    # No historical medal was deleted; one duplicate per legacy key is zero-point.
    assert after[0] >= 4 and after[1] == 0
    assert notif == 0
    by_key = {}
    for key, points, occurrence, details in rows:
        by_key.setdefault(key, []).append((points, occurrence, details))
    assert sorted(p for p, _, _ in by_key["first_century_ride"]) == [0, 3]
    assert sorted(p for p, _, _ in by_key["challenge_finisher"]) == [0, 0]
    assert any(
        (d or {}).get("ambiguous_challenge_badge") for _, _, d in by_key["challenge_finisher"]
    )
    again = client.post(f"{ACHIEVEMENTS}/backfill", headers=headers,
                        params={"dry_run": False, "timezone": "UTC"}).json()
    assert again["new_awards_count"] == 0
    assert again["points_added"] == 0


def test_veteran_backfill_is_dry_run_silent_and_idempotent(client, signup, database):
    owner, headers = signup("veteran-backfill")
    add_weeks(database, owner, weeks=6, sessions=3, start_day=date(2026, 7, 6))
    add_activity(database, owner, sport="run", start="2026-08-20T08:00:00Z", distance=21097.5)
    dry = client.post(f"{ACHIEVEMENTS}/backfill", headers=headers,
                      params={"dry_run": True, "timezone": "UTC"}).json()
    assert dry["new_awards_count"] > 0
    assert dry["notifications_created"] == 0
    with database.connect() as db:
        assert db.scalar(text(
            "SELECT count(*) FROM user_achievements WHERE owner_id=:owner"
        ), {"owner": owner}) == 0
    applied = client.post(f"{ACHIEVEMENTS}/backfill", headers=headers,
                          params={"dry_run": False, "timezone": "UTC"}).json()
    assert applied["notifications_created"] == 0
    assert applied["new_awards_count"] == dry["new_awards_count"]
    with database.connect() as db:
        assert db.scalar(text(
            "SELECT count(*) FROM achievement_notifications WHERE owner_id=:owner"
        ), {"owner": owner}) == 0
        count = db.scalar(text(
            "SELECT count(*) FROM user_achievements WHERE owner_id=:owner"
        ), {"owner": owner})
    second = client.post(f"{ACHIEVEMENTS}/backfill", headers=headers,
                         params={"dry_run": False, "timezone": "UTC"}).json()
    assert second["new_awards_count"] == 0
    assert second["points_added"] == 0
    with database.connect() as db:
        assert db.scalar(text(
            "SELECT count(*) FROM user_achievements WHERE owner_id=:owner"
        ), {"owner": owner}) == count
    data = progress(client, headers)
    assert data["points_total"] > 0
    assert entry(data, "run21097.5")["earned"] is True
    assert data["level"]["number"] >= 2
    assert entry(data, "week_goal_met")["earned"] is True


def test_timezone_change_never_reissues_lifetime_and_future_is_ignored(
    client, signup, database,
):
    owner, headers = signup("timezone-lifetime")
    add_activity(database, owner, start="2025-12-31T23:30:00Z", distance=5000)
    add_activity(database, owner, start="2099-01-01T10:00:00Z", distance=42195)
    first = evaluate(client, headers, timezone="UTC")
    assert any(item["achievement_key"] == "run5000" for item in first)
    assert not any(item["achievement_key"] == "marathon_finisher" for item in first)
    data = progress(client, headers, timezone="UTC")
    assert entry(data, "run5000")["awarded_on"] == "2025-12-31"
    # A different local date/timezone must not create a second lifetime award.
    second = evaluate(client, headers, timezone="Pacific/Kiritimati")
    assert not any(item["achievement_key"] == "run5000" for item in second)
    kiri = progress(client, headers, timezone="Pacific/Kiritimati")
    assert entry(kiri, "run5000")["occurrences"] == 1
    assert entry(kiri, "run5000")["awarded_on"] == "2025-12-31"
    assert entry(kiri, "marathon_finisher")["earned"] is False
    invalid = client.get(PROGRESS, headers=headers, params={"timezone": "bad"})
    assert invalid.status_code == 422


def test_private_and_strava_data_earn_personal_awards_but_are_not_shareable(
    client, signup, database,
):
    owner, headers = signup("share-privacy")
    private_id = add_activity(
        database, owner, sport="run", start="2026-06-01T08:00:00Z",
        distance=5000, source="strava_api", private=True,
    )
    evaluate(client, headers, timezone="UTC")
    data = progress(client, headers)
    run5 = entry(data, "run5000")
    assert run5["earned"] is True
    assert run5["awarded_on"] == "2026-06-01"
    assert run5["can_share"] is False
    # A later public day must not authorise a dated poster for the private first date.
    add_activity(database, owner, sport="run", start="2026-06-03T08:00:00Z", distance=5000)
    data = progress(client, headers)
    assert entry(data, "run5000")["awarded_on"] == "2026-06-01"
    assert entry(data, "run5000")["can_share"] is False
    assert entry(data, "days1")["awarded_on"] == "2026-06-01"
    assert entry(data, "days1")["can_share"] is False
    assert private_id  # fixture kept the private source intact

    # Exact public evidence can be shared, but withdrawal/merge/private source forbids it.
    public_owner, public_headers = signup("share-public-exact")
    public_id = add_activity(
        database, public_owner, sport="run", start="2026-06-10T08:00:00Z", distance=10000,
    )
    evaluate(client, public_headers, timezone="UTC")
    data = progress(client, public_headers)
    assert entry(data, "run10000")["awarded_on"] == "2026-06-10"
    assert entry(data, "run10000")["can_share"] is True
    with database.begin() as db:
        db.execute(text(
            "UPDATE activities SET auto_share_blocked=true WHERE id=:id"
        ), {"id": public_id})
    assert entry(progress(client, public_headers), "run10000")["can_share"] is False
    with database.begin() as db:
        db.execute(text(
            "UPDATE activities SET auto_share_blocked=false WHERE id=:id"
        ), {"id": public_id})
    assert entry(progress(client, public_headers), "run10000")["can_share"] is True
    other_id = add_activity(
        database, public_owner, sport="run", start="2026-06-11T08:00:00Z", distance=3000,
    )
    with database.begin() as db:
        db.execute(text(
            "UPDATE activities SET merged_into_id=:other WHERE id=:id"
        ), {"id": public_id, "other": other_id})
    assert entry(progress(client, public_headers), "run10000")["can_share"] is False

    # Days sharing also requires the exact original crossing day, not only a later public day.
    days_owner, days_headers = signup("share-days-exact")
    first_day = add_activity(
        database, days_owner, sport="run", start="2026-06-05T08:00:00Z", distance=5000,
    )
    add_activity(database, days_owner, sport="run", start="2026-06-06T08:00:00Z", distance=5000)
    evaluate(client, days_headers, timezone="UTC")
    assert entry(progress(client, days_headers), "days1")["can_share"] is True
    with database.begin() as db:
        db.execute(text(
            "UPDATE activities SET auto_share_blocked=true WHERE id=:id"
        ), {"id": first_day})
    assert entry(progress(client, days_headers), "days1")["can_share"] is False


def test_private_first_day_never_becomes_shareable_from_later_public_evidence(
    client, signup, database,
):
    owner, headers = signup("share-private-first")
    add_activity(database, owner, sport="run", start="2026-06-01T08:00:00Z",
                 distance=5000, source="strava_api", private=True)
    evaluate(client, headers, timezone="UTC")
    add_activity(database, owner, sport="run", start="2026-06-03T08:00:00Z", distance=5000)
    data = progress(client, headers)
    assert entry(data, "run5000")["earned"] is True
    assert entry(data, "run5000")["awarded_on"] == "2026-06-01"
    assert entry(data, "run5000")["can_share"] is False
    # Personal dates and points stay intact.
    assert entry(data, "run5000")["earned_points"] == 1
    assert entry(data, "days1")["awarded_on"] == "2026-06-01"
    assert entry(data, "days1")["can_share"] is False


def test_seasonal_share_requires_every_actual_public_challenge_entry(
    client, signup, database,
):
    owner, headers = signup("share-seasonal")
    club = make_club(client, headers, name="Share club")
    entries = []
    for index, (start, end) in enumerate((
        ("2026-01-05", "2026-01-10"),
        ("2026-02-02", "2026-02-07"),
        ("2026-03-02", "2026-03-07"),
    )):
        challenge = make_challenge(
            client, headers, str(club["id"]), slug=f"share-season-{index}",
            mode="workouts", target=1, starts=start, ends=end,
        )
        activity = add_activity(database, owner, start=f"{start}T09:00:00Z", duration=1800)
        entries.append((str(challenge["id"]), activity))
        assert join_challenge(client, headers, str(challenge["id"]))["completed"] is True
    evaluate(client, headers, timezone="UTC")
    assert entry(progress(client, headers), "challenge_finish")["can_share"] is True
    assert entry(progress(client, headers), "season_challenge_collection")["can_share"] is True
    # Withdraw one challenge evidence: both its finish poster and the quarter poster stop sharing.
    with database.begin() as db:
        db.execute(text(
            "UPDATE activities SET auto_share_blocked=true WHERE id=:id"
        ), {"id": entries[1][1]})
    data = progress(client, headers)
    assert entry(data, "challenge_finish")["can_share"] is False
    assert entry(data, "season_challenge_collection")["can_share"] is False
    # Public challenges remain shareable individually where their own entry is exact.
    assert entry(data, "challenge_finish")["earned"] is True


def test_weekly_share_requires_exact_public_event_dates_and_public_evidence(
    client, signup, database,
):
    # Two-day milestone: private first day + later public day cannot authorise Tuesday's date.
    owner, headers = signup("weekly-share-active")
    add_activity(database, owner, sport="run", start="2026-10-05T08:00:00Z",
                 source="strava_api", private=True)
    add_activity(database, owner, sport="run", start="2026-10-06T08:00:00Z")
    evaluate(client, headers, timezone="UTC", week_start="2026-10-05")
    data = progress(client, headers)
    assert entry(data, "week_active_2_days")["awarded_on"] == "2026-10-06"
    assert entry(data, "week_active_2_days")["can_share"] is False
    add_activity(database, owner, sport="run", start="2026-10-09T08:00:00Z")
    data = progress(client, headers)
    assert entry(data, "week_active_2_days")["awarded_on"] == "2026-10-06"
    assert entry(data, "week_active_2_days")["can_share"] is False

    public_owner, public_headers = signup("weekly-share-active-public")
    monday_id = add_activity(
        database, public_owner, sport="run", start="2026-10-05T08:00:00Z",
    )
    add_activity(database, public_owner, sport="run", start="2026-10-06T08:00:00Z")
    evaluate(client, public_headers, timezone="UTC", week_start="2026-10-05")
    assert entry(progress(client, public_headers), "week_active_2_days")["can_share"] is True
    with database.begin() as db:
        db.execute(text("UPDATE activities SET auto_share_blocked=true WHERE id=:id"),
                   {"id": monday_id})
    assert entry(progress(client, public_headers), "week_active_2_days")["can_share"] is False
    with database.begin() as db:
        db.execute(text("UPDATE activities SET auto_share_blocked=false WHERE id=:id"),
                   {"id": monday_id})
    assert entry(progress(client, public_headers), "week_active_2_days")["can_share"] is True

    # Planned-days variety: private second sport on Tuesday; a later public
    # unplanned Friday must not authorise Tuesday's poster.
    variety_owner, variety_headers = signup("weekly-share-variety")
    add_plan(database, variety_owner, [
        ("2026-10-05", "running", 1800, "planned"),
        ("2026-10-06", "cycling", 1800, "planned"),
        ("2026-10-09", "swimming", 1800, "planned"),
    ])
    add_activity(database, variety_owner, sport="run", start="2026-10-05T08:00:00Z",
                 duration=1800)
    add_activity(database, variety_owner, sport="bike", start="2026-10-06T08:00:00Z",
                 duration=1800, source="strava_api", private=True)
    evaluate(client, variety_headers, timezone="UTC", week_start="2026-10-05")
    data = progress(client, variety_headers)
    assert entry(data, "week_variety_2_sports")["awarded_on"] == "2026-10-06"
    assert entry(data, "week_variety_2_sports")["can_share"] is False
    add_activity(database, variety_owner, sport="swim", start="2026-10-09T08:00:00Z",
                 duration=1800)
    data = progress(client, variety_headers)
    assert entry(data, "week_variety_2_sports")["awarded_on"] == "2026-10-06"
    assert entry(data, "week_variety_2_sports")["can_share"] is False

    public_variety_owner, public_variety_headers = signup("weekly-share-variety-public")
    add_plan(database, public_variety_owner, [
        ("2026-10-05", "running", 1800, "planned"),
        ("2026-10-06", "cycling", 1800, "planned"),
    ])
    public_run_id = add_activity(
        database, public_variety_owner, sport="run", start="2026-10-05T08:00:00Z",
        duration=1800,
    )
    add_activity(database, public_variety_owner, sport="bike",
                 start="2026-10-06T08:00:00Z", duration=1800)
    evaluate(client, public_variety_headers, timezone="UTC", week_start="2026-10-05")
    data = progress(client, public_variety_headers)
    assert entry(data, "week_variety_2_sports")["can_share"] is True
    with database.begin() as db:
        db.execute(text("UPDATE activities SET auto_share_blocked=true WHERE id=:id"),
                   {"id": public_run_id})
    assert entry(progress(client, public_variety_headers),
                 "week_variety_2_sports")["can_share"] is False

    # First planned: private Tuesday matched event stays local-only after public Friday.
    planned_owner, planned_headers = signup("weekly-share-planned")
    add_plan(database, planned_owner, [("2026-10-06", "running", 1800, "planned")])
    add_activity(database, planned_owner, sport="run", start="2026-10-06T08:00:00Z",
                 duration=1800, source="strava_api", private=True)
    evaluate(client, planned_headers, timezone="UTC", week_start="2026-10-05")
    data = progress(client, planned_headers)
    assert entry(data, "week_first_planned_done")["awarded_on"] == "2026-10-06"
    assert entry(data, "week_first_planned_done")["can_share"] is False
    add_activity(database, planned_owner, sport="run", start="2026-10-09T08:00:00Z",
                 duration=1800)
    assert entry(progress(client, planned_headers),
                 "week_first_planned_done")["can_share"] is False

    public_planned_owner, public_planned_headers = signup("weekly-share-planned-public")
    add_plan(database, public_planned_owner, [("2026-10-06", "running", 1800, "planned")])
    planned_id = add_activity(
        database, public_planned_owner, sport="run", start="2026-10-06T08:00:00Z",
        duration=1800,
    )
    evaluate(client, public_planned_headers, timezone="UTC", week_start="2026-10-05")
    assert entry(progress(client, public_planned_headers),
                 "week_first_planned_done")["can_share"] is True
    with database.begin() as db:
        db.execute(text("UPDATE activities SET auto_share_blocked=true WHERE id=:id"),
                   {"id": planned_id})
    assert entry(progress(client, public_planned_headers),
                 "week_first_planned_done")["can_share"] is False

    # Closed week and streak never present private plan-derived goals as public evidence.
    plan_week_owner, plan_week_headers = signup("weekly-share-plan-week")
    add_plan(database, plan_week_owner, [
        ("2026-10-05", "running", 1800, "planned"),
        ("2026-10-06", "cycling", 1800, "planned"),
    ])
    add_activity(database, plan_week_owner, sport="run", start="2026-10-05T08:00:00Z",
                 duration=1800)
    add_activity(database, plan_week_owner, sport="bike", start="2026-10-06T08:00:00Z",
                 duration=1800)
    evaluate(client, plan_week_headers, timezone="UTC", week_start="2026-10-05")
    data = progress(client, plan_week_headers)
    assert entry(data, "week_goal_met")["earned"] is True
    assert entry(data, "week_goal_met")["can_share"] is False
    assert entry(data, "green_week_90pct")["earned"] is True
    assert entry(data, "green_week_90pct")["can_share"] is False

    streak_owner, streak_headers = signup("weekly-share-streak")
    for offset in range(4):
        monday = date(2026, 9, 7) + timedelta(weeks=offset)
        tuesday = monday + timedelta(days=1)
        add_plan(database, streak_owner, [
            (monday.isoformat(), "running", 1800, "planned"),
            (tuesday.isoformat(), "cycling", 1800, "planned"),
        ])
        add_activity(database, streak_owner, sport="run",
                     start=f"{monday.isoformat()}T08:00:00Z", duration=1800)
        add_activity(database, streak_owner, sport="bike",
                     start=f"{tuesday.isoformat()}T08:00:00Z", duration=1800)
    evaluate(client, streak_headers, timezone="UTC")
    data = progress(client, streak_headers)
    assert entry(data, "four_week_streak")["earned"] is True
    assert entry(data, "four_week_streak")["can_share"] is False

    selected_owner, selected_headers = signup("weekly-share-selected")
    client.put(SETTINGS, headers=selected_headers, json={"weekly_target_days": 2})
    add_activity(database, selected_owner, sport="run", start="2026-10-05T08:00:00Z")
    add_activity(database, selected_owner, sport="run", start="2026-10-06T08:00:00Z")
    evaluate(client, selected_headers, timezone="UTC", week_start="2026-10-05")
    assert entry(progress(client, selected_headers), "week_goal_met")["can_share"] is True
    add_activity(database, selected_owner, sport="run", start="2026-10-09T08:00:00Z",
                 source="strava_api", private=True)
    assert entry(progress(client, selected_headers), "week_goal_met")["can_share"] is False


def test_green_week_capped_points_survive_repeated_evaluate_and_backfill(
    client, signup, database,
):
    owner, headers = signup("green-cap-one")
    add_plan(database, owner, [("2026-10-05", "running", 1800, "planned")])
    add_activity(database, owner, sport="run", start="2026-10-05T08:00:00Z", duration=1800)
    evaluate(client, headers, timezone="UTC", week_start="2026-10-05")
    with database.connect() as db:
        row = db.execute(text("""
            SELECT points, source, occurrence_id FROM user_achievements
            WHERE owner_id=:owner AND achievement_key='green_week_90pct'
        """), {"owner": owner}).one()
    assert row == (1, "live", "green_week_90pct:week:2026-10-05")
    evaluate(client, headers, timezone="UTC", week_start="2026-10-05")
    client.post(f"{ACHIEVEMENTS}/backfill", headers=headers,
                params={"dry_run": False, "timezone": "UTC"})
    with database.connect() as db:
        rows = db.execute(text("""
            SELECT points FROM user_achievements
            WHERE owner_id=:owner AND kind='regular'
              AND occurrence_id LIKE '%:week:2026-10-05'
        """), {"owner": owner}).all()
    assert sum(points for (points,) in rows) <= 3
    with database.connect() as db:
        assert db.scalar(text("""
            SELECT points FROM user_achievements
            WHERE owner_id=:owner AND achievement_key='green_week_90pct'
        """), {"owner": owner}) == 1

    zero_owner, zero_headers = signup("green-cap-zero")
    add_plan(database, zero_owner, [
        ("2026-10-05", "running", 1800, "planned"),
        ("2026-10-06", "cycling", 1800, "planned"),
    ])
    add_activity(database, zero_owner, sport="run", start="2026-10-05T08:00:00Z",
                 duration=1800)
    add_activity(database, zero_owner, sport="bike", start="2026-10-06T08:00:00Z",
                 duration=1800)
    evaluate(client, zero_headers, timezone="UTC", week_start="2026-10-05")
    for _ in range(2):
        evaluate(client, zero_headers, timezone="UTC", week_start="2026-10-05")
        client.post(f"{ACHIEVEMENTS}/backfill", headers=zero_headers,
                    params={"dry_run": False, "timezone": "UTC"})
    with database.connect() as db:
        rows = db.execute(text("""
            SELECT achievement_key, points FROM user_achievements
            WHERE owner_id=:owner AND kind='regular'
              AND occurrence_id LIKE '%:week:2026-10-05'
        """), {"owner": zero_owner}).all()
    by_key = dict((key, points) for key, points in rows)
    assert by_key["green_week_90pct"] == 0
    assert sum(points for points in by_key.values()) == 3


def test_legacy_green_week_combines_with_new_week_rules_within_cap(
    client, signup, database,
):
    owner, headers = signup("green-legacy-combined")
    add_plan(database, owner, [
        ("2026-10-05", "running", 1800, "planned"),
        ("2026-10-06", "cycling", 1800, "planned"),
    ])
    add_activity(database, owner, sport="run", start="2026-10-05T08:00:00Z",
                 duration=1800)
    add_activity(database, owner, sport="bike", start="2026-10-06T08:00:00Z",
                 duration=1800)
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO user_achievements
                (owner_id, achievement_key, category, awarded_on, details)
            VALUES (:owner, 'green_week_90pct', 'smart_discipline',
                    '2026-10-11', '{}'::jsonb)
        """), {"owner": owner})
    evaluate(client, headers, timezone="UTC", week_start="2026-10-05")
    client.post(f"{ACHIEVEMENTS}/backfill", headers=headers,
                params={"dry_run": False, "timezone": "UTC"})
    with database.connect() as db:
        rows = db.execute(text("""
            SELECT achievement_key, points, occurrence_id, source
            FROM user_achievements
            WHERE owner_id=:owner AND kind='regular'
              AND occurrence_id LIKE '%:week:2026-10-05'
        """), {"owner": owner}).all()
    assert sum(points for _key, points, _occ, _source in rows) <= 3
    assert sum(points for _key, points, _occ, _source in rows) == 3
    green = [row for row in rows if row[0] == "green_week_90pct"]
    assert len(green) == 1
    assert green[0][1] == 2 and green[0][3] == "legacy"

    # A legacy row appearing after already capped live rows never steals points.
    late_owner, late_headers = signup("green-legacy-late")
    add_plan(database, late_owner, [
        ("2026-10-05", "running", 1800, "planned"),
        ("2026-10-06", "cycling", 1800, "planned"),
    ])
    add_activity(database, late_owner, sport="run", start="2026-10-05T08:00:00Z",
                 duration=1800)
    add_activity(database, late_owner, sport="bike", start="2026-10-06T08:00:00Z",
                 duration=1800)
    evaluate(client, late_headers, timezone="UTC", week_start="2026-10-05")
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO user_achievements
                (owner_id, achievement_key, category, awarded_on, details)
            VALUES (:owner, 'green_week_90pct', 'smart_discipline',
                    '2026-12-30', '{"week_start": "2026-10-05"}'::jsonb)
        """), {"owner": late_owner})
    evaluate(client, late_headers, timezone="UTC", week_start="2026-10-05")
    client.post(f"{ACHIEVEMENTS}/backfill", headers=late_headers,
                params={"dry_run": False, "timezone": "UTC"})
    with database.connect() as db:
        late_rows = db.execute(text("""
            SELECT achievement_key, points, occurrence_id, source
            FROM user_achievements
            WHERE owner_id=:owner AND kind='regular'
              AND occurrence_id LIKE '%:week:2026-10-05'
        """), {"owner": late_owner}).all()
    assert sum(points for _key, points, _occ, _source in late_rows) == 3
    live_green = [
        row for row in late_rows
        if row[0] == "green_week_90pct" and row[3] == "live"
    ]
    assert len(live_green) == 1 and live_green[0][1] == 0


def test_live_notifications_group_one_import_and_historic_backfill_is_silent(
    client, signup, database,
):
    owner, headers = signup("notify-live")
    with Session(database) as db, db.begin():
        activity = db.execute(text("""
            INSERT INTO activities (owner_id, sport, start_at, duration_sec, distance_m)
            VALUES (:owner, 'run', now() - interval '1 hour', 3000, 10000)
            RETURNING id
        """), {"owner": owner}).scalar_one()
        achievements_engine.evaluate_ingestion(db, UUID(owner), activity_ids=[activity])
    data = progress(client, headers)
    assert len(data["unread_notifications"]) == 1
    moment = data["unread_notifications"][0]
    keys = {item["key"] for item in moment["payload"]["awards"]}
    assert {"run5000", "run10000", "days1"} <= keys
    # Retry of the same import adds no new award or notification.
    with Session(database) as db, db.begin():
        again = achievements_engine.evaluate_ingestion(db, UUID(owner), activity_ids=[activity])
        assert again == []
    assert len(progress(client, headers)["unread_notifications"]) == 1
    notif_id = moment["id"]
    assert client.post(f"{ACHIEVEMENTS}/notifications/{notif_id}/read",
                       headers=headers).json() == {"read": True}
    assert progress(client, headers)["unread_notifications"] == []
    # Historical import is awarded with its old date but never floods notifications.
    old_owner, old_headers = signup("notify-historic")
    with Session(database) as db, db.begin():
        old_activity = db.execute(text("""
            INSERT INTO activities (owner_id, sport, start_at, duration_sec, distance_m)
            VALUES (:owner, 'bike', '2020-05-01T09:00:00Z', 3600, 100000)
            RETURNING id
        """), {"owner": old_owner}).scalar_one()
        old_new = achievements_engine.evaluate_ingestion(
            db, UUID(old_owner), activity_ids=[old_activity],
        )
        assert any(item["achievement_key"] == "first_century_ride" for item in old_new)
    old_data = progress(client, old_headers)
    assert old_data["unread_notifications"] == []
    assert entry(old_data, "first_century_ride")["awarded_on"] == "2020-05-01"


def test_telegram_is_opt_in_preview_only_and_settings_are_validated(client, signup):
    _owner, headers = signup("settings-telegram")
    assert client.put(SETTINGS, headers=headers,
                      json={"weekly_target_days": 1}).status_code == 422
    updated = client.put(SETTINGS, headers=headers, json={
        "weekly_target_days": 4, "telegram_opt_in": True, "in_app_enabled": True,
    })
    assert updated.status_code == 200
    assert updated.json()["weekly_target_days"] == 4
    preview = client.get(f"{ACHIEVEMENTS}/telegram-preview", headers=headers,
                         params={"timezone": "UTC"})
    assert preview.status_code == 200
    body = preview.json()
    assert body["opt_in"] is True
    assert body["sent"] is False
    assert body["delivery"] == "disabled"
    assert "Endurance Hunters" in body["preview"]
    test = client.post(f"{ACHIEVEMENTS}/telegram-test", headers=headers,
                       params={"timezone": "UTC"})
    assert test.json()["sent"] is False
    assert test.json()["preview"] == body["preview"]


def test_legacy_challenge_mapping_stays_stable_after_second_completion(
    client, signup, database,
):
    owner, headers = signup("legacy-challenge-stable")
    club = make_club(client, headers, name="Stable club")
    first = make_challenge(
        client, headers, str(club["id"]), slug="stable-first",
        mode="workouts", target=1, starts="2026-01-05", ends="2026-01-10",
    )
    add_activity(database, owner, start="2026-01-05T09:00:00Z", duration=1800)
    assert join_challenge(client, headers, str(first["id"]))["completed"] is True
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO user_achievements
                (owner_id, achievement_key, category, awarded_on, details)
            VALUES (:owner, 'challenge_finisher', 'competition',
                    '2026-12-30', '{"legacy": true}'::jsonb)
        """), {"owner": owner})
    first_eval = evaluate(client, headers, timezone="UTC")
    assert any(item["achievement_key"] == "challenge_finish" for item in first_eval) is False
    with database.connect() as db:
        row = db.execute(text("""
            SELECT occurrence_id, points, kind, awarded_on, details
            FROM user_achievements
            WHERE owner_id=:owner AND achievement_key='challenge_finisher'
        """), {"owner": owner}).one()
    assert row[0].startswith("challenge_finish:entry:")
    first_entry_id = row[0].removeprefix("challenge_finish:entry:")
    assert row[1] == 2 and row[2] == "seasonal"
    assert str(row[3]) == "2026-01-10"
    assert row[4]["historical_day"] is True

    second = make_challenge(
        client, headers, str(club["id"]), slug="stable-second",
        mode="workouts", target=1, starts="2026-02-02", ends="2026-02-07",
    )
    add_activity(database, owner, start="2026-02-02T09:00:00Z", duration=1800)
    assert join_challenge(client, headers, str(second["id"]))["completed"] is True
    for _ in range(2):
        evaluate(client, headers, timezone="UTC")
        client.post(f"{ACHIEVEMENTS}/backfill", headers=headers,
                    params={"dry_run": False, "timezone": "UTC"})
    with database.connect() as db:
        rows = db.execute(text("""
            SELECT occurrence_id, achievement_key, points, awarded_on
            FROM user_achievements
            WHERE owner_id=:owner
              AND (occurrence_id LIKE 'challenge_finish:entry:%'
                   OR achievement_key='challenge_finisher')
            ORDER BY awarded_on
        """), {"owner": owner}).all()
    assert [row[0] for row in rows][:2] == [
        f"challenge_finish:entry:{first_entry_id}",
        rows[1][0],
    ]
    assert rows[0][0] == f"challenge_finish:entry:{first_entry_id}"
    assert rows[0][1] == "challenge_finisher"
    assert rows[0][2] == 2 and str(rows[0][3]) == "2026-01-10"
    assert rows[1][1] == "challenge_finish"
    assert rows[1][2] == 2 and str(rows[1][3]) == "2026-02-07"
    assert len(rows) == 2
    data = progress(client, headers)
    assert entry(data, "challenge_finish")["occurrences"] == 2
    with database.connect() as db:
        assert db.scalar(text("""
            SELECT sum(points) FROM user_achievements
            WHERE owner_id=:owner AND occurrence_id LIKE 'challenge_finish:entry:%'
        """), {"owner": owner}) == 4


def test_batch_import_groups_one_live_moment_and_retry_skips_lifetimes(
    client, signup, database,
):
    from endurance_api.services.intervals_bridge import import_activities

    owner, headers = signup("batch-import")
    start = datetime.now(UTC) - timedelta(hours=2)
    items = [
        {
            "id": "batch-1", "type": "Run", "distance": 5000,
            "elapsed_time": 1800, "moving_time": 1800,
            "start_date": (start + timedelta(minutes=1)).isoformat(),
            "source": "OTHER", "private": False,
        },
        {
            "id": "batch-2", "type": "Run", "distance": 10000,
            "elapsed_time": 3600, "moving_time": 3600,
            "start_date": (start + timedelta(hours=1)).isoformat(),
            "source": "OTHER", "private": False,
        },
    ]
    with Session(database) as db, db.begin():
        result = import_activities(db, UUID(owner), "batch-athlete", items)
        assert result.imported == 2
    data = progress(client, headers)
    assert len(data["unread_notifications"]) == 1
    assert {item["key"] for item in data["unread_notifications"][0]["payload"]["awards"]} >= {
        "run5000", "run10000", "days1",
    }
    with Session(database) as db, db.begin():
        retried = import_activities(db, UUID(owner), "batch-athlete", items)
        assert retried.existing == 2 and retried.imported == 0
    with database.connect() as db:
        assert db.scalar(text("""
            SELECT count(*) FROM achievement_notifications WHERE owner_id=:owner
        """), {"owner": owner}) == 1
        assert db.scalar(text("""
            SELECT count(*) FROM user_achievements
            WHERE owner_id=:owner AND occurrence_id LIKE :pattern
        """), {"owner": owner, "pattern": "%:lifetime"}) >= 3
    # Once lifetime awards exist, a later retry never rewrites points or dates.
    before = progress(client, headers)["points_total"]
    for _ in range(2):
        with Session(database) as db, db.begin():
            achievements_engine.evaluate_ingestion(db, UUID(owner))
    assert progress(client, headers)["points_total"] == before


def test_concurrent_evaluation_keeps_awards_and_notifications_idempotent(
    client, signup, database,
):
    owner, headers = signup("concurrent-eval")
    add_activity(database, owner, start="2026-04-01T08:00:00Z", distance=10000)

    def run() -> None:
        with Session(database) as db, db.begin():
            achievements_engine.evaluate(
                db, UUID(owner), timezone_name="UTC", week_start=date(2026, 4, 1),
            )

    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda _: run(), range(2)))
    with database.connect() as db:
        rows = db.execute(text("""
            SELECT occurrence_id, count(*) FROM user_achievements
            WHERE owner_id=:owner AND occurrence_id IS NOT NULL
            GROUP BY occurrence_id HAVING count(*) > 1
        """), {"owner": owner}).all()
        assert rows == []
    data = progress(client, headers)
    assert entry(data, "run10000")["occurrences"] == 1
