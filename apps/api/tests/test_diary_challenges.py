"""Local diary goals on the disposable PostgreSQL instance."""

from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import create_engine, text
from test_migration_0005 import run_alembic
from test_social_challenges_achievements import (
    API,
    CHALLENGES,
    CLUBS,
    KIRITIMATI,
    add_activity,
    join_challenge,
    make_challenge,
    make_club,
)


def goal(**fields):
    today = datetime.now(UTC).date()
    return {
        "name": "My goal", "mode": "workouts", "scope": "personal", "scoring": "individual",
        "timezone": "UTC", "target_value": 2, "starts_on": str(today - timedelta(days=2)),
        "ends_on": str(today + timedelta(days=2)), **fields,
    }


def create(client, headers, **fields):
    response = client.post(CHALLENGES, headers=headers, json=goal(**fields))
    assert response.status_code == 201, response.text
    return response.json()


def test_private_goal_becomes_group_with_fresh_eligible_scores(client, signup, database):
    owner, me = signup("diary-private")
    other, them = signup("diary-guest")
    item = create(client, me)
    assert UUID(item["id"]).version == 4 and item["club_id"] is None
    assert item["joined"] and item["owner"] and item["participant_count"] == 1
    assert client.get(CHALLENGES, headers=me).json() == [item]
    assert client.get(CHALLENGES, headers=them).json() == []
    path = f"{CHALLENGES}/{item['id']}"
    public = f"{API}/c/{item['slug']}"
    assert client.get(public).status_code == 404
    assert client.get(path, headers=them).status_code == 404
    for action, data in [("join", {}), ("invite", {"scoring": "team"}), ("mark", {"value": 1})]:
        assert client.post(f"{path}/{action}", headers=them, json=data).status_code == 404
    now = datetime.now(UTC)
    start = (now - timedelta(hours=1)).isoformat()
    add_activity(database, owner, start=start, source="strava_api", private=True)
    ride = add_activity(database, owner, sport="bike", start=start)
    add_activity(database, owner, start=start, merged_into=ride)
    add_activity(database, owner, start=(now + timedelta(hours=1)).isoformat())
    detail = client.get(path, headers=me).json()
    assert detail["challenge"]["progress_value"] == detail["entry"]["progress_value"] == 2
    assert detail["leaderboard"] == [] and detail["challenge"]["rank"] is None
    invited = client.post(f"{path}/invite", headers=me, json={"scoring": "individual"})
    assert invited.status_code == 200 and invited.json()["scope"] == "group"
    assert invited.json()["progress_value"] == 1
    assert client.get(public).status_code == 404
    preview = client.get(path, headers=them).json()
    assert not preview["leaderboard"] and preview["entry"] is None
    assert preview["challenge"]["progress_value"] is preview["challenge"]["my_value"] is None
    assert not preview["challenge"]["joined"] and not preview["challenge"]["owner"]
    assert client.get(CHALLENGES, headers=them).json() == []
    join_challenge(client, them, item["id"])
    add_activity(database, other, start=start)
    add_activity(database, other, start=start)
    detail = client.get(path, headers=me).json()
    assert detail["entry"]["athlete_id"] == owner
    assert detail["challenge"]["rank"] == 2 and detail["participant_count"] == 2
    assert [e["progress_value"] for e in detail["leaderboard"]] == [2, 1]
    assert len({e["athlete"] for e in detail["leaderboard"]}) == 2
    assert other not in str(detail)
    add_activity(database, owner, start=start, merged_into=ride, source="strava_api", private=True)
    assert client.get(CHALLENGES, headers=me).json()[0]["my_value"] == 0


def test_habit_team_marks_are_per_member_per_local_day(client, signup, database):
    _, me = signup("habit-owner")
    _, them = signup("habit-friend")
    today = datetime.now(ZoneInfo(KIRITIMATI)).date()
    item = create(client, me, mode="habit", timezone=KIRITIMATI, scope="group", scoring="team",
                  starts_on=str(today), ends_on=str(today))
    path = f"{CHALLENGES}/{item['id']}"
    mark = f"{path}/mark"
    assert client.post(mark, headers=them, json={"value": 1}).status_code == 404
    assert client.post(mark, headers=me, json={"value": 0}).status_code == 422
    join_challenge(client, them, item["id"])
    for actor in (me, me, them):
        result = client.post(mark, headers=actor, json={"value": 1}).json()
        assert result["marked_today"] and result["today_value"] == result["my_value"] == 1
    with database.connect() as db:
        assert db.execute(text("SELECT day FROM challenge_marks WHERE challenge_id=:id"),
                          {"id": item["id"]}).scalars().all() == [today, today]
    detail = client.get(path, headers=me).json()
    assert detail["leaderboard"] == [] and detail["challenge"]["rank"] is None
    assert detail["challenge"]["progress_value"] == 2
    result = client.post(mark, headers=me, json={"value": None}).json()
    assert not result["marked_today"] and result["today_value"] is None
    assert result["my_value"] == 0 and result["progress_value"] == 1
    assert not client.get(path, headers=me).json()["entry"]["completed"]


def test_team_total_does_not_complete_another_members_entry(client, signup):
    _, owner = signup("team-total-owner")
    member_id, member = signup("team-total-member")
    item = create(client, owner, mode="habit", scope="group", scoring="team", target_value=1)
    path = f"{CHALLENGES}/{item['id']}"
    join_challenge(client, member, item["id"])
    assert client.post(f"{path}/mark", headers=owner, json={"value": 1}).status_code == 200

    detail = client.get(path, headers=member).json()
    assert detail["challenge"]["progress_value"] == 1
    assert detail["challenge"]["my_value"] == 0
    entry = detail["entry"]
    assert entry["athlete_id"] == member_id
    assert entry["progress_value"] == 0
    assert entry["completed"] is False
    assert entry == client.post(f"{path}/recompute", headers=member).json()


def test_wellness_priority_manual_override_and_private_daily_totals(client, signup, database):
    owner, me = signup("diary-sleep")
    _, them = signup("diary-sleep-friend")
    today = datetime.now(UTC).date()
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO device_source_priorities (owner_id, provider, position)
            VALUES (:owner,'watch',0)
        """), {"owner": owner})
        db.execute(text("""
            INSERT INTO daily_wellness_logs
                (owner_id,local_date,metric,provider,value,unit,origin)
            VALUES
                (:owner,:day,'steps','watch',7901,'count','timeseries'),
                (:owner,:day,'steps','phone',9025,'count','timeseries'),
                (:owner,:day - 1,'steps','phone',8888,'count','timeseries'),
                (:owner,:day + 1,'steps','phone',9999,'count','timeseries'),
                (:owner,:day,'sleep_duration_minutes','watch',473,'minutes','sleep_summary'),
                (:owner,:day,'sleep_duration_minutes','phone',361,'minutes','sleep_summary')
        """), {"owner": owner, "day": today})
    steps = create(client, me, mode="steps")
    assert steps["my_value"] == 7901 + 8888 and not steps["marked_today"]
    for mode, threshold, raw, new in [("sleep", 420, 473, 399), ("step_days", 8000, 7901, 8050)]:
        item = create(client, me, mode=mode, scope="group", daily_target=threshold)
        assert item["progress_value"] == 1 and item["today_value"] == raw
        path = f"{CHALLENGES}/{item['id']}"
        join_challenge(client, them, item["id"])
        detail = client.get(path, headers=them).json()
        assert detail["leaderboard"][0]["progress_value"] == 1
        assert detail["challenge"]["today_value"] is None
        assert set(detail["leaderboard"][0]) == {"athlete", "progress_value", "completed"}
        assert detail["entry"]["progress_value"] == 0
        changed = client.post(f"{path}/mark", headers=me, json={"value": new}).json()
        assert changed["my_value"] == (0 if mode == "sleep" else 2)
        assert changed["today_value"] == new and changed["marked_today"]
        cleared = client.post(f"{path}/mark", headers=me, json={"value": None}).json()
        assert cleared["today_value"] == raw and cleared["my_value"] == 1


def test_club_discovery_and_restrictions(client, signup):
    _, me = signup("diary-club")
    _, them = signup("diary-member")
    club = make_club(client, me, name="Diary club", timezone=KIRITIMATI)
    club_id = str(club["id"])
    assert client.post(f"{CLUBS}/{club_id}/join", headers=them).status_code == 201
    assert client.get(CLUBS, headers=me).json()[0]["owner"]
    assert not client.get(CLUBS, headers=them).json()[0]["owner"]
    fields = {"scope": "club", "club_id": club_id}
    assert client.post(CHALLENGES, headers=them, json=goal(**fields)).status_code == 403
    item = create(client, me, **fields)
    assert item["joined"] and item["owner"]
    assert client.get(f"{API}/c/{item['slug']}").status_code == 200
    legacy = make_challenge(client, me, club_id, slug="diary-old", mode="moving_time",
                            target=10, starts="2020-01-01", ends="2020-01-02")
    assert client.get(f"{API}/c/{legacy['slug']}").status_code == 200
    available = client.get(CHALLENGES, headers=them).json()
    assert len(available) == 1 and available[0]["id"] == item["id"]
    assert not available[0]["joined"] and available[0]["progress_value"] is None
    join_challenge(client, them, str(legacy["id"]))
    history = client.get(CHALLENGES, headers=them).json()
    assert any(row["id"] == legacy["id"] and row["timezone"] == KIRITIMATI for row in history)
    for invalid in [
        {**fields, "mode": "sleep", "daily_target": 480},
        {**fields, "scoring": "team", "reward_type": "certificate"},
        {"scope": "club"}, {"club_id": club_id}, {"scoring": "team"},
        {"scope": "group", "scoring": "team", "mode": "plan_adherence"},
        {"mode": "step_days"}, {"mode": "sleep", "daily_target": 1500},
        {"timezone": "not/a-zone"},
    ]:
        assert client.post(CHALLENGES, headers=me, json=goal(**invalid)).status_code == 422
    old_path = f"{CLUBS}/{club_id}/challenges"
    assert client.post(old_path, headers=me, json=goal(mode="habit")).status_code == 422


def test_elapsed_goal_and_local_date_sport_filter(client, signup, database):
    owner, me = signup("diary-midnight")
    fields = {"starts_on": "2024-01-01", "ends_on": "2024-01-01", "timezone": KIRITIMATI}
    goal_id = create(client, me, mode="steps", **fields)["id"]
    mark = f"{CHALLENGES}/{goal_id}/mark"
    assert client.post(mark, headers=me, json={"value": 2000}).status_code == 422
    add_activity(database, owner, start="2023-12-31T09:59:59Z")
    add_activity(database, owner, start="2023-12-31T10:00:00Z")
    add_activity(database, owner, start="2023-12-31T11:00:00Z", sport="bike")
    add_activity(database, owner, start="2024-01-01T10:00:00Z")
    item = create(client, me, sport_filter="running", **fields)
    assert item["progress_value"] == 1


@pytest.mark.parametrize(("mode", "outdoor", "total"), [
    ("moving_time", 600, 1100),
    ("normalized_load", 11.5, 21.08),
])
def test_indoor_filter_for_time_and_load(client, signup, database, mode, outdoor, total):
    owner, me = signup(f"diary-indoor-{mode}")
    filtered = create(client, me, mode=mode, indoor_allowed=False)
    mixed = create(client, me, mode=mode, indoor_allowed=True)
    start = (datetime.now(UTC) - timedelta(hours=2)).isoformat()
    add_activity(database, owner, start=start, moving_time=500)
    path = f"{CHALLENGES}/{filtered['id']}"
    assert client.get(path, headers=me).json()["challenge"]["my_value"] == 0

    # GPS in a merged recording qualifies the run exactly once.
    later = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    run = add_activity(database, owner, start=later, moving_time=600)
    add_activity(database, owner, start=later, merged_into=run, gps=[(52.1, 4.3)])
    values = {item["id"]: item["my_value"] for item in client.get(CHALLENGES, headers=me).json()}
    assert values == {filtered["id"]: outdoor, mixed["id"]: total}


def test_public_projections_exclude_private_finishes(client, signup, database):
    owner, me = signup("diary-showcase")
    coach, _ = signup("diary-goals-showcase-coach")
    for scope in ("personal", "group"):
        item = create(client, me, mode="habit", target_value=1, scope=scope)
        path = f"{CHALLENGES}/{item['id']}/mark"
        assert client.post(path, headers=me, json={"value": 1}).json()["my_value"] == 1
    assert client.post(f"{API}/achievements/evaluate", headers=me).status_code == 200
    catalog = client.get(f"{API}/achievements", headers=me).json()["catalog"]
    assert not next(c for c in catalog if c["key"] == "challenge_finisher")["can_share"]
    assert client.put(f"{API}/athletes/{owner}/coaches/{coach}", headers=me, json={
        "role": "head", "can_read_health": False,
    }).status_code == 200
    path = f"{API}/coaches/{coach}/showcase"
    assert client.post(f"{path}-entries", headers=me, json={
        "headline": "Finishes", "metric_label": "challenge_completions",
        "anonymized": True, "consent_showcase": True,
    }).status_code == 201
    assert client.get(path).json()["cases"][0]["metric_value"] == 0
    club = make_club(client, me, name="Public finishes")
    start = (datetime.now(UTC) - timedelta(hours=1)).isoformat()
    ride = add_activity(database, owner, start=start)
    item = create(client, me, scope="club", club_id=club["id"], target_value=1)
    assert client.get(path).json()["cases"][0]["metric_value"] == 1
    add_activity(database, owner, start=start, merged_into=ride, source="strava_api", private=True)
    assert client.get(path).json()["cases"][0]["metric_value"] == 0
    public = client.get(f"{API}/c/{item['slug']}").json()
    assert public["leaderboard"][0]["progress_value"] == 0


def test_0050_and_0051_preserve_existing_club_goal_entry_and_prize(database):
    name = "eh_mig50_" + uuid4().hex[:12]
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    engine = create_engine(database.url.set(database=name), hide_parameters=True)
    url = engine.url.render_as_string(hide_password=False)
    with admin.connect() as db:
        db.execute(text(f'CREATE DATABASE "{name}"'))
    try:
        run_alembic(url, "upgrade", "0049")
        with engine.begin() as db:
            db.execute(text("""
                WITH athlete AS (
                    INSERT INTO users (email,password_hash)
                    VALUES ('mig50@example.org','stub') RETURNING id
                ), club AS (
                    INSERT INTO clubs (owner_id,slug,name,timezone)
                    SELECT id,'before','Before','Europe/Amsterdam' FROM athlete
                    RETURNING id,owner_id
                )
                INSERT INTO challenges
                    (owner_id,club_id,slug,name,mode,target_value,starts_on,ends_on,reward_type)
                SELECT owner_id,id,'old-goal','Goal','moving_time',900,
                       '2024-02-01','2024-02-29','certificate' FROM club
            """))
        run_alembic(url, "upgrade", "0050")
        with engine.begin() as db:
            assert db.execute(text("""
                SELECT scope,scoring,timezone,slug,reward_type FROM challenges
            """)).one() == ("club", "individual", "Europe/Amsterdam", "old-goal", "certificate")
            db.execute(text("""
                INSERT INTO challenge_entries(owner_id, challenge_id, athlete_id, progress_value)
                SELECT owner_id, id, owner_id, 300 FROM challenges
            """))
        run_alembic(url, "upgrade", "0051")
        with engine.begin() as db:
            entry = db.execute(text("SELECT nickname, progress_value FROM challenge_entries")).one()
            assert entry == (None, 300)
            db.execute(text("UPDATE challenge_entries SET nickname='Fox'"))
        run_alembic(url, "downgrade", "0050")
        with engine.connect() as db:
            row = db.execute(text("SELECT * FROM challenge_entries")).mappings().one()
            assert "nickname" not in row and row["progress_value"] == 300
        run_alembic(url, "downgrade", "0049")
        with engine.connect() as db:
            assert db.scalar(text("SELECT slug FROM challenges")) == "old-goal"
    finally:
        engine.dispose()
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE "{name}"'))
        admin.dispose()
