"""Synthetic calendar only, without measurements or a coach verdict."""

from datetime import UTC, datetime
from uuid import uuid4

import pytest
from sqlalchemy import text
from test_planning_guardrails import add_workout, make_plan

from endurance_api.routers import calendar

URL = "/api/v1/calendar/availability/preview"


class Clock(datetime):
    @classmethod
    def now(cls, tz=None):
        return datetime(2026, 11, 30, 23, 30, tzinfo=UTC).astimezone(tz)


@pytest.fixture
def week(client, signup, monkeypatch):
    monkeypatch.setattr(calendar, "datetime", Clock)
    owner, headers = signup("availability-" + uuid4().hex)
    plan = make_plan(client, headers)["id"]

    def add(day, dsl, name):
        result = add_workout(client, headers, plan, day=day, sport="running", name=name, dsl=dsl)
        assert result.status_code == 201, result.text
        return result.json()["id"]

    today = add("2026-12-01", "6x (5m Z4 / 5m Z1)", "Intervals")
    tomorrow = add("2026-12-02", "30m Z2", "Easy")
    add("2026-12-06", "180m Z2", "Sunday")
    body = dict(
        plan_id=plan,
        date="2026-12-01",
        timezone="Europe/Berlin",
        today_id=today,
        tomorrow_id=tomorrow,
        available_minutes=30,
    )
    return owner, headers, body, add


def test_variants_do_not_write(client, week, database):
    owner, headers, body, _ = week

    def snapshot():
        with database.connect() as db:
            assert not db.scalar(
                text("SELECT count(*) FROM plan_revision_snapshots WHERE owner_id=:o"), {"o": owner}
            )
            return list(
                db.execute(
                    text("SELECT * FROM planned_workouts WHERE owner_id=:o ORDER BY id"),
                    {"o": owner},
                )
            )

    original = snapshot()
    for minutes, confirmed, action, total, hard, names in [
        (30, 60, "swap", 270, 1, ["Easy", "Intervals"]),
        (30, None, "replace", 240, 0, ["Easy", "Easy"]),
        (0, 60, "move", 240, 1, [None, "Intervals"]),
        (0, None, "skip", 210, 0, [None, "Easy"]),
        (60, None, "keep", 270, 1, ["Intervals", "Easy"]),
    ]:
        request = dict(body, available_minutes=minutes, tomorrow_minutes=confirmed)
        response = client.post(URL, headers=headers, json=request)
        assert response.status_code == 200, response.text
        result = response.json()
        assert [d["before"]["duration_sec"] for d in result["days"]] == [3600, 1800]
        assert [d["before"]["id"] for d in result["days"]] == [
            body["today_id"],
            body["tomorrow_id"],
        ]
        if minutes == 0:
            assert result["days"][0]["after"]["status"] == "skipped"
        assert result["action"] == action and result["reason"]
        assert result["week"]["before"] == {"minutes": 270, "intense": 1}
        assert result["week"]["after"] == {"minutes": total, "intense": hard}
        assert result["week"]["delta_minutes"] == total - 270
        assert [
            d["after"]["name"] if d["after"]["status"] == "planned" else None
            for d in result["days"]
        ] == names
        assert (
            result["revision"] == client.post(URL, headers=headers, json=request).json()["revision"]
        )
    assert snapshot() == original


def test_exact_selection_and_clock(client, week, signup, monkeypatch):
    _, headers, body, add = week
    _, other = signup("availability-other")
    assert client.post(URL, headers=other, json=body).status_code == 404
    extra = add("2026-12-01", "10m Z2", "Extra")
    unknown = add("2026-12-02", "20m HR 135", "Not necessarily easy")

    def post(**changes):
        return client.post(URL, headers=headers, json={**body, **changes})

    assert post(today_id=extra).json()["action"] == "keep"
    assert post(today_id=None).status_code == 422
    assert post(tomorrow_id=extra).status_code == 404
    assert post(tomorrow_id=None, tomorrow_minutes=60).json()["action"] == "skip"
    result = post(tomorrow_id=unknown).json()
    assert result["action"] == "skip" and result["week"]["after"]["intense"] is None
    assert post().json()["week"]["after"]["minutes"] == 270
    assert post(timezone="UTC").json()["detail"] == "stale_date"
    assert post(timezone="../UTC").status_code == 422
    assert post(available_minutes=-1).status_code == 422
    assert post(tomorrow_minutes=True).status_code == 422
    assert post(override=True).status_code == 422
    foreign_plan = make_plan(client, headers)["id"]
    different = add_workout(client, headers, foreign_plan, day="2026-12-02").json()
    assert post(tomorrow_id=different["id"]).status_code == 404
    short = make_plan(client, headers, end_date="2026-12-01")["id"]
    assert post(plan_id=short).json()["detail"] == "outside_season"

    class Sunday(Clock):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 12, 6, 12, tzinfo=UTC).astimezone(tz)

    monkeypatch.setattr(calendar, "datetime", Sunday)
    assert post(date="2026-12-06").json()["detail"] == "outside_week"


def test_matches_and_revision(client, week, database):
    owner, headers, body, add = week
    add("2026-12-01", "10m Z2", "Other")

    def post():
        return client.post(URL, headers=headers, json=body).json()

    initial = post()
    with database.begin() as db:
        db.execute(
            text(
                "UPDATE planned_workouts SET updated_at=updated_at+interval '1 second' WHERE id=:id"
            ),
            {"id": body["tomorrow_id"]},
        )
    assert post()["revision"] != initial["revision"]
    with database.begin() as db:
        fact = db.scalar(
            text("""
            INSERT INTO activities (owner_id,sport,name,start_at,duration_sec)
            VALUES (:o,'run','Late','2026-11-30T23:15:00Z',3600) RETURNING id
        """),
            {"o": owner},
        )
    assert post()["detail"] == "session_unavailable"
    path = f"/api/v1/calendar/{owner}/plans/{body['plan_id']}/workouts/{body['today_id']}/match"
    change = dict(
        version=initial["days"][0]["version"],
        revision=None,
        timezone=body["timezone"],
        mode="unlinked",
    )
    assert client.put(path, headers=headers, json=change).status_code == 204
    result = post()
    assert result["revision"] != initial["revision"]
    assert result["action"] == "replace"
    with database.begin() as db:
        db.execute(
            text("UPDATE workout_matches SET mode='manual', activity_id=:a WHERE workout_id=:id"),
            {"a": fact, "id": body["today_id"]},
        )
        db.execute(text("UPDATE activities SET duration_sec=600 WHERE id=:a"), {"a": fact})
    assert post()["detail"] == "session_unavailable"


def test_locks_and_incomplete_data(client, week, database):
    _, headers, body, _ = week
    for values, reason in [
        ("status='completed'", "session_unavailable"),
        ("status='skipped'", "session_unavailable"),
        ("status='planned', intervals_event_ref='external'", "session_locked"),
        ("intervals_event_ref=NULL, duration_sec=NULL", "unknown_duration"),
    ]:
        with database.begin() as db:
            db.execute(
                text(f"UPDATE planned_workouts SET {values} WHERE id=:id"),
                {"id": body["tomorrow_id"]},
            )
        response = client.post(URL, headers=headers, json=body)
        assert response.status_code == 409 and response.json()["detail"] == reason


def test_guardrails_use_final_owner_weeks(client, week, database):
    _, headers, body, add = week
    add("2026-11-24", "250m Z2", "Previous")
    other = make_plan(client, headers)["id"]
    assert add_workout(client, headers, other, day="2026-12-08", dsl="280m Z2").is_success

    def preview(**changes):
        return client.post(URL, headers=headers, json={**body, **changes})

    # A single temporary addition would exceed 280, the final swap is 270.
    assert preview(tomorrow_minutes=60).json()["action"] == "swap"
    assert preview().json()["detail"] == ["weekly_load_jump_over_12_percent"]
    with database.begin() as db:
        db.execute(
            text(
                "UPDATE planned_workouts SET duration_sec=12000, workout_dsl='200m Z2' "
                "WHERE plan_id=:id AND name='Previous'"
            ),
            {"id": body["plan_id"]},
        )
    assert preview(tomorrow_minutes=60).json()["detail"] == ["weekly_load_jump_over_12_percent"]
    with database.begin() as db:
        db.execute(
            text(
                "UPDATE macro_cycles SET experience='beginner_lt_1y', "
                "season_structure='block' WHERE id=:id"
            ),
            {"id": body["plan_id"]},
        )
    assert preview(tomorrow_minutes=60).json()["detail"] == [
        "block_periodization_requires_experience"
    ]


BASE = URL.removesuffix("/preview")


def confirm(client, headers, body):
    preview = client.post(URL, headers=headers, json=body).json()
    return dict(
        body,
        request_id=str(uuid4()),
        revision=preview["revision"],
        action=preview["action"],
        confirmed=True,
    ), preview


def calendar_days(client, headers, body):
    params = {k: body[k] for k in ("date", "timezone", "plan_id")}
    return client.get("/api/v1/calendar/week", headers=headers, params=params).json()["days"][1:3]


@pytest.mark.parametrize("minutes,tomorrow", [(30, 60), (30, None), (0, 60), (0, None), (60, None)])
def test_apply_and_undo(client, week, minutes, tomorrow):
    _, headers, body, _ = week
    body.update(available_minutes=minutes, tomorrow_minutes=tomorrow)
    request, preview = confirm(client, headers, body)
    url = f"{BASE}/{request['request_id']}"
    original = calendar_days(client, headers, body)

    def apply(**changes):
        return client.post(BASE + "/apply", headers=headers, json={**request, **changes})

    assert apply(confirmed=False).status_code == 422
    saved = apply()
    assert saved.status_code == 200, saved.text
    assert saved.json()["preview"] == preview
    assert apply().json() == saved.json() == client.get(url, headers=headers).json()
    assert apply(available_minutes=15).status_code == 409
    current = calendar_days(client, headers, body)
    for day, expected in zip(current, preview["days"], strict=True):
        row = day["planned"][0]
        assert not day["matches"]
        for key in ("id", "name", "duration_sec", "status"):
            assert row[key] == expected["after"][key]
    if preview["action"] != "keep":
        assert (
            client.post(f"/api/v1/plans/{body['plan_id']}/undo", headers=headers).status_code == 409
        )
    undone = client.post(url + "/undo", headers=headers)
    assert undone.json()["undone"] is True
    assert client.post(url + "/undo", headers=headers).json() == apply().json() == undone.json()
    assert client.get(url, headers=headers).json() == undone.json()
    for day, before in zip(calendar_days(client, headers, body), original, strict=True):
        for key in ("id", "name", "dsl", "duration_sec", "status"):
            assert day["planned"][0][key] == before["planned"][0][key]


def test_conflicts_and_coach(client, week, signup, monkeypatch):
    owner, headers, body, add = week
    coach, other = signup("adapt-coach")
    grant = f"/api/v1/athletes/{owner}/coaches/{coach}"
    assert client.put(
        grant, headers=headers, json={"role": "running", "can_read_health": False}
    ).is_success
    request, _ = confirm(client, headers, body)
    apply = BASE + "/apply"
    assert client.post(apply, headers=other, json=request).status_code == 409
    assert client.post(apply, json=request).status_code == 401
    assert client.post(apply, headers=headers, json=dict(request, action="skip")).status_code == 409
    add("2026-12-08", "10m Z2", "Next")
    assert client.post(apply, headers=headers, json=request).status_code == 409
    request, _ = confirm(client, headers, body)
    with monkeypatch.context() as patch:

        class Tomorrow(Clock):
            @classmethod
            def now(cls, tz=None):
                return datetime(2026, 12, 2, 12, tzinfo=UTC).astimezone(tz)

        patch.setattr(calendar, "datetime", Tomorrow)
        assert client.post(apply, headers=headers, json=request).json()["detail"] == "stale_date"
    assert client.post(apply, headers=headers, json=request).is_success
    url = f"{BASE}/{request['request_id']}"
    assert client.get(url, headers=other).status_code == 404
    assert client.post(url + "/undo", headers=other).status_code == 404
    path = f"/api/v1/calendar/{owner}/plans/{body['plan_id']}/workouts/{body['today_id']}"
    version = calendar_days(client, headers, body)[0]["planned"][0]["version"]
    edit = dict(version=version, dsl="15m Z2")
    assert client.post(path + "/apply", headers=other, json=edit).is_success
    later = calendar_days(client, headers, body)
    assert client.post(url + "/undo", headers=headers).status_code == 409
    assert calendar_days(client, headers, body) == later


def test_fact_and_manual_credit(client, week, database):
    owner, headers, body, add = week
    other = add("2026-12-01", "20m Z2", "Other")
    request, _ = confirm(client, headers, body)

    def fact():
        with database.begin() as db:
            return str(
                db.scalar(
                    text("""
                INSERT INTO activities (owner_id,sport,name,start_at,duration_sec)
                VALUES (:o,'run','Late','2026-11-30T23:15:00Z',1800) RETURNING id
            """),
                    {"o": owner},
                )
            )

    activity = fact()
    assert client.post(BASE + "/apply", headers=headers, json=request).status_code == 409
    # A shorter replacement would steal the other slot's automatic match.
    assert client.post(URL, headers=headers, json=body).json()["detail"] == "match_changed"
    path = f"/api/v1/calendar/{owner}/plans/{body['plan_id']}/workouts/"
    rows = calendar_days(client, headers, body)[0]["planned"]
    version = next(w["version"] for w in rows if w["id"] == other)
    choice = dict(
        mode="manual",
        activity_id=activity,
        timezone=body["timezone"],
        version=version,
        revision=None,
    )
    assert client.put(path + other + "/match", headers=headers, json=choice).is_success
    request, _ = confirm(client, headers, body)
    assert client.post(BASE + "/apply", headers=headers, json=request).is_success
    matches = calendar_days(client, headers, body)[0]["matches"]
    assert [(m["workout_id"], m["activity_id"]) for m in matches] == [(other, activity)]
    fact()
    later = calendar_days(client, headers, body)
    assert client.post(f"{BASE}/{request['request_id']}/undo", headers=headers).status_code == 409
    assert calendar_days(client, headers, body) == later


def test_rollback_and_concurrent_retry(client, week, monkeypatch, database):
    from concurrent.futures import ThreadPoolExecutor

    from endurance_api.services import availability

    owner, headers, body, _ = week
    body["tomorrow_minutes"] = 60
    request, _ = confirm(client, headers, body)
    original = calendar_days(client, headers, body)
    path = f"/api/v1/calendar/{owner}/plans/{body['plan_id']}/workouts/{body['today_id']}/feedback"
    message = dict(id=str(uuid4()), body="Keep this")
    assert client.post(path, headers=headers, json=message).is_success

    def send():
        return client.post(BASE + "/apply", headers=headers, json=request)

    write = availability._write
    flushed = []

    def fail_second(row, values):
        if str(row.id) == body["tomorrow_id"]:
            from sqlalchemy.orm import object_session

            session = object_session(row)
            assert session
            session.flush()
            flushed.append(row.id)
            raise RuntimeError("second write")
        write(row, values)

    with monkeypatch.context() as patch:
        patch.setattr(availability, "_write", fail_second)
        assert send().status_code == 500
        assert flushed
    assert calendar_days(client, headers, body) == original
    url = f"{BASE}/{request['request_id']}"
    assert client.get(url, headers=headers).status_code == 404
    with ThreadPoolExecutor(2) as pool:
        results = [pool.submit(send) for _ in range(2)]
        first, second = (f.result() for f in results)
    assert first.is_success and first.json() == second.json()
    with database.connect() as db:
        assert (
            db.scalar(
                text("SELECT count(*) FROM plan_revision_snapshots WHERE owner_id=:o"), {"o": owner}
            )
            == 1
        )
    assert client.post(url + "/undo", headers=headers).is_success
    assert client.get(path, headers=headers).json()["messages"][0]["body"] == message["body"]


def test_threshold_conflict_and_resolved_targets(client, week):
    owner, headers, body, add = week
    body.update(today_id=add("2026-12-01", "50m 80% CP", "Tempo"), tomorrow_minutes=60)
    stale, _ = confirm(client, headers, body)
    for day, watts in [("2026-12-01", 300), ("2026-12-02", 350)]:
        threshold = dict(metric="running_cp_watts", value=watts, effective_from=day)
        assert client.post("/api/v1/thresholds", headers=headers, json=threshold).is_success
    assert client.post(BASE + "/apply", headers=headers, json=stale).status_code == 409

    def workouts():
        url = f"/api/v1/plans/{body['plan_id']}/workouts"
        rows = client.get(url, headers=headers).json()["workouts"]
        return {w["id"]: {k: v for k, v in w.items() if k != "updated_at"} for w in rows}

    original = workouts()
    assert original[body["today_id"]]["target_power_watts"] == 240
    request, preview = confirm(client, headers, body)
    assert preview["action"] == "swap"
    assert client.post(BASE + "/apply", headers=headers, json=request).is_success
    assert workouts()[body["tomorrow_id"]]["target_power_watts"] == 280
    path = f"/api/v1/calendar/{owner}/plans/{body['plan_id']}/workouts/{body['today_id']}"
    forged = {"snapshot_id": request["request_id"]}
    assert client.post(path + "/undo", headers=headers, json=forged).status_code == 409
    assert client.post(f"{BASE}/{request['request_id']}/undo", headers=headers).is_success
    assert workouts() == original
