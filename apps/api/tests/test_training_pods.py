"""Training Pods (2-6 athletes): plan-adherence accountability without vanity or health leaks."""

from __future__ import annotations

from datetime import date, timedelta
from uuid import UUID

from sqlalchemy import Engine, text
from test_planning_guardrails import add_workout, make_plan
from test_social_challenges_achievements import add_activity, add_plan

API = "/api/v1"
PODS = f"{API}/pods"


def _add_private_health(database: Engine, owner_id: str, day: date) -> None:
    with database.begin() as db:
        db.execute(
            text("""
                INSERT INTO daily_wellness_logs (
                    owner_id, local_date, metric, provider, value, unit, origin
                ) VALUES
                    (:owner, :day, 'sleep_duration_minutes', 'oura',
                     360, 'minutes', 'sleep_summary'),
                    (:owner, :day, 'hrv_rmssd_ms', 'oura', 41, 'ms', 'sleep_summary'),
                    (:owner, :day, 'daytime_stress', 'garmin', 78, 'score', 'health_score')
            """),
            {"owner": owner_id, "day": day},
        )


def test_training_pod_lifecycle_capacity_and_isolation(client, signup):
    _, alice = signup("pod-alice")
    _, bob = signup("pod-bob")
    _, carol = signup("pod-carol")

    created = client.post(
        PODS,
        headers=alice,
        json={
            "name": "Spring Half Squad",
            "goal_label": "Half marathon · 5-6 h/week",
            "target_race_date": "2027-04-18",
            "timezone": "Europe/Moscow",
            "max_members": 2,
            "display_name": "Alice",
        },
    )
    assert created.status_code == 201
    assert created.headers["cache-control"] == "no-store"
    pod = created.json()
    assert pod["max_members"] == 2
    assert pod["members_count"] == 1
    assert len(pod["invite_code"]) >= 8

    # Bob joins via invite code; joining twice is idempotent.
    joined = client.post(
        f"{PODS}/join",
        headers=bob,
        json={"invite_code": pod["invite_code"], "display_name": "Bob"},
    )
    assert joined.status_code == 201
    assert joined.json()["members_count"] == 2
    again = client.post(
        f"{PODS}/join",
        headers=bob,
        json={"invite_code": pod["invite_code"], "display_name": "Bob"},
    )
    assert again.status_code == 200
    assert again.json()["members_count"] == 2

    # Carol cannot join a full 2-person pod or read its board.
    full = client.post(
        f"{PODS}/join",
        headers=carol,
        json={"invite_code": pod["invite_code"], "display_name": "Carol"},
    )
    assert full.status_code == 409
    assert client.get(f"{PODS}/{pod['id']}/board", headers=carol).status_code == 404
    assert (
        client.post(
            f"{PODS}/{pod['id']}/notes",
            headers=carol,
            json={"local_date": "2026-12-05", "body": "Sneaking in"},
        ).status_code
        == 404
    )

    # Alice leaves -> Bob becomes owner and pod remains alive.
    assert client.delete(f"{PODS}/{pod['id']}/leave", headers=alice).status_code == 204
    assert client.get(f"{PODS}/{pod['id']}/board", headers=alice).status_code == 404
    bob_board = client.get(f"{PODS}/{pod['id']}/board", headers=bob)
    assert bob_board.status_code == 200
    assert bob_board.json()["members"][0]["role"] == "owner"

    # Last member leaving removes the pod cleanly.
    assert client.delete(f"{PODS}/{pod['id']}/leave", headers=bob).status_code == 204
    assert client.get(PODS, headers=bob).json() == []


def test_training_pod_board_adherence_rest_days_notes_and_privacy(client, signup, database):
    alice_id, alice = signup("pod-priv-alice")
    bob_id, bob = signup("pod-priv-bob")

    today = date(2026, 12, 5)
    yesterday = today - timedelta(days=1)

    # Alice has a plan: missed yesterday's run, completed today's run, plus private health data.
    plan = make_plan(
        client,
        alice,
        start_date=(today - timedelta(days=14)).isoformat(),
        end_date=(today + timedelta(days=30)).isoformat(),
    )
    add_workout(
        client,
        alice,
        plan["id"],
        day=yesterday.isoformat(),
        sport="running",
        name="Easy Z2",
        dsl="- 40m Z2",
    )
    add_workout(
        client,
        alice,
        plan["id"],
        day=today.isoformat(),
        sport="running",
        name="Steady aerobic",
        dsl="- 45m Z2",
    )
    add_activity(
        database,
        alice_id,
        sport="run",
        start=f"{today.isoformat()}T07:30:00Z",
        duration=2700.0,
        distance=8500.0,
        gps=[(55.7558, 37.6173), (55.7600, 37.6200)],
    )
    _add_private_health(database, alice_id, today)

    # Bob has NO planned workout today -> rest_day (healthy discipline, not a miss).
    pod = client.post(
        PODS,
        headers=alice,
        json={
            "name": "70.3 Calm Crew",
            "goal_label": "First 70.3 · work + family",
            "timezone": "UTC",
            "max_members": 4,
            "display_name": "Alice R.",
        },
    ).json()
    client.post(
        f"{PODS}/join",
        headers=bob,
        json={"invite_code": pod["invite_code"], "display_name": "Bob T."},
    )

    note = client.post(
        f"{PODS}/{pod['id']}/notes",
        headers=alice,
        json={"local_date": today.isoformat(), "body": "Heavy legs, kept it easy in Z2."},
    )
    assert note.status_code == 201

    resp = client.get(f"{PODS}/{pod['id']}/board", params={"date": today.isoformat()}, headers=bob)
    assert resp.status_code == 200
    body = resp.json()
    raw_text = resp.text.lower()

    # Privacy invariants: never leak email, sleep, HRV, stress, GPS, or pace/watts.
    for forbidden in ("pod-priv-alice", "sleep_duration", "hrv_rmssd", "daytime_stress", "55.7558"):
        assert forbidden not in raw_text

    by_id = {m["member_id"]: m for m in body["members"]}
    alice_row = by_id[str(UUID(alice_id))]
    bob_row = by_id[str(UUID(bob_id))]

    assert alice_row["display_name"] == "Alice R."
    assert alice_row["today_status"] == "completed_plan"
    assert alice_row["adherence_7d_pct"] == 50.0
    assert len(alice_row["week_days"]) == 7
    day_map = {d["date"]: d["status"] for d in alice_row["week_days"]}
    assert day_map[yesterday.isoformat()] == "missed"
    assert day_map[today.isoformat()] == "completed_plan"

    assert bob_row["display_name"] == "Bob T."
    assert bob_row["today_status"] == "rest_day"
    assert bob_row["adherence_7d_pct"] is None

    assert len(body["notes"]) == 1
    assert body["notes"][0]["display_name"] == "Alice R."
    assert body["notes"][0]["body"] == "Heavy legs, kept it easy in Z2."


def test_pod_and_green_week_share_calendar_credits(client, signup, database):
    owner, headers = signup("pod-credit")
    day = "2026-12-01"
    zone = "Europe/Berlin"
    plan = add_plan(database, owner, [
        (day, "running", 1800, status) for status in ("completed", "planned", "skipped")
    ])
    pod = client.post(PODS, headers=headers, json={
        "name": "Local runs", "timezone": zone, "display_name": "Runner",
        "goal_label": "December runs",
    }).json()
    first = add_activity(database, owner, start="2026-11-30T23:00:00Z")
    add_activity(database, owner, start="2026-11-30T23:01:00Z", merged_into=first)

    def check(count):
        calendar = client.get(f"{API}/calendar/week", headers=headers,
                              params={"date": day, "timezone": zone}).json()["days"][1]
        assert len(calendar["matches"]) == count
        response = client.get(f"{PODS}/{pod['id']}/board", headers=headers, params={"date": day})
        assert first not in response.text
        row = response.json()["members"][0]
        assert row["today_planned_count"] == 2
        assert row["today_completed_count"] == count
        assert row["adherence_7d_pct"] == count * 50
        assert row["week_days"][-2]["status"] == "rest_day"
        awarded = client.post(f"{API}/achievements/evaluate", headers=headers,
                              params={"week_start": "2026-11-30", "timezone": zone}).json()
        assert [a["achievement_key"] for a in awarded["awarded"]] == (
            ["green_week_90pct"] if count == 2 else []
        )

    check(1)
    add_activity(database, owner, start="2026-12-01T08:00:00Z")
    for mode in ("unlinked", "auto"):
        week = client.get(f"{API}/calendar/week", headers=headers,
                          params={"date": day, "timezone": zone}).json()
        run = next(w for w in week["days"][1]["planned"] if w["status"] == "planned")
        path = f"{API}/calendar/{owner}/plans/{plan}/workouts/{run['id']}/match"
        assert client.put(path, headers=headers, json={
            "version": run["version"], "revision": run["choice"]["revision"],
            "timezone": zone, "mode": mode,
        }).status_code == 204
        check(1 if mode == "unlinked" else 2)


def test_pod_does_not_reveal_private_or_future_runs(client, signup, database):
    owner, auth = signup("pod-shared-privacy")
    pod = client.post(PODS, headers=auth, json={
        "name": "Safe group", "display_name": "Runner", "timezone": "UTC",
        "max_members": 3, "goal_label": "Run",
    }).json()
    for day in ("2020-01-02", "2099-01-02"):
        add_activity(database, owner, start=day + "T06:00:00Z", distance=5100,
                     blocked=day.startswith("2020"))
        response = client.get(f"{PODS}/{pod['id']}/board", params={"date": day}, headers=auth)
        assert response.json()["members"][0]["today_status"] == "rest_day"
