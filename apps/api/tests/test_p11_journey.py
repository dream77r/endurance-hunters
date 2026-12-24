"""P1.1 through public HTTP contracts, including a replay of the same file."""

from datetime import UTC, date, datetime, time, timedelta

from test_dedup_and_multisport import gpx_track, upload
from test_planning_guardrails import API, add_workout, make_plan
from test_state_window import import_ow, put_checkin, recovery_item, sleep_item, window


def prepare(client, headers, day: date):
    start = day - timedelta(days=day.weekday())
    plan = make_plan(client, headers, start_date=start.isoformat(),
                     end_date=(start + timedelta(days=90)).isoformat())
    run = add_workout(client, headers, plan["id"], day=day.isoformat(),
                      sport="running", name="P11 Run", dsl="30m Z2")
    assert run.status_code == 201, run.text
    pod = client.post(f"{API}/pods", headers=headers, json={
        "name": "Local runs", "timezone": "UTC", "display_name": "Runner",
        "goal_label": "Morning runs",
    }).json()
    import_ow(client, headers, sleep=[
        sleep_item((day - timedelta(days=1)).isoformat()),
        sleep_item(day.isoformat(), rmssd=None, sdnn=None),
    ])
    return plan["id"], run.json()["id"], pod["id"]


def test_import_to_credit(client, signup):
    owner, mine = signup("journey-run")
    _, other = signup("journey-visitor")
    day = date(2026, 12, 1)
    plan, run, pod = prepare(client, mine, day)
    params = {"date": day.isoformat(), "timezone": "UTC"}

    def calendar(headers):
        return client.get(f"{API}/calendar/week", headers=headers, params=params).json()["days"][1]

    assert not calendar(mine)["actual"]
    data = gpx_track(datetime.combine(day, time(7), UTC), 1800)
    first = upload(client, mine, "run.gpx", data)
    assert first.status_code == 201
    replay = upload(client, mine, "run.gpx", data)
    assert replay.status_code == 200
    fact = replay.json()["id"]
    assert fact == first.json()["id"]
    board = f"{API}/pods/{pod}/board"
    path = f"{API}/calendar/{owner}/plans/{plan}/workouts/{run}/match"

    def check(mode):
        current = calendar(mine)
        assert [a["id"] for a in current["actual"]] == [fact]
        workout, = current["planned"]
        assert workout["id"] == run and workout["choice"]["mode"] == mode
        count = int(mode != "unlinked")
        pairs = [(m["workout_id"], m["activity_id"]) for m in current["matches"]]
        assert pairs == [(run, fact)] * count
        row = client.get(board, headers=mine, params=params).json()["members"][0]
        assert row["today_planned_count"] == 1
        assert row["today_completed_count"] == count
        assert row["adherence_7d_pct"] == count * 100
        return {"version": workout["version"], "revision": workout["choice"]["revision"],
                "timezone": "UTC"}

    version = check("auto")
    manual = {**version, "mode": "manual", "activity_id": fact}
    assert client.put(path, headers=other, json=manual).status_code == 403
    assert client.put(path, headers=mine, json=manual).status_code == 204
    version = check("manual")
    assert client.put(path, headers=mine, json={**version, "mode": "unlinked"}).status_code == 204
    version = check("unlinked")

    def awards():
        result = client.post(f"{API}/achievements/evaluate", headers=mine,
                             params={"week_start": "2026-11-30", "timezone": "UTC"})
        return [a["achievement_key"] for a in result.json()["awarded"]]

    assert "green_week_90pct" not in awards()
    assert client.put(path, headers=mine, json={**version, "mode": "auto"}).status_code == 204
    check("auto")
    assert "green_week_90pct" in awards()
    visitor = calendar(other)
    assert visitor["actual"] == visitor["planned"] == visitor["matches"] == []
    assert client.get(board, headers=other, params=params).status_code == 404


def test_morning_refresh(client, signup):
    _, mine = signup("journey-morning")
    _, other = signup("journey-neighbour")
    day = "2026-12-01"
    prepare(client, mine, date.fromisoformat(day))

    def morning(headers):
        return window(client, headers, date=day, zone_offset="+00:00", morning=True).json()

    partial = morning(mine)
    assert partial["freshness"]["sleep"]["local_date"] == day
    assert partial["freshness"]["hrv"]["local_date"] == "2026-11-30"
    assert partial["metrics"]["hrv_rmssd_ms"] is partial["freshness"]["rhr"] is None
    draft = {"fatigue": 4, "sleep_quality": 2, "note": "P11 draft"}
    import_ow(client, mine, recovery=[recovery_item(day, "garmin", "Watch", "p11")])
    fresh = morning(mine)
    assert fresh["checkin"] is None
    for key in ("hrv", "rhr"):
        assert fresh["freshness"][key]["local_date"] == day
        assert fresh["freshness"][key]["provider"] == "garmin"
    assert put_checkin(client, mine, date=day, **draft).status_code == 200
    saved = morning(mine)["checkin"]
    assert {key: saved[key] for key in draft} == draft
    visitor = morning(other)
    assert visitor["checkin"] is None
    assert visitor["freshness"] == dict.fromkeys(fresh["freshness"])
