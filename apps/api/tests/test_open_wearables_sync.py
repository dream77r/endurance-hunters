"""Pull from an operator-linked Open Wearables account through the normal API."""

from dataclasses import replace
from uuid import UUID, uuid4

import httpx
import pytest

from endurance_api.integrations import open_wearables_sync

PATH = "/api/v1/integrations/open-wearables"
DATES = {"oldest": "2026-12-01", "newest": "2026-12-02"}


def test_linked_sync_paginates_replays_and_isolates(test_app, client, signup):
    owner, headers = signup("wearable-link")
    _, stranger = signup("wearable-unlinked")
    remote = uuid4()
    test_app.state.settings = replace(
        test_app.state.settings,
        wearables_url="https://wearables.invalid",
        wearables_key="sample",
        wearables_users={UUID(owner): remote},
    )
    paths = []

    def handler(request: httpx.Request):
        assert request.headers["X-Open-Wearables-API-Key"] == "sample"
        assert request.url.path.startswith(f"/api/v1/users/{remote}/")
        paths.append(request.url.path)
        params = request.url.params
        first = request.url.path.endswith("/sleep") and not params.get("cursor")
        rows = (
            [
                {
                    "date": DATES["oldest"] if first else DATES["newest"],
                    "source": {"provider": "oura"},
                    "duration_minutes": 420,
                }
            ]
            if request.url.path.endswith("/sleep")
            else []
        )
        return httpx.Response(
            200,
            json={
                "data": rows,
                "pagination": {"has_more": first, "next_cursor": "second" if first else None},
            },
        )

    test_app.state.wearables_transport = httpx.MockTransport(handler)
    assert client.get(f"{PATH}/status", headers=headers).json() == {"linked": True}
    assert client.get(f"{PATH}/status", headers=stranger).json() == {"linked": False}
    assert client.post(f"{PATH}/sync", headers=stranger, json=DATES).status_code == 403
    assert (
        client.post(
            f"{PATH}/sync", headers=headers, json={**DATES, "user_id": str(remote)}
        ).status_code
        == 422
    )
    assert not paths
    response = client.post(f"{PATH}/sync", headers=headers, json=DATES)
    assert response.status_code == 200, response.text
    assert response.json()["created"] == 2
    assert client.post(f"{PATH}/sync", headers=headers, json=DATES).json()["unchanged"] == 2
    state = client.get("/api/v1/state-window", headers=headers, params={"date": DATES["oldest"]})
    assert state.json()["metrics"]["sleep_duration_minutes"]["value"] == 420
    test_app.state.wearables_transport = httpx.MockTransport(lambda _: httpx.Response(429))
    assert client.post(f"{PATH}/sync", headers=headers, json=DATES).status_code == 429


def test_failed_page_does_not_return_partial_payload():
    def handler(request):
        return httpx.Response(
            200,
            json={
                "data": [{}],
                "pagination": {"has_more": True, "next_cursor": "stuck"},
            },
        )

    with (
        httpx.Client(base_url="https://test.invalid", transport=httpx.MockTransport(handler)) as c,
        pytest.raises(ValueError),
    ):
        open_wearables_sync.fetch(c, uuid4(), **DATES)


def test_optional_intervals_wellness_uses_athlete_dates_and_preserves_missing(
    client, signup, test_app
):
    _, headers = signup("intervals-wellness")
    paths = []

    def handler(request):
        paths.append(request.url.path)
        return httpx.Response(
            200,
            json=(
                [{"id": "2026-12-01", "sleepSecs": 23400, "restingHR": 47, "hrvSDNN": 58}]
                if request.url.path.endswith("/wellness")
                else []
            ),
        )

    test_app.state.intervals_transport = httpx.MockTransport(handler)
    body = {**DATES, "athlete_id": "i1", "api_key": "sample", "include_wellness": True}
    url = "/api/v1/integrations/intervals/import"
    for field in ("created", "unchanged"):
        report = client.post(url, headers=headers, json=body)
        assert report.status_code == 200
        assert report.json()["wellness"][field] == 3
    assert paths.count("/api/v1/athlete/i1/wellness") == 2
    state = client.get("/api/v1/state-window", headers=headers, params={"date": "2026-12-01"})
    metrics = state.json()["metrics"]
    assert metrics["sleep_duration_minutes"]["value"] == 390
    assert metrics["resting_heart_rate_bpm"]["provider"] == "intervals_icu"
    assert metrics["hrv_sdnn_ms"]["value"] == 58
    assert metrics["hrv_rmssd_ms"] is None


def test_intervals_calendar_respects_plan_ownership_and_replays(client, signup, test_app):
    from test_planning_guardrails import make_plan

    _, headers = signup("intervals-plan")
    _, other = signup("intervals-no-plan")
    plan = make_plan(client, headers)
    calls = []
    event = {
        "id": 8271,
        "category": "WORKOUT",
        "type": "Ride",
        "start_date_local": "2026-12-01T23:30:00",
        "moving_time": 3300,
        "name": "Evening ride",
    }

    def handler(request):
        calls.append(request.url.path)
        return httpx.Response(
            200,
            json=[
                event,
                {
                    **event,
                    "id": 8274,
                    "moving_time": None,
                    "workout_doc": {
                        "steps": [
                            {"duration": 60, "power": {"value": 80, "units": "%ftp"}},
                            {"duration": 75, "hr": {"value": 140, "units": "bpm"}},
                        ]
                    },
                },
                {
                    **event,
                    "id": 8275,
                    "workout_doc": {
                        "steps": [
                            {
                                "duration": 60,
                                "power": {"value": 80, "units": "%ftp"},
                                "cadence": {"value": 90},
                            },
                        ]
                    },
                },
                {**event, "id": 8272, "category": "NOTE"},
                {**event, "id": 8273, "workout_doc": {"steps": [{"power": {"value": 250}}]}},
            ]
            if request.url.path.endswith("/events")
            else [],
        )

    test_app.state.intervals_transport = httpx.MockTransport(handler)
    path = "/api/v1/integrations/intervals/import"
    body = {**DATES, "athlete_id": "i1", "api_key": "sample", "plan_id": plan["id"]}
    assert client.post(path, json=body, headers=other).status_code == 404
    assert not calls
    for count in ("imported", "existing"):
        result = client.post(path, headers=headers, json=body)
        assert result.status_code == 200, result.text
        report = result.json()["events"]
        assert report[count] == 2 and report["skipped"] == 3
    workouts = client.get(f"/api/v1/plans/{plan['id']}/workouts", headers=headers).json()[
        "workouts"
    ]
    assert len(workouts) == 2
    structured = next(w for w in workouts if w["intervals_event_ref"] == "i1/8274")
    assert (
        structured["duration_sec"] == 135
        and structured["workout_dsl"] == "60s 80% FTP\n75s 140 BPM"
    )
    workout = next(w for w in workouts if w["intervals_event_ref"] == "i1/8271")
    assert workout["duration_sec"] == 3300 and workout["scheduled_date"] == "2026-12-01"
    assert workout["sport"] == "cycling" and workout["target_power_watts"] is None
    assert workout["intervals_event_ref"] == "i1/8271"


def test_apple_xml_queues_only_for_own_link(test_app, client, signup):
    actor, headers = signup("apple-upload")
    _, other = signup("apple-unlinked")
    remote = uuid4()
    test_app.state.settings = replace(
        test_app.state.settings,
        wearables_url="https://wearables.invalid",
        wearables_key="sample",
        wearables_users={UUID(actor): remote},
    )
    calls = []

    def handler(request):
        calls.append(request.url.path)
        assert request.headers["X-Open-Wearables-API-Key"] == "sample"
        assert b"<HealthData" in request.read()
        return httpx.Response(200, json={"status": "processing", "task_id": str(uuid4())})

    test_app.state.wearables_transport = httpx.MockTransport(handler)
    path = f"{PATH}/apple-health"
    xml = {"file": ("export.xml", b"<HealthData/>", "application/xml")}
    assert client.post(path, headers=other, files=xml).status_code == 403
    assert (
        client.post(path, headers=headers, files={"file": ("track.fit", b"X")}).status_code == 422
    )
    assert not calls
    response = client.post(path, headers=headers, files=xml)
    assert response.status_code == 202 and response.json() == {"status": "processing"}
    assert calls == [f"/api/v1/users/{remote}/import/apple/xml/direct"]


def test_cloud_workouts_preserve_provider_and_deduplicate(test_app, client, signup):
    actor, headers = signup("cloud-activities")
    remote = uuid4()
    test_app.state.settings = replace(
        test_app.state.settings,
        wearables_url="https://wearables.invalid",
        wearables_key="sample",
        wearables_users={UUID(actor): remote},
    )
    row = {
        "id": str(uuid4()),
        "name": "Track",
        "type": "running",
        "source": {"provider": "garmin"},
        "start_time": "2026-12-01T10:00:00Z",
        "end_time": "2026-12-01T10:30:00Z",
        "moving_time_seconds": 1550,
        "distance_meters": 5250,
    }

    def records(request):
        data = [row, {**row, "id": "bad"}] if request.url.path.endswith("/events/workouts") else []
        return httpx.Response(200, json={"data": data, "pagination": {"has_more": False}})

    test_app.state.wearables_transport = httpx.MockTransport(records)
    for count in ("imported", "existing"):
        response = client.post(f"{PATH}/sync", headers=headers, json=DATES)
        assert response.status_code == 200
        assert response.json()["workouts"][count] == 1
        assert response.json()["workouts"]["skipped"] == 1
    rows = client.get("/api/v1/activities", headers=headers).json()["items"]
    assert len(rows) == 1 and rows[0]["sport"] == "run" and rows[0]["duration_sec"] == 1800
    source = rows[0]["source_links"][0]
    assert source["source"] == "open_wearables" and "garmin" in source["attribution"]
    assert source["private"] and rows[0]["auto_share_blocked"]


def test_cloud_catalog_and_authorization_use_only_the_linked_account(test_app, client, signup):
    actor, headers = signup("cloud-consent")
    _, stranger = signup("unlinked-consent")
    remote = uuid4()
    test_app.state.settings = replace(
        test_app.state.settings,
        wearables_url="https://wearables.invalid",
        wearables_key="sample",
        wearables_users={UUID(actor): remote},
    )
    authorizations = []

    def response(request):
        if request.url.path.endswith("/oauth/providers"):
            rows = [
                {
                    "provider": name,
                    "name": name.upper(),
                    "is_enabled": True,
                    "has_cloud_api": True,
                    "credentials_configured": name == "whoop",
                }
                for name in ("garmin", "whoop")
            ]
        elif request.url.path.endswith(f"/users/{remote}/connections"):
            rows = [{"provider": "whoop", "status": "active"}]
        else:
            authorizations.append(request.url.path)
            assert request.url.params["user_id"] == str(remote)
            rows = {"authorization_url": "https://api.prod.whoop.com/oauth/authorize?state=x"}
        return httpx.Response(200, json=rows)

    test_app.state.wearables_transport = httpx.MockTransport(response)
    assert client.get(f"{PATH}/providers", headers=stranger).status_code == 403
    catalog = client.get(f"{PATH}/providers", headers=headers)
    assert catalog.status_code == 200
    status = "/api/v1/integrations/garmin/status"
    links = client.get(status, headers=headers).json()
    assert links["cloud_connected"] and not links["connected"]
    assert not client.get(status, headers=stranger).json()["cloud_connected"]
    assert [(row["provider"], row["ready"]) for row in catalog.json()] == [
        ("garmin", False),
        ("whoop", True),
    ]
    assert client.post(f"{PATH}/connect/garmin", headers=headers).status_code == 409
    assert not authorizations
    result = client.post(f"{PATH}/connect/whoop", headers=headers)
    assert result.json()["authorization_url"].startswith("https://api.prod.whoop.com/")
    assert result.headers["cache-control"] == "no-store"
    assert authorizations == ["/api/v1/oauth/whoop/authorize"]


def test_cloud_pull_queues_only_an_active_link_and_returns_capped_period(test_app, client, signup):
    actor, headers = signup("cloud-pull")
    remote = uuid4()
    test_app.state.settings = replace(
        test_app.state.settings,
        wearables_url="https://wearables.invalid",
        wearables_key="sample",
        wearables_users={UUID(actor): remote},
    )
    calls = []

    def handler(req):
        if req.url.path.endswith("/oauth/providers"):
            rows = [
                {
                    "provider": p,
                    "name": p,
                    "is_enabled": True,
                    "has_cloud_api": True,
                    "credentials_configured": True,
                }
                for p in ("garmin", "oura")
            ]
        elif req.url.path.endswith("/connections"):
            rows = [{"provider": "garmin", "status": "active"}]
        else:
            calls.append(req.url.path)
            assert req.method == "POST" and req.url.params["days"] == "31"
            rows = {"success": True, "days": 30, "task_id": str(uuid4())}
        return httpx.Response(200, json=rows)

    test_app.state.wearables_transport = httpx.MockTransport(handler)
    assert client.post(f"{PATH}/pull/oura?days=31", headers=headers).status_code == 409
    r = client.post(f"{PATH}/pull/garmin?days=31", headers=headers)
    assert r.status_code == 202 and r.json() == {"queued": True, "days": 30}
    assert calls == [f"/api/v1/providers/garmin/users/{remote}/sync/historical"]
