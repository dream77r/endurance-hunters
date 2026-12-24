"""A synthetic pilot week via HTTP. Real usage and device behaviour are separate checks."""

from datetime import UTC, date, datetime, time, timedelta

from test_dedup_and_multisport import gpx_track, upload
from test_planning_guardrails import API, add_workout, make_plan
from test_state_window import import_ow, recovery_item, sleep_item


def test_three_planned_days_and_one_unplanned_activity(client, signup):
    _, headers = signup("pilot-week")
    _, visitor = signup("pilot-visitor")
    plan = make_plan(client, headers)
    monday = date(2026, 11, 30)
    zone = "Asia/Tokyo"
    days = [(monday + timedelta(days=i)).isoformat() for i in range(7)]
    expected = {}
    for index in (0, 2, 4):
        workout = add_workout(
            client, headers, plan["id"], day=days[index], sport="running", dsl="30m Z2"
        )
        assert workout.status_code == 201
        expected[index] = workout.json()["id"]
    facts = {}
    for index, day in enumerate(days):
        import_ow(
            client,
            headers,
            sleep=[sleep_item(day, provider="garmin", device="Test", device_id="pilot")],
            recovery=[recovery_item(day, "garmin", "Test", "pilot")],
        )
        params = {"date": day, "zone_offset": "+09:00", "morning": True}
        morning = client.get(f"{API}/state-window", params=params, headers=headers).json()
        assert all(morning["freshness"][k]["local_date"] == day for k in ("sleep", "hrv", "rhr"))
        load = morning["load"]["day"]
        assert load["planned_seconds"] == (1800 if index in expected else None)
        assert load["actual_seconds"] is None
        if index not in expected and index != 6:
            continue
        # 07:00 local belongs to the preceding UTC day.
        start = datetime.combine(date.fromisoformat(day), time(7), UTC) - timedelta(hours=9)
        data = gpx_track(start, 1800)
        first = upload(client, headers, "pilot.gpx", data)
        again = upload(client, headers, "pilot.gpx", data)
        assert (first.status_code, again.status_code) == (201, 200)
        facts[index] = first.json()["id"]
        assert again.json()["id"] == facts[index]
        evening = client.get(f"{API}/state-window", params=params, headers=headers).json()
        assert evening["load"]["day"]["actual_seconds"] == 1800

    def week(auth):
        return client.get(
            f"{API}/calendar/week", headers=auth, params={"date": days[0], "timezone": zone}
        ).json()["days"]

    assert len(set(facts.values())) == 4
    result = week(headers)
    assert len(result) == 7
    for i, row in enumerate(result):
        assert [a["id"] for a in row["actual"]] == ([facts[i]] if i in facts else [])
        pairs = [(p["workout_id"], p["activity_id"]) for p in row["matches"]]
        assert pairs == ([(expected[i], facts[i])] if i in expected else [])
    assert all(not (r["matches"] or r["planned"] or r["actual"]) for r in week(visitor))
