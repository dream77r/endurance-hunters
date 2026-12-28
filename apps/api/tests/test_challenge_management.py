"""Private per-day contributions and owner controls, on disposable PostgreSQL."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Event

import pytest
from sqlalchemy import event, text
from test_diary_challenges import create
from test_social_challenges_achievements import (
    API,
    CHALLENGES,
    KIRITIMATI,
    add_activity,
    add_plan,
    join_challenge,
    make_challenge,
    make_club,
)


def contributions(client, path, headers, day):
    response = client.get(f"{path}/contributions", headers=headers, params={"day": str(day)})
    assert response.status_code == 200, response.text
    data = response.json()
    assert set(data) == {"day", "rows"} and data["day"] == str(day)
    return data["rows"]


def test_group_contributions_and_nicknames_are_member_only(client, signup):
    owner, me = signup("table-owner")
    _, them = signup("table-friend")
    today = datetime.now(UTC).date()
    item = create(client, me, mode="habit")
    path = f"{CHALLENGES}/{item['id']}"
    table = f"{path}/contributions?day={today}"
    nickname = f"{path}/nickname"
    assert client.get(table, headers=me).status_code == 404
    assert client.post(f"{path}/invite", headers=me, json={"scoring": "team"}).is_success
    assert client.get(table).status_code == 401
    assert client.get(table, headers=them).status_code == 404
    assert client.patch(nickname, headers=them, json={"nickname": "A"}).status_code == 404
    assert client.get(f"{path}/contributions", headers=me).status_code == 422
    assert client.get(f"{path}/contributions?day=2000-01-01", headers=me).status_code == 422
    assert client.get(table + "T00:00:00", headers=me).status_code == 422
    assert len(contributions(client, path, me, today)) == 1
    join_challenge(client, them, item["id"])
    for invalid in (
        {}, {"nickname": "а" * 33}, {"nickname": "Bob", "athlete_id": owner},
        {"nickname": "  "}, {"nickname": "a\x00b"},
    ):
        assert client.patch(nickname, headers=them, json=invalid).status_code == 422
    assert client.patch(nickname, headers=them, json={"nickname": "  Лис  "}).is_success
    assert client.post(f"{path}/mark", headers=them, json={"value": 1}).is_success
    rows = contributions(client, path, me, today)
    assert rows[0] == {
        "number": 1, "nickname": None, "me": True, "day_value": None,
        "total_value": 0, "manual": False, "has_manual": False,
    }
    assert rows[1]["number"] == 2 and not rows[1]["me"] and rows[1]["nickname"] == "Лис"
    assert rows[1]["day_value"] == rows[1]["total_value"] == 1
    assert "Лис" not in client.get(path, headers=me).text
    other = create(client, them, scope="group")
    assert contributions(client, f"{CHALLENGES}/{other['id']}", them, today)[0]["nickname"] is None
    assert client.patch(nickname, headers=them, json={"nickname": None}).is_success
    yesterday = contributions(client, path, them, today - timedelta(days=1))
    assert yesterday[1]["me"] and yesterday[1]["nickname"] is None
    assert yesterday[1]["number"] == 2 and yesterday[1]["day_value"] is None


def test_patch_and_delete_preserve_diary(client, signup, database):
    owner, me = signup("edit-owner")
    _, them = signup("edit-other")
    today = datetime.now(UTC).date()
    activity = add_activity(database, owner, start=f"{today}T00:00:00Z")
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO daily_wellness_logs
                (owner_id,local_date,metric,provider,value,unit,origin)
            VALUES (:owner,:today,'steps','watch',1234,'count','timeseries')
        """), {"owner": owner, "today": today})
    item = create(client, me, mode="step_days", daily_target=5000)
    path = f"{CHALLENGES}/{item['id']}"
    detail = client.get(path, headers=me).json()["challenge"]
    assert detail["can_edit_rules"] and detail["can_delete"]
    assert client.patch(path, headers=them, json={"name": "Bad"}).status_code == 404
    assert client.delete(path, headers=them).status_code == 404
    for invalid in [
        {"scope": "group"}, {"target_value": 0}, {"name": "   "}, {"name": "a" * 121},
        {"name": None}, {"name": "a\x00b"}, {"daily_target": None}, {"starts_on": None},
        {"target_value": None}, {"starts_on": f"{today}T00:00:00"},
        {"ends_on": "2000-01-01"}, {"starts_on": "2099-01-01"}, {"daily_target": -1},
    ]:
        assert client.patch(path, headers=me, json=invalid).status_code == 422, invalid
    changes = {"target_value": 1, "daily_target": 1000, "starts_on": str(today),
               "ends_on": str(today)}
    assert client.patch(path, headers=me, json={**changes, "name": "  Go  "}).is_success
    detail = client.get(path, headers=me).json()
    assert detail["challenge"]["name"] == "Go" and detail["entry"]["completed"]
    assert all(detail["challenge"][k] == v for k, v in changes.items())
    assert client.post(f"{path}/mark", headers=me, json={"value": 500}).is_success
    assert client.post(f"{path}/invite", headers=me, json={"scoring": "individual"}).is_success
    join_challenge(client, them, item["id"])
    assert client.patch(path, headers=them, json={"name": "Bad"}).status_code == 403
    assert client.delete(path, headers=them).status_code == 403
    assert client.patch(path, headers=me, json={"target_value": 2}).status_code == 409
    assert client.patch(path, headers=me, json={"daily_target": 5000}).status_code == 409
    assert client.patch(path, headers=me, json={**changes, "name": "Again"}).is_success
    detail = client.get(path, headers=them).json()["challenge"]
    assert detail["name"] == "Again" and not detail["can_edit_rules"] and not detail["can_delete"]
    assert client.delete(path, headers=me).is_success
    assert client.get(path, headers=me).status_code == 404
    assert client.post(f"{path}/join", headers=them, json={}).status_code == 404
    with database.connect() as db:
        for table in ("challenge_entries", "challenge_marks"):
            assert not db.scalar(text(f"SELECT 1 FROM {table} WHERE challenge_id=:id"),
                                 {"id": item["id"]})
        assert db.scalar(text("SELECT 1 FROM activities WHERE id=:id"), {"id": activity})
        assert db.scalar(text("SELECT value FROM daily_wellness_logs WHERE owner_id=:owner"),
                         {"owner": owner}) == 1234
    solo = create(client, me, mode="steps")
    solo_path = f"{CHALLENGES}/{solo['id']}"
    assert client.patch(solo_path, headers=me, json={"daily_target": 5}).status_code == 422
    assert client.delete(solo_path, headers=me).is_success
    assert client.get(solo_path, headers=me).status_code == 404


def test_challenge_timezone_defaults_from_profile_and_edits_until_joined(client, signup):
    _, me = signup("tz-goal-owner")
    _, them = signup("tz-goal-friend")
    assert client.patch(f"{API}/profile", headers=me, json={"timezone": "Europe/Moscow"}).is_success
    today = datetime.now(UTC).date()
    created = client.post(
        CHALLENGES,
        headers=me,
        json={
            "name": "Morning steps",
            "mode": "steps",
            "scope": "group",
            "scoring": "team",
            "target_value": 100000,
            "starts_on": str(today),
            "ends_on": str(today + timedelta(days=6)),
        },
    )
    assert created.status_code == 201, created.text
    goal = created.json()
    assert goal["timezone"] == "Europe/Moscow"

    path = f"{CHALLENGES}/{goal['id']}"
    for bad in ("Mars/Phobos", "", None):
        assert client.patch(path, headers=me, json={"timezone": bad}).status_code == 422
    assert client.patch(path, headers=me, json={"timezone": "Europe/Amsterdam"}).is_success
    assert client.get(path, headers=me).json()["challenge"]["timezone"] == "Europe/Amsterdam"

    join_challenge(client, them, goal["id"])
    assert client.patch(path, headers=me, json={"timezone": "UTC"}).status_code == 409
    same_tz = {"timezone": "Europe/Amsterdam", "name": "Renamed"}
    assert client.patch(path, headers=me, json=same_tz).is_success
    assert client.get(path, headers=me).json()["challenge"]["name"] == "Renamed"


def test_club_single_non_owner_and_awarded_owner(client, signup, database):
    owner, me = signup("rules-club")
    _, them = signup("rules-entrant")
    club_id = str(make_club(client, me, name="Rules Club")["id"])
    legacy = make_challenge(client, me, club_id, mode="workouts", slug="old-rules", target=1)
    path = f"{CHALLENGES}/{legacy['id']}"
    assert client.patch(path, headers=me, json={"target_value": 2}).is_success
    join_challenge(client, them, str(legacy["id"]))
    detail = client.get(path, headers=me).json()["challenge"]
    assert not detail["can_edit_rules"] and detail["can_delete"]
    assert client.patch(path, headers=me, json={"target_value": 1}).status_code == 409
    table = f"{path}/contributions?day=2026-12-01"
    assert client.get(table, headers=me).status_code == 404
    assert client.patch(f"{path}/nickname", headers=them, json={"nickname": "Runner"}).is_success
    assert client.get(table, headers=them).json()["rows"][0]["nickname"] == "Runner"
    public = f"{API}/c/{legacy['slug']}"
    assert "Runner" not in client.get(public).text
    assert client.delete(path, headers=me).is_success
    assert client.get(public).status_code == 404

    add_activity(database, owner, start=(datetime.now(UTC) - timedelta(hours=1)).isoformat())
    for reward in ("certificate", "promo_code"):
        goal = create(client, me, scope="club", club_id=club_id, reward_type=reward,
                      reward_code_template="Winner-{athlete}", target_value=1)
        award = join_challenge(client, me, goal["id"], consent=True)
        assert award["unlocked_promo_code"] or award["unlocked_certificate_id"]
        join_challenge(client, me, goal["id"], consent=False)
        path = f"{CHALLENGES}/{goal['id']}"
        detail = client.get(path, headers=me).json()["challenge"]
        assert not detail["can_edit_rules"] and not detail["can_delete"]
        assert client.patch(path, headers=me, json={"target_value": 2}).status_code == 409
        assert client.patch(path, headers=me, json={"name": "New"}).is_success
        assert client.delete(path, headers=me).status_code == 409


def test_sport_day_matches_filtered_local_totals(client, signup, database):
    owner, me = signup("table-sports")
    _, them = signup("table-sports-friend")
    start = "2026-11-30T10:00:00Z"  # Midnight in Kiritimati.
    run = add_activity(database, owner, start=start, moving_time=600, distance=1234)
    add_activity(database, owner, start=start, merged_into=run)
    add_activity(database, owner, start=start, sport="bike")
    add_activity(database, owner, start=start, artifact=False)
    add_activity(database, owner, start=start, blocked=True)
    hidden = add_activity(database, owner, start=start, distance=9000)
    add_activity(database, owner, start=start, merged_into=hidden, source="intervals_icu",
                 private=True)
    add_activity(database, owner, start="2026-12-01T11:00:00Z", moving_time=300, distance=456)
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO activity_samples(activity_id,sampled_at,altitude_m)
            VALUES (:run,'2026-11-30 10:00:00Z',90), (:run,'2026-11-30 10:00:01Z',105)
        """), {"run": run})
    add_plan(database, owner, [
        ("2026-12-01", "running", 1800, "planned"),
        ("2026-12-02", "running", 1800, "planned"),
        ("2026-12-02", "running", 1800, "planned"),
    ])
    for mode, day, total in [
        ("workouts", 1, 2), ("moving_time", 600, 900), ("normalized_load", 11.5, 17.25),
        ("mono_sport_distance", 1234, 1690), ("mono_sport_elevation", 15, 15),
        ("plan_adherence", 100, 66.67),
    ]:
        item = create(client, me, mode=mode, scope="group", sport_filter="running",
                      starts_on="2026-12-01", ends_on="2026-12-03", timezone=KIRITIMATI,
                      require_device_file=True)
        join_challenge(client, them, item["id"])
        path = f"{CHALLENGES}/{item['id']}"
        row = contributions(client, path, them, "2026-12-01")[0]
        assert row == {"number": 1, "nickname": None, "me": False, "day_value": day,
                       "total_value": total, "manual": False, "has_manual": False}, mode
        assert item["progress_value"] == total
        assert contributions(client, path, them, "2026-12-03")[0]["day_value"] is None


@pytest.mark.parametrize("mode", [
    "mono_sport_distance", "mono_sport_elevation", "moving_time", "normalized_load",
])
def test_sport_day_distinguishes_missing_measurements_from_zero(client, signup, database, mode):
    owner, me = signup(f"measure-{mode}")
    flat = add_activity(database, owner, start="2026-12-02T10:00:00Z", distance=0, moving_time=0)
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO activities(owner_id, sport, start_at)
            VALUES (:owner, 'run', '2026-12-01 10:00:00Z'),
                   (:owner, 'run', '2026-12-02 11:00:00Z')
        """), {"owner": owner})
        db.execute(text("""
            INSERT INTO activity_samples(activity_id, sampled_at, altitude_m)
            VALUES (:run, '2026-12-02 10:00:00Z', 90), (:run, '2026-12-02 10:00:01Z', 90)
        """), {"run": flat})
    item = create(client, me, mode=mode, scope="group", sport_filter="running",
                  starts_on="2026-12-01", ends_on="2026-12-03")
    path = f"{CHALLENGES}/{item['id']}"
    missing = contributions(client, path, me, "2026-12-01")[0]
    assert missing["total_value"] == item["progress_value"] == 0
    assert contributions(client, path, me, "2026-12-02")[0]["day_value"] == 0
    assert contributions(client, path, me, "2026-12-03")[0]["day_value"] is None
    assert missing["day_value"] is None


def test_wellness_day_privacy_corrections_and_future_cutoff(client, signup, database):
    owner, me = signup("table-health")
    _, them = signup("table-health-friend")
    today = datetime.now(UTC).date()
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO daily_wellness_logs
                (owner_id,local_date,metric,provider,value,unit,origin)
            VALUES (:owner,:day-1,'steps','watch',8765,'count','timeseries'),
                   (:owner,:day,'steps','watch',6789,'count','timeseries'),
                   (:owner,:day+1,'steps','watch',12345,'count','timeseries'),
                   (:owner,:day,'sleep_duration_minutes','watch',435,'minutes','sleep_summary')
        """), {"owner": owner, "day": today})
    for mode, threshold, before, mark, after, previous, total in [
        ("steps", None, 6789, 0, 0, 8765, 8765),
        ("step_days", 8000, 0, 9102, 1, 1, 2),
        ("sleep", 420, 1, 389, 0, None, 0),
    ]:
        item = create(client, me, scope="group", mode=mode, daily_target=threshold)
        join_challenge(client, them, item["id"])
        path = f"{CHALLENGES}/{item['id']}"
        row = contributions(client, path, them, today)[0]
        assert row["day_value"] == before and not row["manual"] and not row["has_manual"]
        result = client.post(f"{path}/mark", headers=me, json={"value": mark}).json()
        assert result["my_value"] == total and result["today_value"] == mark
        expected = {"number": 1, "nickname": None, "me": False, "day_value": after,
                    "total_value": total, "manual": True, "has_manual": True}
        assert contributions(client, path, them, today)[0] == expected
        for offset, value in [(-1, previous), (1, None)]:
            rows = contributions(client, path, them, today + timedelta(days=offset))
            assert rows[0] == {**expected, "manual": False, "day_value": value}
        assert client.post(f"{path}/mark", headers=me, json={"value": None}).is_success
        assert contributions(client, path, them, today)[0] == row


def test_all_members_beyond_leaderboard_limit(client, signup, database):
    owner, me = signup("all-entrants")
    item = create(client, me, scope="group", mode="sleep", daily_target=400)
    path = f"{CHALLENGES}/{item['id']}"
    assert client.patch(path, headers=me, json={"daily_target": 1441}).status_code == 422
    with database.begin() as db:
        db.execute(text("""
            WITH entrants AS (
                INSERT INTO users(email, password_hash)
                SELECT 'entrant-' || i || '@example.org', 'stub' FROM generate_series(1,11) i
                RETURNING id
            )
            INSERT INTO challenge_entries(owner_id, challenge_id, athlete_id)
            SELECT :owner, :goal, id FROM entrants
        """), {"owner": owner, "goal": item["id"]})
    detail = client.get(path, headers=me).json()
    assert len(detail["leaderboard"]) == 10
    rows = contributions(client, path, me, item["starts_on"])
    assert [row["number"] for row in rows] == list(range(1, 13))
    assert [row["number"] for row in rows if row["me"]] == [1]
    assert all(row["nickname"] is None for row in rows)


def test_join_waiting_for_delete_sees_missing_challenge(client, signup, test_app, database):
    _, me = signup("goal-delete-race-owner")
    _, them = signup("goal-delete-race-friend")
    item = create(client, me, scope="group")
    path = f"{CHALLENGES}/{item['id']}/join"
    waiting = Event()

    def before_lock(conn, cursor, statement, parameters, context, executemany):
        if "pg_advisory_xact_lock" in statement:
            waiting.set()

    engine = test_app.state.engine
    event.listen(engine, "before_cursor_execute", before_lock)
    try:
        with ThreadPoolExecutor(1) as pool:
            with database.begin() as db:
                db.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
                           {"key": f"challenge:{item['id']}"})
                future = pool.submit(client.post, path, headers=them, json={})
                assert waiting.wait(timeout=10)
                db.execute(text("DELETE FROM challenges WHERE id=:id"), {"id": item["id"]})
            assert future.result(timeout=10).status_code == 404
    finally:
        event.remove(engine, "before_cursor_execute", before_lock)
