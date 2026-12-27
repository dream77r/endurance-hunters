import base64
import json
from dataclasses import replace
from uuid import uuid4

import httpx
from test_planning_guardrails import add_workout, make_plan

ROOT = "/api/v1/integrations"
OW = ROOT + "/open-wearables"


def test_garmin_first_connection_is_private_and_reusable(client, test_app, signup):
    _, mine = signup("garmin-new")
    _, other = signup("garmin-other")
    remote = str(uuid4())
    test_app.state.settings = replace(
        test_app.state.settings, wearables_url="https://ow.invalid", wearables_key="sample"
    )
    tags = []
    ready = False

    def handle(req):
        path = req.url.path
        if path.endswith("/oauth/providers"):
            return httpx.Response(
                200,
                json=[
                    dict(
                        provider="garmin",
                        name="Garmin",
                        has_cloud_api=True,
                        is_enabled=True,
                        credentials_configured=ready,
                    )
                ],
            )
        if path.endswith("/users") and req.method == "POST":
            tag = json.loads(req.content)["external_user_id"]
            tags.append(tag)
            return httpx.Response(201, json={"id": remote, "external_user_id": tag})
        if path.endswith("/connections"):
            assert remote in path
            return httpx.Response(200, json=[])
        assert path.endswith("/garmin/authorize") and req.url.params["user_id"] == remote
        return httpx.Response(200, json={"authorization_url": "https://connect.garmin.com/auth"})

    test_app.state.wearables_transport = httpx.MockTransport(handle)
    assert client.get(ROOT + "/garmin/status", headers=mine).json()["ready"] is False
    assert client.post(OW + "/connect/garmin", headers=mine).status_code == 409
    assert tags == []
    ready = True
    for _ in range(2):
        assert client.post(OW + "/connect/garmin", headers=mine).status_code == 200
    assert len(tags) == 1
    assert client.get(OW + "/status", headers=mine).json() == {"linked": True}
    assert client.get(OW + "/status", headers=other).json() == {"linked": False}


def test_garmin_wellness_file_replay_and_missing(client, signup):
    _, mine = signup("garmin-file")
    _, other = signup("garmin-file-other")
    day = "2026-12-02"
    rows = [
        dict(calendarDate=day, totalSteps=3456, restingHeartRate=48),
        dict(
            calendarDate=day,
            lightSleepSeconds=14400,
            deepSleepSeconds=3600,
            remSleepSeconds=7200,
            awakeSleepSeconds=1200,
        ),
    ]
    for count in ["created", "unchanged"]:
        response = client.post(
            ROOT + "/garmin/wellness-file",
            headers=mine,
            files={"file": ("daily.json", json.dumps(rows), "application/json")},
        )
        assert response.status_code == 200
        assert response.json()[count] == 7

    def metrics(headers):
        return client.get("/api/v1/state-window", headers=headers, params={"date": day}).json()[
            "metrics"
        ]

    assert metrics(mine)["sleep_duration_minutes"]["value"] == 420
    assert metrics(mine)["resting_heart_rate_bpm"]["provider"] == "garmin"
    assert metrics(mine)["hrv_rmssd_ms"] is None
    assert metrics(other)["steps"] is None
    assert client.get(ROOT + "/garmin/metrics", headers=other, params={"day": day}).json() == {}
    assert (
        client.get(ROOT + "/garmin/metrics", headers=mine, params={"day": day}).json()["steps"]
        == 3456
    )


def test_send_owned_planned_fit_to_intervals_once_per_event(client, test_app, signup):
    owner, mine = signup("garmin-send")
    _, other = signup("garmin-send-other")
    plan = make_plan(client, mine)["id"]
    w = add_workout(client, mine, plan, day="2026-12-03", sport="running").json()
    path = f"/api/v1/calendar/{owner}/plans/{plan}/workouts/{w['id']}/device/intervals"
    ids = []

    def handle(req):
        assert (
            req.url.path == "/api/v1/athlete/0/events/bulk" and req.url.params["upsert"] == "true"
        )
        (event,) = json.loads(req.content)
        ids.append(event["external_id"])
        assert base64.b64decode(event["file_contents_base64"])[8:12] == b".FIT"
        assert event["start_date_local"] == "2026-12-03T00:00:00"
        return httpx.Response(200, json=[dict(id=123, external_id=ids[-1])])

    test_app.state.intervals_transport = httpx.MockTransport(handle)
    body = {"api_key": "sample"}
    q = {"version": w["updated_at"]}
    assert client.post(path, headers=other, params=q, json=body).status_code == 403
    assert (
        client.post(
            path, headers=mine, params={"version": "2020-01-01T00:00:00Z"}, json=body
        ).status_code
        == 409
    )
    for _ in range(2):
        assert client.post(path, headers=mine, params=q, json=body).json() == {"event_id": 123}
    assert len(ids) == 2 and ids[0] == ids[1]


def test_personal_key_scoped_sync(client, test_app, signup):
    from uuid import UUID

    owner, mine = signup("garmin-personal")
    _, other = signup("garmin-personal-other")
    path = ROOT + "/garmin/personal"
    day = "2026-12-03"
    body = {"api_key": "my-sample", "oldest": day, "newest": day}
    assert client.post(path, headers=mine, json=body).status_code == 403
    test_app.state.settings = replace(test_app.state.settings, garmin_personal_owner=UUID(owner))

    def handle(req):
        assert req.url.host == "personal.connectapi.garmin.com"
        if req.method == "POST":
            assert req.headers["Authorization"] == "ApiKey my-sample"
            return httpx.Response(200, text="sample.token.value")
        assert req.headers["Authorization"] == "Bearer sample.token.value"
        if "/hrv-service/hrv/daily/" in req.url.path:
            assert req.url.path.endswith(f"/{day}/{day}")
            return httpx.Response(
                200,
                json={
                    "hrvSummaries": [
                        {
                            "calendarDate": day,
                            "lastNightAvg": 53,
                            "weeklyAvg": 62,
                            "lastNight5MinHigh": 90,
                        }
                    ]
                },
            )
        if req.url.path.endswith("/daily"):
            return httpx.Response(
                200,
                json={
                    "calendarDate": day,
                    "restingHeartRate": 47,
                    "minHeartRate": 41,
                    "maxHeartRate": 162,
                    "averageSpo2": 97.5,
                    "bodyBatteryAtWakeTime": 74,
                    "avgWakingRespirationValue": 15.3,
                },
            )
        if req.url.path.endswith("dailySleepSummariesByDate"):
            return httpx.Response(200, json=[{"calendarDate": day, "sleepTimeSeconds": 21600}])
        if req.url.path.startswith("/weight-service/weight/all/"):
            return httpx.Response(200, json=[{"calendarDate": day, "weight": 72.3}])
        assert req.url.path.endswith("/search/activities")
        return httpx.Response(
            200,
            json=[
                dict(
                    activityId=42,
                    activityName="Run",
                    activityType={"typeKey": "running"},
                    duration=1800,
                    startTimeGMT=day + " 09:00:00",
                )
            ],
        )

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    assert client.post(path, headers=other, json=body).status_code == 403
    for changes, workouts in [("created", "imported"), ("unchanged", "existing")]:
        result = client.post(path, headers=mine, json=body)
        assert result.status_code == 200, result.text
        assert result.json()["hrv_nights"] == 1
        morning = client.get("/api/v1/state-window", headers=mine,
                             params={"date": day, "morning": True}).json()
        assert morning["freshness"]["hrv"]["local_date"] == day
        assert morning["freshness"]["hrv"]["provider"] == "garmin"
        assert result.json()[changes] == 9
        history = client.get("/api/v1/thresholds", headers=mine).json()["thresholds"]
        assert len(history) == 1 and history[0]["value"] == 72.3
        assert result.json()["workouts"][workouts] == 1
    metrics = client.get(ROOT + "/garmin/metrics", headers=mine, params={"day": day}).json()
    assert metrics["hrv_rmssd_ms"] == 53 and "hrv_sdnn_ms" not in metrics
    assert metrics["body_battery_at_wake"] == 74
    assert metrics["avg_spo2_pct"] == 97.5
    assert metrics["min_heart_rate_bpm"] == 41 and metrics["max_heart_rate_bpm"] == 162


def test_optional_hrv_endpoint_preserves_other_data():
    from datetime import date

    from endurance_api.integrations.garmin_personal import fetch

    day = date(2026, 12, 1)
    for status in (204, 403, 503):

        def handle(req, status=status):
            if req.method == "POST":
                return httpx.Response(200, text="test-token")
            if req.url.path.startswith("/hrv-service/"):
                return httpx.Response(status)
            if req.url.path.endswith("/daily"):
                return httpx.Response(200, json={"calendarDate": str(day), "totalSteps": 100})
            return httpx.Response(200, json=[])

        with httpx.Client(
            base_url="https://test.invalid", transport=httpx.MockTransport(handle)
        ) as c:
            rows, workouts, unavailable = fetch(c, "test", day, day)
        assert rows == [{"calendarDate": str(day), "totalSteps": 100}]
        assert workouts == []
        assert unavailable == (status != 204)


def test_profile_key_and_daily_reports(client, test_app, signup, database):
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    owner, mine = signup("garmin-vault")
    _, other = signup("garmin-vault-other")
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=UUID(owner),
        garmin_vault_key=Fernet.generate_key().decode(),
    )
    day = "2026-12-03"
    path = ROOT + "/garmin"
    window = dict(oldest=day, newest=day, extended=True)
    heart = {"calendarDate": day, "heartRateValues": [[1796000000000, 76]]}

    def handle(req):
        if req.method == "POST":
            assert req.headers["Authorization"] == "ApiKey test-key"
            return httpx.Response(200, text="access-token")
        if req.url.path.endswith("dailyHeartRate"):
            return httpx.Response(200, json=heart)
        if req.url.path.endswith("/usersummary/daily"):
            return httpx.Response(200, json={"calendarDate": day, "totalSteps": 1500})
        if req.url.path.endswith("/activities") or req.url.path.endswith("ByDate"):
            return httpx.Response(200, json=[])
        return httpx.Response(404)

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    assert client.post(path + "/personal", headers=mine, json=window).status_code == 409
    for extra in [dict(api_key="test-key", remember_key=True), {}]:
        res = client.post(path + "/personal", headers=mine, json=window | extra)
        assert res.status_code == 200, res.text
        assert res.json()["report_count"] == 2
        status = client.get(path + "/status", headers=mine).json()
        assert status["saved_key"] and "test-key" not in str(status)
    with database.connect() as db:
        cipher = db.scalar(
            text("SELECT ciphertext FROM garmin_keys WHERE owner_id=:id"), {"id": owner}
        )
        assert cipher and b"test-key" not in cipher
    from endurance_api.services.garmin_schedule import run_due

    schedule = path + "/schedule"
    option = {"enabled": True, "timezone": "Europe/Moscow"}
    assert client.put(schedule, headers=other, json=option).status_code == 403
    assert client.put(schedule, headers=mine, json=option).status_code == 204
    run_due(test_app)
    with database.begin() as db:
        assert db.scalar(
            text("SELECT next_sync > now() FROM garmin_keys WHERE owner_id=:id"), {"id": owner}
        )
        db.execute(text("UPDATE garmin_keys SET next_sync=now() WHERE owner_id=:id"), {"id": owner})
    run_due(test_app)
    with database.connect() as db:
        assert db.scalar(
            text("SELECT detailed_day IS NOT NULL FROM garmin_keys WHERE owner_id=:id"),
            {"id": owner},
        )
    reports = path + "/reports?day=" + day
    assert client.get(reports, headers=mine).json()["heart_rate"] == heart
    assert client.get(reports, headers=other).status_code == 403
    assert client.post(path + "/personal", headers=other, json=window).status_code == 403
    assert client.delete(path + "/key", headers=other).status_code == 403
    assert client.delete(path + "/key", headers=mine).status_code == 204
    assert client.post(path + "/personal", headers=mine, json=window).status_code == 409
    assert client.get(reports, headers=mine).json()["heart_rate"] == heart


def test_extended_reports_stop_after_garmin_limit():
    from datetime import date

    from endurance_api.integrations.garmin_reports import HealthReports

    calls = []

    def read(path, params):
        calls.append(path)
        if len(calls) == 1:
            return {"values": [0, 47]}
        if len(calls) == 2:
            return None
        httpx.Response(429, request=httpx.Request("GET", "https://test.invalid")).raise_for_status()

    reports = HealthReports()
    reports.collect(date(2026, 12, 4), read)
    assert reports.data == {"heart_rate": {"values": [0, 47]}}
    assert reports.rate_limited and len(calls) == 3


def test_garmin_personal_allow_all(client, test_app, signup):
    from cryptography.fernet import Fernet

    _, first = signup("garmin-all-1")
    _, second = signup("garmin-all-2")
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=None,
        garmin_personal_allow_all=True,
        garmin_vault_key=Fernet.generate_key().decode(),
    )
    for headers in (first, second):
        status = client.get("/api/v1/integrations/garmin/status", headers=headers)
        assert status.status_code == 200
        body = status.json()
        assert body["personal"] is True
        assert body["can_save_key"] is True


def test_garmin_activity_only_fetch_skips_wellness():
    from datetime import date

    from endurance_api.integrations.garmin_personal import fetch

    day = date(2026, 12, 5)
    paths: list[str] = []

    def handle(req):
        if req.method == "POST":
            return httpx.Response(200, text="token")
        paths.append(req.url.path)
        return httpx.Response(200, json=[dict(
            activityId=42,
            activityName="W27 Easy 75min 160W",
            activityType={"typeKey": "cycling"},
            duration=2696,
            movingDuration=2696,
            distance=15720,
            startTimeGMT=f"{day} 06:00:00",
        )])

    with httpx.Client(
        base_url="https://test.invalid", transport=httpx.MockTransport(handle)
    ) as c:
        rows, workouts, unavailable = fetch(
            c, "key", day, day, token_cache={}, activities_only=True
        )
    assert rows == [] and unavailable is False
    assert [row["activityId"] for row in workouts] == [42]
    assert paths == ["/activitylist-service/activities/search/activities"]


def test_garmin_activity_schedule_polls_every_15_minutes_and_honors_429(
    client, test_app, signup, database
):
    from datetime import UTC, datetime
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    from endurance_api.services.garmin_schedule import run_due

    owner, _ = signup("garmin-fast-sync")
    vault_key = Fernet.generate_key().decode()
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=UUID(owner),
        garmin_vault_key=vault_key,
    )
    cipher = Fernet(vault_key).encrypt(UUID(owner).bytes + b"fast-key")
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO garmin_keys(
                owner_id, ciphertext, auto_sync, timezone, next_sync, next_activity_sync
            ) VALUES (
                :id, :cipher, true, 'UTC', now() + interval '6 hours', now()
            )
        """), {"id": owner, "cipher": cipher})
    calls: list[tuple[str, str]] = []

    def handle(req):
        calls.append((req.method, req.url.path))
        if req.method == "POST":
            return httpx.Response(200, text="fast-token")
        if req.url.path.endswith("/search/activities"):
            return httpx.Response(200, json=[dict(
                activityId=777,
                activityName="W27 Easy 75min 160W",
                activityType={"typeKey": "cycling"},
                duration=2696,
                movingDuration=2696,
                distance=15720,
                startTimeGMT=datetime.now(UTC).strftime("%Y-%m-%d 06:00:00"),
            )])
        raise AssertionError(req.url.path)

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    run_due(test_app)
    assert calls == [
        ("POST", "/personalapitoken-service/personal-api/personal-api-key/token"),
        ("GET", "/activitylist-service/activities/search/activities"),
    ]
    with database.connect() as db:
        row = db.execute(text("""
            SELECT next_sync - now() > interval '5 hours' AS full_future,
                   next_activity_sync - now() BETWEEN interval '14 minutes'
                       AND interval '16 minutes' AS activity_future,
                   (SELECT count(*) FROM activities WHERE owner_id=:id) AS activity_count
            FROM garmin_keys WHERE owner_id=:id
        """), {"id": owner}).mappings().one()
    assert row["full_future"] and row["activity_future"] and row["activity_count"] == 1

    calls.clear()
    with database.begin() as db:
        db.execute(text("""
            UPDATE garmin_keys
            SET next_activity_sync=now(), next_sync=now() + interval '5 minutes'
            WHERE owner_id=:id
        """), {"id": owner})

    def limited(req):
        calls.append((req.method, req.url.path))
        return httpx.Response(429, json={"count": 6, "limit": 5, "retryInSeconds": 7200})

    test_app.state.garmin_transport = httpx.MockTransport(limited)
    run_due(test_app)
    assert calls == [("GET", "/activitylist-service/activities/search/activities")]
    with database.connect() as db:
        row = db.execute(text("""
            SELECT next_activity_sync - now() BETWEEN interval '110 minutes'
                       AND interval '130 minutes' AS activity_future,
                   next_sync - now() BETWEEN interval '110 minutes'
                       AND interval '130 minutes' AS full_future,
                   rate_limited_until - now() BETWEEN interval '110 minutes'
                       AND interval '130 minutes' AS pause_future
            FROM garmin_keys WHERE owner_id=:id
        """), {"id": owner}).mappings().one()
    assert row["activity_future"] and row["full_future"] and row["pause_future"]


def test_scheduled_garmin_detailed_429_backs_off_and_skips_duplicate_activity_request(
    client, test_app, signup, database
):
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    from endurance_api.services.garmin_schedule import run_due

    owner, _ = signup("garmin-detailed-429")
    vault_key = Fernet.generate_key().decode()
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=UUID(owner),
        garmin_vault_key=vault_key,
    )
    cipher = Fernet(vault_key).encrypt(UUID(owner).bytes + b"detailed-key")
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO garmin_keys(
                owner_id, ciphertext, auto_sync, timezone, next_sync, next_activity_sync
            ) VALUES (
                :id, :cipher, true, 'UTC', now(), now() + interval '10 minutes'
            )
        """), {"id": owner, "cipher": cipher})
    calls = {"activities": 0, "hrv": 0}

    def handle(req):
        if req.method == "POST":
            return httpx.Response(200, text="detailed-token")
        path = req.url.path
        if path.endswith("/search/activities"):
            calls["activities"] += 1
            return httpx.Response(200, json=[])
        if path.endswith("dailySleepSummariesByDate"):
            return httpx.Response(200, json=[])
        if path.endswith("/usersummary/daily"):
            return httpx.Response(200, json={
                "calendarDate": req.url.params.get("calendarDate"),
                "totalSteps": 100,
            })
        if "/hrv-service/hrv/daily/" in path:
            calls["hrv"] += 1
            if calls["hrv"] == 1:
                return httpx.Response(200, json={"hrvSummaries": []})
            return httpx.Response(429, json={"retryInSeconds": 7200})
        if path.startswith("/weight-service/weight/all/"):
            return httpx.Response(204)
        raise AssertionError(path)

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    run_due(test_app)
    assert calls == {"activities": 1, "hrv": 2}
    with database.connect() as db:
        row = db.execute(text("""
            SELECT next_sync - now() > interval '5 hours' AS full_future,
                   next_activity_sync - now() BETWEEN interval '110 minutes'
                       AND interval '130 minutes' AS activity_backoff,
                   rate_limited_until - now() BETWEEN interval '110 minutes'
                       AND interval '130 minutes' AS pause_backoff,
                   detailed_day = (now() AT TIME ZONE 'UTC')::date - 2 AS pending_detail
            FROM garmin_keys WHERE owner_id=:id
        """), {"id": owner}).mappings().one()
    assert (
        row["full_future"]
        and row["activity_backoff"]
        and row["pause_backoff"]
        and row["pending_detail"]
    ), dict(row)


def test_garmin_retry_after_parses_http_date_and_keeps_long_delay():
    from datetime import UTC, datetime, timedelta
    from email.utils import format_datetime

    from endurance_api.integrations.garmin_reports import retry_after_seconds

    now = datetime(2026, 12, 21, 12, 0, tzinfo=UTC)
    response = httpx.Response(
        429, headers={"Retry-After": format_datetime(now + timedelta(seconds=90))}
    )
    assert retry_after_seconds(response, now=now.timestamp()) == 90
    response = httpx.Response(429, json={"retryInSeconds": 172800})
    assert retry_after_seconds(response, now=now.timestamp()) == 172800
    response = httpx.Response(429, headers={"Retry-After": "0"})
    assert retry_after_seconds(response, now=now.timestamp()) == 0
    response = httpx.Response(429, headers={"Retry-After": "2678400"})
    assert retry_after_seconds(response, now=now.timestamp()) == 2678400
    response = httpx.Response(
        429,
        content=b'{"retryInSeconds": 1e309}',
        headers={"content-type": "application/json"},
    )
    assert retry_after_seconds(response, now=now.timestamp()) is None
    response = httpx.Response(
        429,
        content=b'{"retryInSeconds": ' + b"9" * 400 + b"}",
        headers={"content-type": "application/json"},
    )
    assert retry_after_seconds(response, now=now.timestamp()) == 315360000
    response = httpx.Response(429, headers={"Retry-After": "9" * 5000})
    assert retry_after_seconds(response, now=now.timestamp()) == 315360000


def test_garmin_manual_429_persists_pause(client, test_app, signup, database):
    from datetime import UTC, datetime
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    owner, mine = signup("garmin-manual-429")
    vault_key = Fernet.generate_key().decode()
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=UUID(owner),
        garmin_vault_key=vault_key,
    )
    cipher = Fernet(vault_key).encrypt(UUID(owner).bytes + b"manual-429-key")
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO garmin_keys(
                owner_id, ciphertext, auto_sync, timezone, next_sync, next_activity_sync
            ) VALUES (
                :id, :cipher, true, 'UTC', now() + interval '6 hours',
                now() + interval '15 minutes'
            )
        """), {"id": owner, "cipher": cipher})
    calls: list[str] = []

    def handle(req):
        if req.method == "POST":
            return httpx.Response(200, text="manual-token")
        calls.append(req.url.path)
        return httpx.Response(429, json={"retryInSeconds": 3600})

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    today = datetime.now(UTC).date().isoformat()
    payload = {"oldest": today, "newest": today}
    first = client.post(
        "/api/v1/integrations/garmin/personal", headers=mine, json=payload
    )
    assert first.status_code == 429 and first.headers["Retry-After"] == "3600"
    assert len(calls) == 1
    calls.clear()
    second = client.post(
        "/api/v1/integrations/garmin/personal", headers=mine, json=payload
    )
    assert second.status_code == 429
    assert int(second.headers["Retry-After"]) > 0
    assert calls == []
    with database.connect() as db:
        row = db.execute(text("""
            SELECT rate_limited_until - now() BETWEEN interval '50 minutes'
                       AND interval '70 minutes' AS paused,
                   next_activity_sync - now() BETWEEN interval '50 minutes'
                       AND interval '70 minutes' AS activity_delayed
            FROM garmin_keys WHERE owner_id=:id
        """), {"id": owner}).mappings().one()
    assert row["paused"] and row["activity_delayed"]


def test_garmin_fetch_stops_between_requests_when_pause_appears():
    from datetime import date

    from endurance_api.integrations.garmin_personal import GarminPaused, fetch

    day = date(2026, 12, 5)
    paths: list[str] = []
    paused = False

    def handle(req):
        nonlocal paused
        paths.append(req.url.path)
        if req.method == "POST":
            return httpx.Response(200, text="token")
        paused = True
        return httpx.Response(200, json=[])

    def pause_check():
        return 3600 if paused else None

    with httpx.Client(
        base_url="https://test.invalid", transport=httpx.MockTransport(handle)
    ) as c:
        try:
            fetch(c, "key", day, day, token_cache={}, pause_check=pause_check)
        except GarminPaused as exc:
            assert exc.retry_after == 3600
        else:
            raise AssertionError("expected GarminPaused")
    assert paths == [
        "/personalapitoken-service/personal-api/personal-api-key/token",
        "/sleep-service/sleep/dailySleepSummariesByDate",
    ]


def test_garmin_manual_partial_rate_limit_persists_pause(
    client, test_app, signup, database
):
    from datetime import UTC, datetime
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    owner, mine = signup("garmin-partial-429")
    vault_key = Fernet.generate_key().decode()
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=UUID(owner),
        garmin_vault_key=vault_key,
    )
    cipher = Fernet(vault_key).encrypt(UUID(owner).bytes + b"partial-429-key")
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO garmin_keys(
                owner_id, ciphertext, auto_sync, timezone, next_sync, next_activity_sync
            ) VALUES (
                :id, :cipher, true, 'UTC', now() + interval '6 hours',
                now() + interval '15 minutes'
            )
        """), {"id": owner, "cipher": cipher})

    def handle(req):
        if req.method == "POST":
            return httpx.Response(200, text="partial-token")
        if req.url.path.endswith("dailySleepSummariesByDate"):
            return httpx.Response(200, json=[])
        if req.url.path.endswith("/usersummary/daily"):
            return httpx.Response(200, json={
                "calendarDate": req.url.params.get("calendarDate"),
                "totalSteps": 1,
            })
        if "/hrv-service/hrv/daily/" in req.url.path:
            return httpx.Response(200, json={"hrvSummaries": []})
        if req.url.path.endswith("/search/activities"):
            return httpx.Response(200, json=[])
        if req.url.path.endswith("dailyHeartRate"):
            return httpx.Response(429, json={"retryInSeconds": 3600})
        return httpx.Response(404)

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    today = datetime.now(UTC).date().isoformat()
    res = client.post(
        "/api/v1/integrations/garmin/personal",
        headers=mine,
        json={"oldest": today, "newest": today, "extended": True},
    )
    assert res.status_code == 200 and res.json()["rate_limited"] is True
    with database.connect() as db:
        paused = db.scalar(text("""
            SELECT rate_limited_until > now() + interval '30 minutes'
            FROM garmin_keys WHERE owner_id=:id
        """), {"id": owner})
    assert paused is True


def test_garmin_fetch_shares_token_across_concurrent_workers():
    import threading
    import time
    from concurrent.futures import ThreadPoolExecutor
    from datetime import date

    from endurance_api.integrations.garmin_personal import fetch

    day = date(2026, 12, 5)
    cache: dict[str, tuple[str, float]] = {}
    lock = threading.Lock()
    token_calls = 0

    def handle(req):
        nonlocal token_calls
        if req.method == "POST":
            with lock:
                token_calls += 1
            time.sleep(0.05)
            return httpx.Response(200, text="shared-token")
        if req.url.path.endswith("/daily"):
            return httpx.Response(200, json={"calendarDate": str(day), "totalSteps": 1})
        if "/hrv-service/hrv/daily/" in req.url.path:
            return httpx.Response(200, json={"hrvSummaries": []})
        return httpx.Response(200, json=[])

    transport = httpx.MockTransport(handle)

    def worker(_i):
        with httpx.Client(base_url="https://test.invalid", transport=transport) as c:
            fetch(c, "shared-key", day, day, token_cache=cache)

    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(worker, range(4)))
    assert token_calls == 1


def test_garmin_sync_range_chunks_large_gap_without_skipping():
    from datetime import date

    from endurance_api.services.garmin_schedule import _sync_range

    start, end = _sync_range(
        date(2026, 12, 31), date(2026, 12, 30), date(2026, 12, 1)
    )
    assert start == date(2026, 12, 1)
    assert end == date(2026, 12, 20)


def test_garmin_full_failure_keeps_activity_schedule(client, test_app, signup, database):
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    from endurance_api.services.garmin_schedule import run_due

    owner, _ = signup("garmin-full-503")
    vault_key = Fernet.generate_key().decode()
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=UUID(owner),
        garmin_vault_key=vault_key,
    )
    cipher = Fernet(vault_key).encrypt(UUID(owner).bytes + b"full-503-key")
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO garmin_keys(
                owner_id, ciphertext, auto_sync, timezone, next_sync, next_activity_sync
            ) VALUES (
                :id, :cipher, true, 'UTC', now(), now() + interval '10 minutes'
            )
        """), {"id": owner, "cipher": cipher})
    data_calls = 0

    def handle(req):
        nonlocal data_calls
        if req.method == "POST":
            return httpx.Response(200, text="full-503-token")
        data_calls += 1
        return httpx.Response(500)

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    run_due(test_app)
    assert data_calls == 1
    with database.connect() as db:
        row = db.execute(text("""
            SELECT next_activity_sync - now() BETWEEN interval '8 minutes'
                       AND interval '11 minutes' AS activity_kept,
                   next_sync - now() > interval '5 hours' AS full_rescheduled
            FROM garmin_keys WHERE owner_id=:id
        """), {"id": owner}).mappings().one()
    assert row["activity_kept"] and row["full_rescheduled"]


def test_garmin_activity_cursor_initialized_before_failed_first_sync(
    client, test_app, signup, database
):
    from datetime import UTC, datetime, timedelta
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    from endurance_api.services.garmin_schedule import run_due

    owner, _ = signup("garmin-first-fail")
    vault_key = Fernet.generate_key().decode()
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=UUID(owner),
        garmin_vault_key=vault_key,
    )
    cipher = Fernet(vault_key).encrypt(UUID(owner).bytes + b"first-fail-key")
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO garmin_keys(
                owner_id, ciphertext, auto_sync, timezone, next_sync, next_activity_sync
            ) VALUES (
                :id, :cipher, true, 'UTC', now() + interval '6 hours', now()
            )
        """), {"id": owner, "cipher": cipher})

    def handle(req):
        if req.method == "POST":
            return httpx.Response(200, text="first-fail-token")
        return httpx.Response(429, json={"retryInSeconds": 7200})

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    run_due(test_app)
    expected_cursor = (datetime.now(UTC) - timedelta(days=1)).date()
    with database.connect() as db:
        cursor = db.scalar(text("""
            SELECT activity_synced_through FROM garmin_keys WHERE owner_id=:id
        """), {"id": owner})
    assert cursor == expected_cursor


def test_garmin_stale_403_does_not_disable_replaced_key(
    client, test_app, signup, database
):
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    from endurance_api.services.garmin_schedule import run_due

    owner, _ = signup("garmin-stale-403")
    vault_key = Fernet.generate_key().decode()
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=UUID(owner),
        garmin_vault_key=vault_key,
    )
    cipher = Fernet(vault_key).encrypt(UUID(owner).bytes + b"old-key")
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO garmin_keys(
                owner_id, ciphertext, auto_sync, timezone, next_sync, next_activity_sync
            ) VALUES (
                :id, :cipher, true, 'UTC', now(), now() + interval '10 minutes'
            )
        """), {"id": owner, "cipher": cipher})

    def handle(req):
        if req.method == "POST":
            return httpx.Response(200, text="stale-token")
        with database.begin() as db:
            db.execute(text("""
                UPDATE garmin_keys SET key_version=key_version + 1 WHERE owner_id=:id
            """), {"id": owner})
        return httpx.Response(403)

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    run_due(test_app)
    with database.connect() as db:
        auto_sync = db.scalar(text(
            "SELECT auto_sync FROM garmin_keys WHERE owner_id=:id"
        ), {"id": owner})
    assert auto_sync is True


def test_garmin_scheduler_respects_stop_event(client, test_app, signup, database):
    from threading import Event
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    from endurance_api.services.garmin_schedule import run_activity_due

    owner, _ = signup("garmin-stop-event")
    vault_key = Fernet.generate_key().decode()
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=UUID(owner),
        garmin_vault_key=vault_key,
    )
    cipher = Fernet(vault_key).encrypt(UUID(owner).bytes + b"stop-key")
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO garmin_keys(
                owner_id, ciphertext, auto_sync, timezone, next_sync, next_activity_sync
            ) VALUES (
                :id, :cipher, true, 'UTC', now() + interval '6 hours', now()
            )
        """), {"id": owner, "cipher": cipher})
    called = False

    def handle(_req):
        nonlocal called
        called = True
        raise AssertionError("stopped scheduler must not call Garmin")

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    stop = Event()
    stop.set()
    run_activity_due(test_app, stop)
    assert called is False


def test_garmin_pause_blocks_manual_sync_and_survives_reenable(
    client, test_app, signup, database
):
    from datetime import UTC, datetime
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    owner, mine = signup("garmin-pause-manual")
    vault_key = Fernet.generate_key().decode()
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=UUID(owner),
        garmin_vault_key=vault_key,
    )
    cipher = Fernet(vault_key).encrypt(UUID(owner).bytes + b"pause-key")
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO garmin_keys(
                owner_id, ciphertext, auto_sync, timezone, next_sync, next_activity_sync,
                rate_limited_until
            ) VALUES (
                :id, :cipher, true, 'UTC', now() + interval '6 hours',
                now() + interval '2 hours', now() + interval '2 hours'
            )
        """), {"id": owner, "cipher": cipher})

    def forbidden(_request):
        raise AssertionError("Garmin must not be called during the 429 pause")

    test_app.state.garmin_transport = httpx.MockTransport(forbidden)
    today = datetime.now(UTC).date().isoformat()
    response = client.post(
        "/api/v1/integrations/garmin/personal",
        headers=mine,
        json={"oldest": today, "newest": today},
    )
    assert response.status_code == 429
    assert int(response.headers["Retry-After"]) > 0
    explicit = client.post(
        "/api/v1/integrations/garmin/personal",
        headers=mine,
        json={"api_key": "pause-key", "oldest": today, "newest": today},
    )
    assert explicit.status_code == 429
    assert int(explicit.headers["Retry-After"]) > 0
    schedule = {"enabled": True, "timezone": "UTC"}
    assert client.put(
        "/api/v1/integrations/garmin/schedule", headers=mine, json=schedule
    ).status_code == 204
    with database.connect() as db:
        row = db.execute(text("""
            SELECT next_activity_sync - now() BETWEEN interval '110 minutes'
                       AND interval '130 minutes' AS activity_paused,
                   next_sync > now() + interval '5 hours' AS full_future
            FROM garmin_keys WHERE owner_id=:id
        """), {"id": owner}).mappings().one()
    assert row["activity_paused"] and row["full_future"]


def test_garmin_activity_catch_up_after_long_pause(
    client, test_app, signup, database
):
    from datetime import UTC, datetime, timedelta
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    from endurance_api.services.garmin_schedule import run_due

    owner, _ = signup("garmin-catchup")
    vault_key = Fernet.generate_key().decode()
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=UUID(owner),
        garmin_vault_key=vault_key,
    )
    cipher = Fernet(vault_key).encrypt(UUID(owner).bytes + b"catchup-key")
    now = datetime.now(UTC)
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO garmin_keys(
                owner_id, ciphertext, auto_sync, timezone, next_sync, next_activity_sync,
                activity_synced_through
            ) VALUES (
                :id, :cipher, true, 'UTC', now() + interval '6 hours', now(),
                :last_sync
            )
        """), {"id": owner, "cipher": cipher, "last_sync": (now - timedelta(days=3)).date()})
    requested: list[dict[str, str]] = []

    def handle(req):
        if req.method == "POST":
            return httpx.Response(200, text="catchup-token")
        assert req.url.path.endswith("/search/activities")
        requested.append(dict(req.url.params))
        return httpx.Response(200, json=[])

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    run_due(test_app)
    expected_start = (now - timedelta(days=3)).date().isoformat()
    assert requested and requested[0]["startDate"] == expected_start
    assert requested[0]["endDate"] == now.date().isoformat()


def test_garmin_detailed_days_catch_up_without_skipping():
    from datetime import date

    from endurance_api.services.garmin_schedule import _detailed_days

    yesterday = date(2026, 12, 21)
    assert _detailed_days(yesterday, None) == [yesterday]
    assert _detailed_days(yesterday, date(2026, 12, 21)) == []
    assert _detailed_days(yesterday, date(2026, 12, 19)) == [
        date(2026, 12, 20),
        date(2026, 12, 21),
    ]


def test_garmin_scheduled_sync_processes_multiple_due_owners(
    client, test_app, signup, database
):
    from uuid import UUID

    from cryptography.fernet import Fernet
    from sqlalchemy import text

    from endurance_api.services.garmin_schedule import run_due

    vault_key = Fernet.generate_key().decode()
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=None,
        garmin_personal_allow_all=True,
        garmin_vault_key=vault_key,
    )
    owners = []
    for index in range(2):
        owner, _ = signup(f"garmin-batch-due-{index}")
        cipher = Fernet(vault_key).encrypt(UUID(owner).bytes + f"batch-{index}".encode())
        with database.begin() as db:
            db.execute(text("""
                INSERT INTO garmin_keys(
                    owner_id, ciphertext, auto_sync, timezone, next_sync, next_activity_sync
                ) VALUES (
                    :id, :cipher, true, 'UTC', now() + interval '6 hours', now()
                )
            """), {"id": owner, "cipher": cipher})
        owners.append(owner)
    activity_calls: list[str | None] = []

    def handle(req):
        if req.method == "POST":
            return httpx.Response(200, text="batch-token")
        assert req.url.path.endswith("/search/activities")
        activity_calls.append(req.headers.get("Authorization"))
        return httpx.Response(200, json=[])

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    run_due(test_app)
    assert len(activity_calls) == 2
    with database.connect() as db:
        for owner in owners:
            assert db.scalar(text("""
                SELECT next_activity_sync > now() + interval '10 minutes'
                FROM garmin_keys WHERE owner_id=:id
            """), {"id": owner}) is True


def test_garmin_token_cache_uses_jwt_expiry_and_rechecks_expired_entry():
    import base64
    import hashlib
    import json
    import time
    from datetime import date

    from endurance_api.integrations.garmin_personal import fetch

    day = date(2026, 12, 5)
    exp = int(time.time()) + 1800
    payload = base64.urlsafe_b64encode(
        json.dumps({"exp": exp}).encode()
    ).rstrip(b"=").decode("ascii")
    token = "e30." + payload + ".sig"
    cache: dict[str, tuple[str, float]] = {}
    token_calls = 0

    def handle(req):
        nonlocal token_calls
        if req.method == "POST":
            token_calls += 1
            return httpx.Response(200, text=token)
        if req.url.path.endswith("/daily"):
            return httpx.Response(200, json={"calendarDate": str(day), "totalSteps": 1})
        if req.url.path.startswith("/hrv-service/hrv/daily/"):
            return httpx.Response(200, json={"hrvSummaries": []})
        return httpx.Response(200, json=[])

    with httpx.Client(
        base_url="https://test.invalid", transport=httpx.MockTransport(handle)
    ) as c:
        fetch(c, "jwt-key", day, day, token_cache=cache)
        assert len(cache) == 1
        remaining = next(iter(cache.values()))[1] - time.monotonic()
        assert 1500 < remaining <= 1800
        fetch(c, "jwt-key", day, day, token_cache=cache)
        assert token_calls == 1
        key = hashlib.sha256(b"jwt-key").hexdigest()
        cache[key] = (cache[key][0], time.monotonic() - 1)
        fetch(c, "jwt-key", day, day, token_cache=cache)
        assert token_calls == 2


def test_garmin_fetch_reuses_token_and_refreshes_on_401():
    import time
    from datetime import date

    from endurance_api.integrations.garmin_personal import fetch

    day = date(2026, 12, 5)
    cache: dict[str, tuple[str, float]] = {}
    token_calls = 0
    reject_stale = False

    def handle(req):
        nonlocal token_calls, reject_stale
        if req.method == "POST":
            token_calls += 1
            return httpx.Response(200, text=f"tok-{token_calls}")
        if reject_stale and req.headers["Authorization"] == "Bearer tok-1":
            reject_stale = False
            return httpx.Response(401)
        if req.url.path.endswith("/daily"):
            return httpx.Response(200, json={"calendarDate": str(day), "totalSteps": 500})
        return httpx.Response(200, json=[])

    with httpx.Client(
        base_url="https://test.invalid", transport=httpx.MockTransport(handle)
    ) as c:
        fetch(c, "secret-key", day, day, token_cache=cache)
        fetch(c, "secret-key", day, day, token_cache=cache)
        assert token_calls == 1
        assert all("secret-key" not in k for k in cache)
        assert next(iter(cache.values()))[1] - time.monotonic() > 6 * 3600
        reject_stale = True
        rows, _, _ = fetch(c, "secret-key", day, day, token_cache=cache)
        assert token_calls == 2
        assert rows == [{"calendarDate": str(day), "totalSteps": 500}]


def test_garmin_fetch_retries_transient_502_and_stops_on_429():
    from datetime import date

    import pytest

    from endurance_api.integrations.garmin_personal import fetch

    day = date(2026, 12, 6)
    sleeps: list[float] = []
    daily_attempts = 0
    rate_limit_attempts = 0

    def handle(req):
        nonlocal daily_attempts
        if req.method == "POST":
            return httpx.Response(200, text="tok")
        if req.url.path.endswith("/daily"):
            daily_attempts += 1
            if daily_attempts == 1:
                return httpx.Response(502)
            return httpx.Response(200, json={"calendarDate": str(day), "totalSteps": 10})
        return httpx.Response(200, json=[])

    with httpx.Client(
        base_url="https://test.invalid", transport=httpx.MockTransport(handle)
    ) as c:
        rows, _, _ = fetch(c, "k", day, day, sleep_fn=sleeps.append)
    assert daily_attempts == 2
    assert len(sleeps) == 1
    assert rows == [{"calendarDate": str(day), "totalSteps": 10}]

    sleeps.clear()

    def handle_429(req):
        nonlocal rate_limit_attempts
        if req.method == "POST":
            return httpx.Response(200, text="tok")
        rate_limit_attempts += 1
        return httpx.Response(429)

    with (
        httpx.Client(
            base_url="https://test.invalid", transport=httpx.MockTransport(handle_429)
        ) as c,
        pytest.raises(httpx.HTTPStatusError) as exc,
    ):
        fetch(c, "k", day, day, sleep_fn=sleeps.append)
    assert exc.value.response.status_code == 429
    assert rate_limit_attempts == 1
    assert sleeps == []


def test_garmin_sync_logs_safe_failure_details_and_returns_503(caplog):
    import logging
    from datetime import date
    from uuid import uuid4

    import pytest
    from fastapi import HTTPException
    from pydantic import SecretStr

    from endurance_api.core.config import Settings
    from endurance_api.routers.integrations import PersonalRange, run_garmin_sync

    owner = uuid4()
    settings = Settings(
        database_url="postgresql://unused",
        secret_key="unused",
        rp_id="localhost",
        origin="http://localhost",
        telegram_client_id="",
        smtp_host="",
        smtp_port=587,
        smtp_from="",
        smtp_user="",
        smtp_password="",
        garmin_personal_owner=owner,
    )
    secret_key = "super-secret-garmin-api-key"

    def handle(req):
        if req.method == "POST":
            return httpx.Response(200, text="secret-bearer-token")
        return httpx.Response(502)

    body = PersonalRange(
        api_key=SecretStr(secret_key),
        oldest=date(2026, 12, 3),
        newest=date(2026, 12, 3),
    )
    with (
        caplog.at_level(logging.WARNING, logger="endurance_api.routers.integrations"),
        pytest.raises(HTTPException) as exc,
    ):
        run_garmin_sync(
            settings,
            owner,
            None,  # type: ignore[arg-type]
            body,
            httpx.MockTransport(handle),
        )
    assert exc.value.status_code == 503
    text = caplog.text
    assert "502" in text
    assert "/sleep-service/sleep/dailySleepSummariesByDate" in text
    assert secret_key not in text
    assert "secret-bearer-token" not in text
