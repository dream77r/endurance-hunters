import base64
import json
from dataclasses import replace
from urllib.parse import parse_qs, urlsplit

import httpx

API = "/api/v1/integrations"


def test_saved_intervals_connection_is_reused_for_import(client, test_app, signup):
    _, headers = signup("intervals-connection")
    assert client.get(f"{API}/intervals/config", headers=headers).json() == {
        "configured": False,
        "key_hint": None,
        "athlete_id": None,
        "auth_mode": None,
        "oauth_available": False,
        "updated_at": None,
    }

    saved = client.put(
        f"{API}/intervals/config",
        headers=headers,
        json={"api_key": "test-9876", "athlete_id": "i42"},
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["configured"] is True
    assert saved.json()["key_hint"] == "...9876"
    assert saved.json()["athlete_id"] == "i42"
    assert "test-9876" not in saved.text
    assert client.get(f"{API}/intervals/config", headers=headers).json()["athlete_id"] == "i42"

    seen: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.url.path, request.headers["authorization"]))
        return httpx.Response(200, json=[])

    test_app.state.intervals_transport = httpx.MockTransport(handler)
    imported = client.post(
        f"{API}/intervals/import",
        headers=headers,
        json={
            "oldest": "2026-12-01",
            "newest": "2026-12-02",
            "include_wellness": False,
        },
    )
    assert imported.status_code == 200, imported.text
    assert imported.json()["imported"] == 0
    path, authorization = seen[0]
    assert path == "/api/v1/athlete/i42/activities"
    scheme, encoded = authorization.split(" ", 1)
    assert scheme == "Basic"
    assert base64.b64decode(encoded).decode() == "API_KEY:test-9876"


def test_saved_intervals_connection_can_update_athlete_and_disconnect(client, test_app, signup):
    _, headers = signup("intervals-update")
    no_key = client.put(
        f"{API}/intervals/config", headers=headers, json={"athlete_id": "i42"}
    )
    assert no_key.status_code == 422
    assert (
        client.put(
            f"{API}/intervals/config",
            headers=headers,
            json={"api_key": "test-9876", "athlete_id": "i42"},
        ).status_code
        == 200
    )

    updated = client.put(f"{API}/intervals/config", headers=headers, json={"athlete_id": "i43"})
    assert updated.status_code == 200, updated.text
    assert updated.json()["key_hint"] == "...9876"
    assert updated.json()["athlete_id"] == "i43"

    assert client.delete(f"{API}/intervals/config", headers=headers).status_code == 204
    assert client.get(f"{API}/intervals/config", headers=headers).json()["configured"] is False
    missing = client.post(
        f"{API}/intervals/import",
        headers=headers,
        json={"oldest": "2026-12-01", "newest": "2026-12-02"},
    )
    assert missing.status_code == 422
    assert test_app.state.intervals_transport is None


def test_intervals_oauth_connect_uses_bearer_for_import_and_delivery(client, test_app, signup):
    from test_planning_guardrails import add_workout, make_plan

    owner, headers = signup("intervals-oauth")
    test_app.state.settings = replace(
        test_app.state.settings,
        intervals_client_id="eh-client",
        intervals_client_secret="eh-secret",
        public_origin="https://eh.example.test",
    )
    assert client.get(f"{API}/intervals/config", headers=headers).json()["oauth_available"] is True
    started = client.post(f"{API}/intervals/oauth/start", headers=headers)
    assert started.status_code == 200, started.text
    url = urlsplit(started.json()["authorize_url"])
    assert f"{url.scheme}://{url.netloc}{url.path}" == "https://intervals.icu/oauth/authorize"
    params = parse_qs(url.query)
    assert params["client_id"] == ["eh-client"]
    assert params["redirect_uri"] == [
        "https://eh.example.test/api/v1/integrations/intervals/oauth/callback"
    ]
    assert params["scope"] == ["ACTIVITY:WRITE,WELLNESS:READ,CALENDAR:WRITE,SETTINGS:READ"]
    state = params["state"][0]

    seen: list[tuple[str, str, str | None]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((request.method, request.url.path, request.headers.get("authorization")))
        if request.url.path == "/api/oauth/token":
            assert request.method == "POST"
            form = {k: v[0] for k, v in parse_qs(request.content.decode()).items()}
            assert form == {
                "client_id": "eh-client",
                "client_secret": "eh-secret",
                "code": "code-123",
            }
            return httpx.Response(
                200,
                json={
                    "token_type": "Bearer",
                    "access_token": "oauth-token-abcdef123456",
                    "scope": "ACTIVITY:WRITE,WELLNESS:READ,CALENDAR:WRITE,SETTINGS:READ",
                    "athlete": {"id": "i77", "name": "Athlete"},
                },
            )
        if request.url.path == "/api/v1/athlete/i77/activities":
            return httpx.Response(200, json=[])
        if request.url.path == "/api/v1/athlete/0/events/bulk":
            event, = json.loads(request.content)
            return httpx.Response(200, json=[{"id": 77, "external_id": event["external_id"]}])
        if request.url.path == "/api/v1/disconnect-app":
            return httpx.Response(200, json={})
        raise AssertionError(request.url)

    test_app.state.intervals_transport = httpx.MockTransport(handler)
    callback = client.get(
        f"{API}/intervals/oauth/callback",
        params={"code": "code-123", "state": state},
        follow_redirects=False,
    )
    assert callback.status_code == 303
    assert callback.headers["location"].startswith("/settings?intervals=connected")
    assert callback.headers["location"].endswith("#intervals")

    cfg = client.get(f"{API}/intervals/config", headers=headers)
    assert cfg.json()["configured"] is True
    assert cfg.json()["auth_mode"] == "oauth"
    assert cfg.json()["key_hint"] is None
    assert cfg.json()["athlete_id"] == "i77"
    assert "oauth-token" not in cfg.text

    imported = client.post(
        f"{API}/intervals/import",
        headers=headers,
        json={"oldest": "2026-12-01", "newest": "2026-12-02"},
    )
    assert imported.status_code == 200, imported.text
    assert (
        "GET",
        "/api/v1/athlete/i77/activities",
        "Bearer oauth-token-abcdef123456",
    ) in seen

    plan = make_plan(client, headers)["id"]
    workout = add_workout(client, headers, plan, day="2026-12-03", sport="running").json()
    delivery = client.post(
        f"/api/v1/calendar/{owner}/plans/{plan}/workouts/{workout['id']}/device/intervals",
        headers=headers,
        params={"version": workout["updated_at"]},
    )
    assert delivery.status_code == 200, delivery.text
    assert delivery.json() == {"event_id": 77}
    assert (
        "POST",
        "/api/v1/athlete/0/events/bulk",
        "Bearer oauth-token-abcdef123456",
    ) in seen

    assert client.delete(f"{API}/intervals/config", headers=headers).status_code == 204
    assert (
        "DELETE",
        "/api/v1/disconnect-app",
        "Bearer oauth-token-abcdef123456",
    ) in seen
    assert client.get(f"{API}/intervals/config", headers=headers).json()["configured"] is False


def test_intervals_oauth_requires_configuration_and_valid_state(client, test_app, signup):
    _, headers = signup("intervals-oauth-errors")
    assert client.post(f"{API}/intervals/oauth/start", headers=headers).status_code == 409
    test_app.state.settings = replace(
        test_app.state.settings,
        intervals_client_id="eh-client",
        intervals_client_secret="eh-secret",
        intervals_redirect_uri="https://eh.example.test/custom/callback",
    )
    started = client.post(f"{API}/intervals/oauth/start", headers=headers)
    assert started.status_code == 200
    state = parse_qs(urlsplit(started.json()["authorize_url"]).query)["state"][0]
    assert parse_qs(urlsplit(started.json()["authorize_url"]).query)["redirect_uri"] == [
        "https://eh.example.test/custom/callback"
    ]

    bad_state = client.get(
        f"{API}/intervals/oauth/callback",
        params={"code": "code-123", "state": "forged"},
        follow_redirects=False,
    )
    assert bad_state.status_code == 303
    assert "intervals=error" in bad_state.headers["location"]

    denied = client.get(
        f"{API}/intervals/oauth/callback",
        params={"state": state, "error": "access_denied"},
        follow_redirects=False,
    )
    assert denied.status_code == 303
    assert "intervals=denied" in denied.headers["location"]
    assert test_app.state.intervals_transport is None
