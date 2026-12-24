import base64
import json
from dataclasses import replace
from datetime import date
from uuid import UUID, uuid4

import httpx
import pytest
from cryptography.fernet import Fernet
from garminconnect import GarminConnectAuthenticationError
from sqlalchemy import text
from sqlalchemy.orm import Session
from test_planning_guardrails import add_workout, make_plan

from endurance_api.integrations import garmin_connect
from endurance_api.services import ai_proposals, garmin_connect_login, workout_dsl
from endurance_api.services.garmin_connect_workout import build_garmin_workout

ROOT = "/api/v1/integrations"
DIRECT = ROOT + "/garmin/direct"
TOKEN = {
    "di_token": "synthetic-access-token",
    "di_refresh_token": "synthetic-refresh-token",
    "di_client_id": "synthetic-client",
}


def token_blob(payload: dict[str, str] = TOKEN) -> str:
    return base64.b64encode(json.dumps(payload).encode()).decode()


def test_garmin_workout_json_for_repeats_pace_swim_and_strength():
    thresholds = workout_dsl.Thresholds(
        ftp_watts=250,
        threshold_pace_sec_km=270,
        css_mps=1.0,
        threshold_hr_bpm=170,
    )
    cycling = workout_dsl.parse_workout(
        "5x (4m 105% FTP / 2m 55% FTP)", "cycling", thresholds
    )
    payload = build_garmin_workout("Intervals", cycling)
    assert payload["sportType"] == {"sportTypeId": 2, "sportTypeKey": "cycling"}
    group = payload["workoutSegments"][0]["workoutSteps"][0]
    assert group["type"] == "RepeatGroupDTO" and group["stepOrder"] == 1
    assert group["numberOfIterations"] == 5
    assert group["endCondition"] == {"conditionTypeId": 7, "conditionTypeKey": "iterations"}
    assert group["endConditionValue"] == 5.0
    work, rest = group["workoutSteps"]
    assert work["stepOrder"] == 2 and work["stepType"]["stepTypeKey"] == "interval"
    assert work["endConditionValue"] == 240.0
    assert work["targetType"] == {
        "workoutTargetTypeId": 2,
        "workoutTargetTypeKey": "power.zone",
    }
    assert work["targetValueOne"] == pytest.approx(249.4)
    assert work["targetValueTwo"] == pytest.approx(275.6)
    assert rest["stepOrder"] == 3 and rest["targetValueOne"] == pytest.approx(130.6)

    running = workout_dsl.parse_workout("30m Pace 4:30/km + HR 150", "running", thresholds)
    run_payload = build_garmin_workout("Tempo", running)
    step = run_payload["workoutSegments"][0]["workoutSteps"][0]
    assert step["targetType"] == {
        "workoutTargetTypeId": 6,
        "workoutTargetTypeKey": "pace.zone",
    }
    assert step["targetValueOne"] == pytest.approx(1000 / 270 * 0.97, abs=1e-6)
    assert step["targetValueTwo"] == pytest.approx(1000 / 270 * 1.03, abs=1e-6)
    assert step["secondaryTargetType"] == {
        "workoutTargetTypeId": 4,
        "workoutTargetTypeKey": "heart.rate.zone",
    }
    assert step["secondaryTargetValueOne"] == 145.0
    assert step["secondaryTargetValueTwo"] == 155.0

    swimming = workout_dsl.parse_workout("8x (100m CSS-2s / 20s rest)", "swimming", thresholds)
    swim_payload = build_garmin_workout("Swim", swimming)
    group = swim_payload["workoutSegments"][0]["workoutSteps"][0]
    swim, rest = group["workoutSteps"]
    assert swim["endCondition"] == {"conditionTypeId": 3, "conditionTypeKey": "distance"}
    assert swim["endConditionValue"] == 100.0
    assert swim["targetType"]["workoutTargetTypeKey"] == "no.target"
    assert swim["secondaryTargetType"] == {
        "workoutTargetTypeId": 6,
        "workoutTargetTypeKey": "pace.zone",
    }
    assert swim["secondaryTargetValueOne"] == pytest.approx(100 / 98 * 0.97, abs=1e-6)
    assert rest["stepType"]["stepTypeKey"] == "rest"

    with pytest.raises(ValueError):
        build_garmin_workout("Gym", workout_dsl.parse_workout("25m Z1", "strength"))


def test_garmin_workout_preserves_explicit_power_range_and_resolves_zone():
    thresholds = workout_dsl.Thresholds(ftp_watts=230)
    explicit = workout_dsl.parse_workout("45m 150–170 Вт", "cycling", thresholds)
    assert explicit.primary.power_range_watts == (150.0, 170.0)
    assert explicit.primary.power_watts == 160.0
    payload = build_garmin_workout("Range", explicit)
    step = payload["workoutSegments"][0]["workoutSteps"][0]
    assert step["targetType"] == {
        "workoutTargetTypeId": 2, "workoutTargetTypeKey": "power.zone",
    }
    assert step["targetValueOne"] == 150.0
    assert step["targetValueTwo"] == 170.0

    zone = workout_dsl.parse_workout("45m Z2", "cycling", thresholds)
    assert zone.primary.power_range_watts is None
    assert zone.primary.power_watts == pytest.approx(161.0)
    zone_step = build_garmin_workout("Zone", zone)["workoutSegments"][0]["workoutSteps"][0]
    assert zone_step["targetType"]["workoutTargetTypeKey"] == "power.zone"
    assert zone_step["targetValueOne"] == round(161 * 0.95, 1)
    assert zone_step["targetValueTwo"] == round(161 * 1.05, 1)

    with pytest.raises(workout_dsl.WorkoutDslError):
        workout_dsl.parse_workout("45m 170-150W", "cycling", thresholds)


def test_garmin_connect_refreshes_rejected_token():
    calls: list[str] = []

    def handle(request: httpx.Request) -> httpx.Response:
        calls.append(f"{request.method} {request.url.host}{request.url.path}")
        if request.url.host == "diauth.garmin.com":
            assert request.url.path == "/di-oauth2-service/oauth/token"
            return httpx.Response(
                200, json={"access_token": "fresh-token", "refresh_token": "fresh-refresh"}
            )
        if request.headers.get("Authorization") == "Bearer synthetic-access-token":
            return httpx.Response(401)
        assert request.headers.get("Authorization") == "Bearer fresh-token"
        return httpx.Response(200, json={"displayName": "Synthetic"})

    with garmin_connect.GarminConnectClient(
        json.dumps(TOKEN), transport=httpx.MockTransport(handle)
    ) as client:
        assert client.validate() == {"displayName": "Synthetic"}
        assert json.loads(client.dumps())["di_token"] == "fresh-token"
    assert calls == [
        "GET connectapi.garmin.com/userprofile-service/socialProfile",
        "POST diauth.garmin.com/di-oauth2-service/oauth/token",
        "GET connectapi.garmin.com/userprofile-service/socialProfile",
    ]


def test_direct_garmin_token_lifecycle(client, test_app, signup, database):
    owner, mine = signup("direct-owner")
    _, other = signup("direct-other")
    test_app.state.settings = replace(
        test_app.state.settings, garmin_vault_key=Fernet.generate_key().decode()
    )

    def handle(request: httpx.Request) -> httpx.Response:
        assert request.url.host == "connectapi.garmin.com"
        assert request.headers["Authorization"] == "Bearer synthetic-access-token"
        if request.url.path == "/userprofile-service/socialProfile":
            return httpx.Response(200, json={"displayName": "Owner"})
        return httpx.Response(404)

    test_app.state.garmin_connect_transport = httpx.MockTransport(handle)
    assert client.get(DIRECT, headers=mine).json() == {
        "available": True,
        "connected": False,
        "updated_at": None,
    }
    bad = client.put(DIRECT, headers=mine, json={"token": "not-a-token-secret"})
    assert bad.status_code == 422 and "not-a-token-secret" not in bad.text
    connected = client.put(DIRECT, headers=mine, json={"token": token_blob()})
    assert connected.status_code == 200, connected.text
    assert connected.json()["available"] and connected.json()["connected"]
    assert connected.json()["updated_at"]
    assert client.get(DIRECT, headers=other).json()["connected"] is False
    with database.connect() as db:
        cipher = db.scalar(
            text("SELECT ciphertext FROM garmin_connect_tokens WHERE owner_id=:id"),
            {"id": owner},
        )
        assert cipher and b"synthetic-access-token" not in cipher
    assert client.delete(DIRECT, headers=mine).status_code == 204
    assert client.get(DIRECT, headers=mine).json()["connected"] is False


def test_direct_garmin_login_and_mfa_are_per_user(
    client, test_app, signup, monkeypatch, database
):
    owner, mine = signup("direct-login")
    _, other = signup("direct-login-other")
    test_app.state.settings = replace(
        test_app.state.settings, garmin_vault_key=Fernet.generate_key().decode()
    )
    calls: list[tuple[str, ...]] = []

    class FakeClient:
        def __init__(self) -> None:
            self.token_json = json.dumps(TOKEN)

        def dumps(self) -> str:
            return self.token_json

        def connectapi(self, path: str) -> dict[str, str]:
            assert path == "/userprofile-service/socialProfile"
            return {"displayName": "Synthetic"}

    class FakeGarmin:
        def __init__(self, email: str, password: str, return_on_mfa: bool = False) -> None:
            assert return_on_mfa is True
            self.email = email
            self.password = password
            self.client = FakeClient()
            calls.append(("init", email, password))

        def login(self):
            if self.password != "good-password":
                raise GarminConnectAuthenticationError("bad credentials")
            if self.email == "mfa@example.org":
                return "needs_mfa", {"state": "mfa"}
            return None, None

        def resume_login(self, state, code: str):
            if state != {"state": "mfa"} or code != "654321":
                raise GarminConnectAuthenticationError("bad code")
            self.client.token_json = json.dumps({**TOKEN, "di_token": "mfa-access-token"})
            return None, None

    monkeypatch.setattr(garmin_connect_login, "Garmin", FakeGarmin)
    path = ROOT + "/garmin/direct"
    bad = client.post(
        path + "/login", headers=mine,
        json={"email": "a@example.org", "password": "wrong-password"},
    )
    assert bad.status_code == 422 and "wrong-password" not in bad.text
    good = client.post(
        path + "/login", headers=mine,
        json={"email": "a@example.org", "password": "good-password"},
    )
    assert good.status_code == 200, good.text
    assert good.json()["connected"] is True and good.json()["mfa_required"] is False
    assert "good-password" not in good.text
    assert client.get(path, headers=other).json()["connected"] is False
    with database.connect() as db:
        cipher = db.scalar(
            text("SELECT ciphertext FROM garmin_connect_tokens WHERE owner_id=:id"),
            {"id": owner},
        )
        assert cipher and b"good-password" not in cipher

    start = client.post(
        path + "/login", headers=other,
        json={"email": "mfa@example.org", "password": "good-password"},
    )
    assert start.status_code == 200, start.text
    data = start.json()
    assert data["mfa_required"] is True and data["connected"] is False
    challenge = data["challenge_id"]
    assert client.post(
        path + "/mfa", headers=mine,
        json={"challenge_id": challenge, "code": "654321"},
    ).status_code == 422
    assert client.post(
        path + "/mfa", headers=other,
        json={"challenge_id": challenge, "code": "000000"},
    ).status_code == 422
    again = client.post(
        path + "/login", headers=other,
        json={"email": "mfa@example.org", "password": "good-password"},
    )
    finish = client.post(
        path + "/mfa", headers=other,
        json={"challenge_id": again.json()["challenge_id"], "code": "654321"},
    )
    assert finish.status_code == 200, finish.text
    assert finish.json()["connected"] is True
    assert client.get(path, headers=other).json()["connected"] is True


def test_garmin_plan_curates_power_zones_from_numeric_and_nested_fields():
    from endurance_api.services import garmin_plan

    raw = {
        "workoutName": "W27 LT1 4x9 190W",
        "sportType": {"sportTypeKey": "cycling"},
        "workoutSegments": [{
            "workoutSteps": [
                {
                    "stepType": {"stepTypeKey": "warmup"},
                    "endCondition": {"conditionTypeKey": "time"},
                    "endConditionValue": 900,
                    "targetType": {"workoutTargetTypeKey": "power.zone"},
                    "targetValueOne": 140,
                    "targetValueTwo": 160,
                },
                {
                    "stepType": {"stepTypeKey": "interval"},
                    "endCondition": {"conditionTypeKey": "time"},
                    "endConditionValue": 540,
                    "targetType": {
                        "workoutTargetTypeKey": "power.zone", "zoneNumber": 4,
                    },
                },
                {
                    "stepType": {"stepTypeKey": "recovery"},
                    "endCondition": {"conditionTypeKey": "time"},
                    "endConditionValue": 180,
                    "targetType": {"workoutTargetTypeKey": "heart.rate.zone"},
                    "zoneNumber": "2",
                },
            ],
        }],
    }
    workout = garmin_plan.curate_workout({}, raw)
    assert [step["target"] for step in workout["steps"]] == ["140–160 W", "Power Z4", "HR Z2"]


def test_garmin_calendar_workout_details(client, test_app, signup):
    _, mine = signup("direct-details")
    _, other = signup("direct-details-other")
    test_app.state.settings = replace(
        test_app.state.settings, garmin_vault_key=Fernet.generate_key().decode()
    )

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/userprofile-service/socialProfile":
            return httpx.Response(200, json={"displayName": "Owner"})
        if request.method == "POST" and request.url.path == "/graphql-gateway/graphql":
            query = json.loads(request.content)["query"]
            assert "workoutScheduleSummariesScalar" in query
            return httpx.Response(200, json={"data": {"workoutScheduleSummariesScalar": [
                {
                    "scheduleDate": "2026-12-22", "workoutId": 501,
                    "workoutName": "W27 Easy 75min 160W",
                },
                {
                    "scheduleDate": "2026-12-23", "workoutId": 502,
                    "workoutName": "Other day",
                },
            ]}})
        if request.url.path == "/workout-service/workout/501":
            return httpx.Response(200, json={
                "workoutId": 501,
                "workoutName": "W27 Easy 75min 160W",
                "sportType": {"sportTypeId": 2, "sportTypeKey": "cycling"},
                "estimatedDurationInSecs": 4500,
                "workoutSegments": [{
                    "segmentOrder": 1,
                    "workoutSteps": [
                        {
                            "type": "ExecutableStepDTO", "stepOrder": 1,
                            "stepType": {"stepTypeKey": "warmup"},
                            "endCondition": {"conditionTypeKey": "time"},
                            "endConditionValue": 300,
                            "targetType": {"workoutTargetTypeKey": "no.target"},
                        },
                        {
                            "type": "RepeatGroupDTO", "stepOrder": 2,
                            "numberOfIterations": 4,
                            "workoutSteps": [{
                                "type": "ExecutableStepDTO", "stepOrder": 3,
                                "stepType": {"stepTypeKey": "interval"},
                                "endCondition": {"conditionTypeKey": "time"},
                                "endConditionValue": 540,
                                "targetType": {"workoutTargetTypeKey": "power.between"},
                                "targetValueOne": 190,
                                "targetValueTwo": 210,
                            }],
                        },
                    ],
                }],
            })
        return httpx.Response(404)

    test_app.state.garmin_connect_transport = httpx.MockTransport(handle)
    path = ROOT + "/garmin/calendar/workouts"
    assert client.put(DIRECT, headers=mine, json={"token": token_blob()}).status_code == 200
    assert client.get(path, headers=other, params={"day": "2026-12-22"}).status_code == 409
    result = client.get(path, headers=mine, params={"day": "2026-12-22"})
    assert result.status_code == 200, result.text
    body = result.json()
    assert body["day"] == "2026-12-22" and len(body["workouts"]) == 1
    workout = body["workouts"][0]
    assert workout["name"] == "W27 Easy 75min 160W"
    assert workout["sport"] == "bike" and workout["duration_sec"] == 4500.0
    assert workout["steps"][0]["step_type"] == "warmup"
    repeat = workout["steps"][1]
    assert repeat["kind"] == "repeat" and repeat["repeat"] == 4
    assert repeat["steps"][0]["duration_sec"] == 540.0
    assert repeat["steps"][0]["target"] == "190–210 W"


def test_direct_garmin_delivery_is_idempotent_and_cleans_up_old_workout(
    client, test_app, signup
):
    owner, mine = signup("direct-send")
    _, other = signup("direct-send-other")
    test_app.state.settings = replace(
        test_app.state.settings, garmin_vault_key=Fernet.generate_key().decode()
    )
    plan = make_plan(client, mine)["id"]
    workout = add_workout(
        client, mine, plan, day="2026-12-07", sport="cycling",
        dsl="5x (4m 200W / 2m 120W)", name="Intervals",
    ).json()
    single = add_workout(
        client, mine, plan, day="2026-12-16", sport="running",
        dsl="30m 4:30/km", name="Tempo",
    ).json()
    calls: list[tuple[str, str, dict | None]] = []
    ids = {"upload": 501, "schedule": 9001}

    def handle(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        calls.append((request.method, request.url.path, body))
        if request.url.path == "/userprofile-service/socialProfile":
            return httpx.Response(200, json={"displayName": "Owner"})
        if request.method == "POST" and request.url.path == "/workout-service/workout":
            workout_id = ids["upload"]
            ids["upload"] += 1
            return httpx.Response(200, json={"workoutId": workout_id})
        if request.method == "POST" and request.url.path.startswith("/workout-service/schedule/"):
            scheduled = ids["schedule"]
            ids["schedule"] += 1
            return httpx.Response(200, json={"scheduledWorkoutId": scheduled})
        if request.method == "DELETE" and request.url.path.startswith(
            ("/workout-service/schedule/", "/workout-service/workout/")
        ):
            return httpx.Response(204)
        if request.method == "POST" and request.url.path == "/graphql-gateway/graphql":
            return httpx.Response(
                200, json={"data": {"workoutScheduleSummariesScalar": []}}
            )
        raise AssertionError(f"{request.method} {request.url.path}")

    test_app.state.garmin_connect_transport = httpx.MockTransport(handle)
    week_path = "/api/v1/calendar/week/garmin"
    params = {"date": "2026-12-07", "timezone": "UTC", "plan_id": plan}
    assert client.post(week_path, params=params, headers=mine).status_code == 409
    assert client.put(DIRECT, headers=mine, json={"token": token_blob()}).status_code == 200

    first = client.post(week_path, params=params, headers=mine)
    assert first.status_code == 200, first.text
    assert first.json() == {"sent": 1, "skipped": 0, "failed": 0, "total": 1}
    uploads = [call for call in calls if call[1] == "/workout-service/workout"]
    assert len(uploads) == 1
    body = uploads[0][2]
    assert body is not None
    assert body["sportType"]["sportTypeId"] == 2
    step = body["workoutSegments"][0]["workoutSteps"][0]
    assert step["type"] == "RepeatGroupDTO"
    assert step["numberOfIterations"] == 5
    assert calls[-1][1] == "/workout-service/schedule/501"
    assert calls[-1][2] == {"date": "2026-12-07"}

    before = len(calls)
    second = client.post(week_path, params=params, headers=mine)
    assert second.status_code == 200 and second.json()["sent"] == 1
    assert len(calls) == before

    base = f"/api/v1/calendar/{owner}/plans/{plan}/workouts/{workout['id']}"
    applied = client.post(
        base + "/apply", headers=mine,
        json={"version": workout["updated_at"], "dsl": "40m 180W", "date": "2026-12-08"},
    )
    assert applied.status_code == 200, applied.text
    updated = client.post(week_path, params=params, headers=mine)
    assert updated.status_code == 200 and updated.json()["sent"] == 1
    paths = [(method, path) for method, path, _ in calls[before:]]
    assert ("DELETE", "/workout-service/schedule/9001") in paths
    assert ("DELETE", "/workout-service/workout/501") in paths
    assert ("POST", "/workout-service/workout") in paths
    assert ("POST", "/workout-service/schedule/502") in paths
    assert client.post(week_path, params=params, headers=other).status_code == 404

    query = {"version": single["updated_at"], "acknowledge_warnings": "true"}
    sent = client.post(base.replace(str(workout["id"]), single["id"]) + "/device/garmin",
                       params=query, headers=mine)
    assert sent.status_code == 200, sent.text
    assert sent.json()["idempotent"] is False
    again = client.post(base.replace(str(workout["id"]), single["id"]) + "/device/garmin",
                        params=query, headers=mine)
    assert again.status_code == 200 and again.json()["idempotent"] is True
    assert client.post(base.replace(str(workout["id"]), single["id"]) + "/device/garmin",
                       params=query, headers=other).status_code == 403


def test_direct_garmin_auto_syncs_calendar_and_proposal_changes(
    client, test_app, signup
):
    owner, mine = signup("direct-auto")
    test_app.state.settings = replace(
        test_app.state.settings, garmin_vault_key=Fernet.generate_key().decode()
    )
    plan = make_plan(client, mine)["id"]
    calls: list[tuple[str, str, dict | None]] = []
    ids = {"upload": 600, "schedule": 7000}
    fail_delete = {"value": False}

    def handle(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        calls.append((request.method, request.url.path, body))
        if request.url.path == "/userprofile-service/socialProfile":
            return httpx.Response(200, json={"displayName": "Owner"})
        if request.method == "POST" and request.url.path == "/workout-service/workout":
            workout_id = ids["upload"]
            ids["upload"] += 1
            return httpx.Response(200, json={"workoutId": workout_id})
        if request.method == "POST" and request.url.path.startswith(
            "/workout-service/schedule/"
        ):
            scheduled_id = ids["schedule"]
            ids["schedule"] += 1
            return httpx.Response(200, json={"workoutScheduleId": scheduled_id})
        if request.method == "DELETE" and request.url.path.startswith(
            ("/workout-service/schedule/", "/workout-service/workout/")
        ):
            if fail_delete["value"]:
                return httpx.Response(500)
            return httpx.Response(204)
        if request.method == "POST" and request.url.path == "/graphql-gateway/graphql":
            return httpx.Response(
                200, json={"data": {"workoutScheduleSummariesScalar": []}}
            )
        raise AssertionError(f"{request.method} {request.url.path}")

    test_app.state.garmin_connect_transport = httpx.MockTransport(handle)
    assert client.put(DIRECT, headers=mine, json={"token": token_blob()}).status_code == 200
    base = f"/api/v1/calendar/{owner}/plans/{plan}"
    day = "2026-12-21"
    added = client.post(
        base + "/entries", headers=mine,
        json={"request_id": str(uuid4()), "entries": [{
            "name": "Вело: выносливость Z2, 45 мин", "sport": "cycling",
            "dsl": "45m Z2", "date": day,
        }]},
    )
    assert added.status_code == 201, added.text
    uploads = [call for call in calls if call[:2] == ("POST", "/workout-service/workout")]
    schedules = [call for call in calls if call[0] == "POST" and
                 call[1].startswith("/workout-service/schedule/")]
    assert len(uploads) == 1 and len(schedules) == 1
    assert schedules[0][1:] == ("/workout-service/schedule/600", {"date": day})
    upload_body = uploads[0][2]
    assert upload_body is not None
    assert upload_body["sportType"]["sportTypeKey"] == "cycling"
    assert upload_body["workoutSegments"][0]["workoutSteps"][0]["targetType"] == {
        "workoutTargetTypeId": 4, "workoutTargetTypeKey": "heart.rate.zone",
    }
    with test_app.state.engine.connect() as connection:
        stored = connection.scalar(
            text("""SELECT scheduled_workout_id FROM garmin_connect_deliveries
                    WHERE owner_id=:owner"""), {"owner": owner}
        )
    assert stored == 7000

    workouts = client.get(f"/api/v1/plans/{plan}/workouts", headers=mine).json()["workouts"]
    row = workouts[0]
    before_edit = len(calls)
    changed = client.post(
        f"{base}/workouts/{row['id']}/apply", headers=mine,
        json={"version": row["updated_at"], "dsl": "50m Z2", "date": day},
    )
    assert changed.status_code == 200, changed.text
    edit_paths = [(method, path) for method, path, _ in calls[before_edit:]]
    assert ("DELETE", "/workout-service/schedule/7000") in edit_paths
    assert ("DELETE", "/workout-service/workout/600") in edit_paths
    assert ("POST", "/workout-service/workout") in edit_paths
    assert ("POST", "/workout-service/schedule/601") in edit_paths
    assert ("DELETE", "/workout-service/workout/601") not in edit_paths

    with Session(test_app.state.engine) as db, db.begin():
        proposal = ai_proposals.propose_for_owner(
            db,
            UUID(owner),
            ai_proposals.PlanWeek(
                operation="plan_week",
                plan_id=UUID(plan),
                items=[ai_proposals.WeekWorkoutItem(
                    scheduled_date=date(2026, 12, 22), sport="cycling",
                    name="Auto proposal ride", workout_dsl="45m Z2",
                )],
            ),
        )
    before_proposal = len(calls)
    applied = client.post(
        f"/api/v1/ai/proposals/{proposal['id']}/apply", headers=mine
    )
    assert applied.status_code == 200, applied.text
    proposal_paths = [(method, path) for method, path, _ in calls[before_proposal:]]
    assert ("POST", "/workout-service/workout") in proposal_paths
    assert ("POST", "/workout-service/schedule/602") in proposal_paths

    workouts = client.get(f"/api/v1/plans/{plan}/workouts", headers=mine).json()["workouts"]
    row = next(item for item in workouts if item["id"] == row["id"])
    before_rest = len(calls)
    rested = client.post(
        f"{base}/workouts/{row['id']}/apply", headers=mine,
        json={"version": row["updated_at"], "skip": True},
    )
    assert rested.status_code == 200, rested.text
    rest_paths = [(method, path) for method, path, _ in calls[before_rest:]]
    assert ("DELETE", "/workout-service/schedule/7001") in rest_paths
    assert ("DELETE", "/workout-service/workout/601") in rest_paths
    with test_app.state.engine.connect() as connection:
        remaining = connection.scalar(
            text("""SELECT count(*) FROM garmin_connect_deliveries
                    WHERE owner_id=:owner AND workout_id=:workout"""),
            {"owner": owner, "workout": row["id"]},
        )
    assert remaining == 0

    proposal_row = next(
        item for item in workouts if item["name"] == "Auto proposal ride"
    )
    with Session(test_app.state.engine) as db, db.begin():
        strength_proposal = ai_proposals.propose_for_owner(
            db,
            UUID(owner),
            ai_proposals.EditWorkout(
                operation="edit_workout",
                plan_id=UUID(plan),
                workout_id=UUID(proposal_row["id"]),
                name="Gym",
                sport="strength",
                workout_dsl="25m Z1",
            ),
        )
    before_strength = len(calls)
    strength_applied = client.post(
        f"/api/v1/ai/proposals/{strength_proposal['id']}/apply", headers=mine
    )
    assert strength_applied.status_code == 200, strength_applied.text
    strength_paths = [(method, path) for method, path, _ in calls[before_strength:]]
    assert ("DELETE", "/workout-service/schedule/7002") in strength_paths
    assert ("DELETE", "/workout-service/workout/602") in strength_paths

    extra = client.post(
        base + "/entries", headers=mine,
        json={"request_id": str(uuid4()), "entries": [{
            "name": "Deleted retry", "sport": "cycling", "dsl": "30m Z2",
            "date": "2026-12-23",
        }]},
    )
    assert extra.status_code == 201, extra.text
    workouts = client.get(f"/api/v1/plans/{plan}/workouts", headers=mine).json()["workouts"]
    extra_row = next(item for item in workouts if item["name"] == "Deleted retry")
    fail_delete["value"] = True
    skipped_extra = client.post(
        f"{base}/workouts/{extra_row['id']}/apply", headers=mine,
        json={"version": extra_row["updated_at"], "skip": True},
    )
    assert skipped_extra.status_code == 200, skipped_extra.text
    with test_app.state.engine.connect() as connection:
        cleanup_status = connection.scalar(
            text("""SELECT status FROM garmin_connect_deliveries
                    WHERE owner_id=:owner AND workout_id=:workout"""),
            {"owner": owner, "workout": extra_row["id"]},
        )
    assert cleanup_status == "error"

    fail_delete["value"] = False
    before_retry = len(calls)
    retried = client.post(
        base + "/entries", headers=mine,
        json={"request_id": str(uuid4()), "entries": [{
            "name": "After retry", "sport": "cycling", "dsl": "30m Z2",
            "date": "2026-12-24",
        }]},
    )
    assert retried.status_code == 201, retried.text
    retry_paths = [(method, path) for method, path, _ in calls[before_retry:]]
    assert ("DELETE", "/workout-service/schedule/7003") in retry_paths
    assert ("DELETE", "/workout-service/workout/603") in retry_paths
    assert ("POST", "/workout-service/schedule/604") in retry_paths
    with test_app.state.engine.connect() as connection:
        cleaned_up = connection.scalar(
            text("""SELECT count(*) FROM garmin_connect_deliveries
                    WHERE owner_id=:owner AND workout_id=:workout"""),
            {"owner": owner, "workout": extra_row["id"]},
        )
    assert cleaned_up == 0
