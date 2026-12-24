"""Gateway acceptance through HTTP, a real database and a stdio subprocess."""

import base64
import hashlib
import json
import os
import subprocess
import sys
import tomllib
from datetime import date, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text
from test_planning_guardrails import add_workout, make_plan, workout_dates

API = "/api/v1"
TOKENS = API + "/tokens"
AI = API + "/ai"
OAUTH = API + "/oauth"
SCOPES = ["read:activities", "read:wellness", "read:plan", "propose:plan"]


def issue(client, actor, scopes, **options):
    result = client.post(TOKENS, headers=actor, json={"name": "Coach", "scopes": scopes, **options})
    assert result.status_code == 201
    token = result.json()
    return token, {"Authorization": "Bearer " + token["access_token"]}


def call(client, headers, tool, **args):
    return client.post(
        "/api/mcp",
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": tool, "arguments": args},
        },
    )


def test_token_lifecycle_and_scopes(client, signup, database):
    _, actor = signup("gateway-wellness")
    response = client.post("/api/mcp", json={})
    assert response.status_code == 401
    assert "oauth-protected-resource" in response.headers["www-authenticate"]
    token, auth = issue(client, actor, ["read:wellness"])
    raw = token["access_token"]
    with database.connect() as db:
        assert (
            db.scalar(text("SELECT token_hash FROM api_tokens WHERE id=:id"), {"id": token["id"]})
            == hashlib.sha256(raw.encode()).digest()
        )
    assert call(client, auth, "get_state_window").status_code == 200
    for tool in ("get_training_history", "propose_plan_diff"):
        assert call(client, auth, tool).status_code == 403
    listing = client.get(TOKENS, headers=actor)
    assert listing.headers["cache-control"] == "no-store"
    assert raw not in listing.text and "token_hash" not in listing.text
    assert listing.json()["tokens"][0]["last_used_at"]
    assert client.delete(TOKENS + "/" + token["id"], headers=actor).is_success
    assert call(client, auth, "get_state_window").status_code == 401
    _, expired = issue(client, actor, ["read:wellness"], expires_at="2001-01-01T00:00:00Z")
    assert call(client, expired, "get_state_window").status_code == 401


@pytest.mark.parametrize(
    ("case", "registered_uri", "redirect"),
    [
        ("https", "https://coach.example/callback", "https://coach.example/callback"),
        ("ipv4", "http://127.0.0.1/callback", "http://127.0.0.1:50821/callback"),
        ("ipv6", "http://[::1]:8921/callback?app=mcp", "http://[::1]:50821/callback?app=mcp"),
    ],
)
def test_oauth_exchange_and_binding(client, signup, database, case, registered_uri, redirect):
    _, actor = signup("gateway-oauth-" + case)
    assert (
        client.get("/.well-known/oauth-protected-resource").json()["resource"].endswith("/api/mcp")
    )
    metadata = client.get("/.well-known/oauth-authorization-server").json()
    assert metadata["code_challenge_methods_supported"] == ["S256"]
    assert metadata["scopes_supported"] == SCOPES
    registered = client.post(OAUTH + "/register", json={"redirect_uris": [registered_uri]})
    assert registered.status_code == 201
    client_id = registered.json()["client_id"]
    verifier = "v" * 48
    digest = hashlib.sha256(verifier.encode()).digest()
    parameters = {
        "client_id": client_id,
        "response_type": "code",
        "redirect_uri": redirect,
        "scope": "read:plan",
        "code_challenge_method": "S256",
        "state": "bound-state",
        "code_challenge": base64.urlsafe_b64encode(digest).decode().rstrip("="),
    }
    assert (
        client.get(OAUTH + "/authorize", params=parameters, follow_redirects=False).status_code
        == 303
    )
    consent = client.get(
        OAUTH + "/authorize", params=parameters, headers={"Accept": "application/json"}
    )
    assert consent.json()["scopes"] == ["read:plan"]
    assert consent.json()["parameters"] == parameters
    _, scoped = issue(client, actor, SCOPES)
    assert client.post(OAUTH + "/authorize", headers=scoped, json=parameters).status_code == 401
    assert (
        client.post(
            OAUTH + "/authorize",
            headers=actor,
            json={**parameters, "code_challenge_method": "plain"},
        ).status_code
        == 422
    )
    assert (
        client.post(
            OAUTH + "/register", json={"redirect_uris": ["http://example.org/cb"]}
        ).status_code
        == 400
    )
    response = client.post(OAUTH + "/authorize", headers=actor, json=parameters)
    assert response.is_success
    assert response.json()["state"] == parameters["state"]
    exchange = {
        "grant_type": "authorization_code",
        "client_id": client_id,
        "redirect_uri": redirect,
        "code": response.json()["code"],
        "code_verifier": verifier,
    }
    with database.connect() as db:
        assert (
            db.scalar(
                text("SELECT code_hash FROM oauth_authorization_codes WHERE client_id=:c"),
                {"c": client_id},
            )
            == hashlib.sha256(exchange["code"].encode()).digest()
        )
    if registered_uri != redirect:
        wrong_port = client.post(
            OAUTH + "/token", data={**exchange, "redirect_uri": registered_uri}
        )
        assert wrong_port.json() == {"error": "invalid_grant"} and wrong_port.status_code == 400
    for wrong in (
        {"code_verifier": "a" * 48},
        {"redirect_uri": redirect + "/other"},
        {"resource": "https://example.org/api/mcp"},
    ):
        assert client.post(OAUTH + "/token", data={**exchange, **wrong}).status_code == 400
    token = client.post(OAUTH + "/token", data=exchange)
    assert token.json()["scope"] == "read:plan"
    assert (
        call(
            client,
            {"Authorization": "Bearer " + token.json()["access_token"]},
            "get_methodology_guide",
        ).status_code
        == 200
    )
    assert client.post(OAUTH + "/token", data=exchange).status_code == 400
    oauth_headers = {"Authorization": "Bearer " + token.json()["access_token"]}
    listing = client.get(TOKENS, headers=actor)
    assert token.json()["access_token"] not in listing.text
    oauth_id = next(
        t["id"] for t in listing.json()["tokens"] if t["token_prefix"].startswith("eh_oauth_")
    )
    assert client.delete(TOKENS + "/" + oauth_id, headers=actor).is_success
    assert call(client, oauth_headers, "get_methodology_guide").status_code == 401


def test_oauth_authorize_matches_only_loopback_ports(client):
    callbacks = [
        "http://127.0.0.1/callback?app=mcp",
        "http://localhost/callback",
        "https://coach.example/callback",
        "https://127.0.0.1/callback",
    ]
    registered = client.post(OAUTH + "/register", json={"redirect_uris": callbacks})
    assert registered.status_code == 201
    parameters = {
        "client_id": registered.json()["client_id"],
        "response_type": "code",
        "code_challenge_method": "S256",
        "code_challenge": "A" * 43,
    }
    for invalid in (
        "http://[::1]:50001/callback?app=mcp",
        "http://127.0.0.1:50001/other?app=mcp",
        "http://127.0.0.1:50001/callback?app=other",
        "http://127.0.0.1:65536/callback?app=mcp",
        "http://localhost:50001/callback",
        "https://coach.example:50001/callback",
        "https://127.0.0.1:50001/callback",
    ):
        response = client.get(
            OAUTH + "/authorize",
            params={**parameters, "redirect_uri": invalid},
            follow_redirects=False,
        )
        assert response.status_code == 400


@pytest.mark.parametrize("client_name", ["codex", "opencode"])
def test_native_starter_kit_configs(client, signup, client_name):
    _, actor = signup("gateway-kit-" + client_name)
    response = client.get(AI + "/starter-kit", headers=actor)
    assert response.status_code == 200
    kit = response.json()
    config = kit["client_configs"][client_name]
    url = kit["mcpServers"]["endurance-http"]["url"]
    args = ["run", "--no-sync", "python", "-m", "endurance_api.mcp_server.server"]
    if client_name == "codex":
        assert tomllib.loads(config["http"])["mcp_servers"] == {"endurance": {"url": url}}
        local = tomllib.loads(config["stdio"])["mcp_servers"]["endurance"]
        assert local["command"] == "uv" and local["args"] == args
        assert set(local["env_vars"]) == {"ENDURANCE_API_TOKEN", "DATABASE_URL"}
        assert local["env"] == {"PYTHONPATH": "apps/api"}
    else:
        assert config["http"]["mcp"]["servers"] == {"endurance": {"type": "remote", "url": url}}
        local = config["stdio"]["mcp"]["servers"]["endurance"]
        assert local["type"] == "local" and local["command"] == ["uv", *args]
        assert local["environment"] == {
            "PYTHONPATH": "apps/api",
            "ENDURANCE_API_TOKEN": "{env:ENDURANCE_API_TOKEN}",
            "DATABASE_URL": "{env:DATABASE_URL}",
        }


@pytest.mark.parametrize("locale", ["ru", "en"])
def test_claude_desktop_and_cursor_starter_kit_configs(client, signup, locale):
    _, actor = signup("gateway-kit-clients-" + locale)
    response = client.get(AI + "/starter-kit", headers=actor, params={"locale": locale})
    assert response.status_code == 200
    kit = response.json()
    endpoint = kit["remote_mcp_url"]
    assert endpoint.endswith("/api/mcp")

    claude = kit["client_configs"]["claude_desktop"]
    connector = claude["custom_connector"]
    assert connector["name"] == "Endurance Hunters"
    assert connector["remote_mcp_url"] == endpoint
    assert connector["auth"] == "oauth2_pkce"
    assert isinstance(connector["steps"], list) and len(connector["steps"]) >= 3
    assert any(endpoint in step for step in connector["steps"])

    desktop_json = claude["claude_desktop_config_json"]
    assert desktop_json == {
        "mcpServers": {
            "endurance": {
                "command": "uv",
                "args": ["run", "--no-sync", "python", "-m", "endurance_api.mcp_server.server"],
                "env": {
                    "PYTHONPATH": "apps/api",
                    "ENDURANCE_API_TOKEN": "${ENDURANCE_API_TOKEN}",
                    "DATABASE_URL": "${DATABASE_URL}",
                },
            }
        }
    }
    assert "url" not in json.dumps(desktop_json)
    assert "http" not in json.dumps(desktop_json)

    cursor = kit["client_configs"]["cursor"]
    assert cursor["http"] == {"mcpServers": {"endurance": {"url": endpoint}}}
    assert cursor["stdio"]["mcpServers"]["endurance"]["command"] == "uv"


def test_pending_apply_undo_and_guardrails(client, signup, database):
    _, actor = signup("gateway-plan")
    _, other = signup("gateway-other")
    _, auth = issue(client, actor, SCOPES)
    plan = make_plan(client, actor, experience="beginner_lt_1y")["id"]
    assert add_workout(client, actor, plan, day="2026-11-02").is_success
    proposal = {
        "plan_id": plan,
        "operation": "add_workout",
        "scheduled_date": "2026-11-09",
        "sport": "cycling",
        "name": "Tempo",
        "workout_dsl": "- 90m Z2",
    }
    for method, code in (
        ({"season_structure": "block"}, "block_periodization_requires_experience"),
        (
            {"intensity_distribution": "norwegian_threshold"},
            "norwegian_threshold_requires_experience",
        ),
    ):
        denied = call(
            client,
            auth,
            "propose_plan_diff",
            **proposal,
            **method,
            override=True,
            override_reason="Requested by coach",
        )
        assert denied.status_code == 409 and code in denied.text
    blocked = call(client, auth, "propose_plan_diff", **proposal, override=True)
    assert blocked.status_code == 409 and "override_reason_required" in blocked.text
    accepted = call(
        client,
        auth,
        "propose_plan_diff",
        **proposal,
        override=True,
        override_reason="Race rehearsal",
    )
    assert accepted.is_success
    pending = accepted.json()["result"]["structuredContent"]
    path = AI + "/proposals/" + pending["id"]
    assert workout_dates(client, actor, plan) == ["2026-11-02"]
    assert client.post(path + "/apply", headers=auth).status_code == 401
    assert (
        client.post(TOKENS, headers=auth, json={"name": "other", "scopes": SCOPES}).status_code
        == 401
    )
    assert client.post(path + "/apply", headers=other).status_code == 404
    assert client.post(path + "/apply", headers=actor).is_success
    assert client.post(path + "/apply", headers=actor).status_code == 409
    assert workout_dates(client, actor, plan) == ["2026-11-02", "2026-11-09"]
    with database.connect() as db:
        assert (
            db.scalar(
                text("SELECT operation FROM plan_revision_snapshots WHERE plan_id=:p"), {"p": plan}
            )
            == "ai_proposal_add_workout"
        )
    assert client.post(API + f"/plans/{plan}/undo", headers=actor).is_success
    assert workout_dates(client, actor, plan) == ["2026-11-02"]
    shifted = call(client, auth, "propose_plan_diff", plan_id=plan, operation="shift_plan", weeks=1)
    shift_id = shifted.json()["result"]["structuredContent"]["id"]
    assert client.post(AI + f"/proposals/{shift_id}/apply", headers=actor).is_success
    assert workout_dates(client, actor, plan) == ["2026-11-09"]
    assert client.post(API + f"/plans/{plan}/undo", headers=actor).is_success
    assert workout_dates(client, actor, plan) == ["2026-11-02"]
    with database.begin() as db:
        db.execute(
            text("UPDATE macro_cycles SET season_structure='block' WHERE id=:p"), {"p": plan}
        )
    result = call(client, auth, "propose_plan_diff", plan_id=plan, operation="shift_plan", weeks=1)
    assert result.status_code == 409 and "block_periodization_requires_experience" in result.text


def test_starter_kit_and_stdio(client, signup, database):
    _, actor = signup("gateway-starter")
    _, other = signup("gateway-secret")
    other_token, _ = issue(client, other, SCOPES)
    fallback = client.get(AI + "/starter-kit", headers={**actor, "Accept-Language": "en-US"})
    assert fallback.json()["locale"] == "en" and fallback.json()["profile"]["plan"] is None
    assert client.post(
        API + "/thresholds",
        headers=other,
        json={"metric": "ftp_watts", "value": 709, "effective_from": "2001-01-01"},
    ).is_success
    today = date.today()
    make_plan(client, actor, start_date=str(today), end_date=str(today + timedelta(days=7)))
    assert client.post(
        API + "/thresholds",
        headers=actor,
        json={"metric": "ftp_watts", "value": 243, "effective_from": str(today)},
    ).is_success
    token, auth = issue(client, actor, SCOPES)
    assert client.get(AI + "/starter-kit", headers=auth).status_code == 401
    prompts = []
    for locale in ("ru", "en"):
        response = client.get(AI + "/starter-kit", headers=actor, params={"locale": locale})
        kit = response.json()
        assert response.headers["cache-control"] == "no-store"
        assert "${ENDURANCE_API_TOKEN}" in json.dumps(kit["mcpServers"])
        assert kit["profile"]["thresholds"]["ftp_watts"] == 243
        assert kit["mcpServers"]["endurance-http"]["url"].endswith("/api/mcp")
        assert kit["verification_command"]
        for field in ("skill_markdown", "system_prompt"):
            assert all(
                s in kit[field] for s in ("243", "amateur_1_3y", "endurance", "propose_plan_diff")
            )
        assert all(
            s not in response.text
            for s in (other_token["access_token"], "gateway-secret@", token["access_token"])
        )
        prompts.append(kit["system_prompt"])
    assert prompts[0] != prompts[1]
    commands = [
        {"jsonrpc": "2.0", "id": i, "method": m, "params": p}
        for i, m, p in (
            (
                1,
                "initialize",
                {
                    "protocolVersion": "2025-11-25",
                    "capabilities": {},
                    "clientInfo": {"name": "test", "version": "1"},
                },
            ),
            (2, "tools/list", {}),
        )
    ]
    process = subprocess.run(
        [sys.executable, "-m", "endurance_api.mcp_server.server"],
        input="".join(json.dumps(c) + "\n" for c in commands),
        capture_output=True,
        text=True,
        check=True,
        timeout=15,
        env={
            **os.environ,
            "PYTHONPATH": "apps/api",
            "ENDURANCE_API_TOKEN": token["access_token"],
            "DATABASE_URL": database.url.render_as_string(hide_password=False),
        },
    )
    initialized, listed = map(json.loads, process.stdout.splitlines())
    assert initialized["result"]["capabilities"]["tools"] == {}
    assert len(listed["result"]["tools"]) == 4
    assert UUID(token["id"]).version == 7


def test_scoped_context_isolated_and_redacted(client, signup, database):
    owner, actor = signup("gateway-history")
    stranger, other = signup("gateway-neighbor")
    token, auth = issue(client, actor, ["read:activities", "read:wellness"])
    _, wellness = issue(client, actor, ["read:wellness"])
    for day_actor, note in ((actor, "owner note"), (other, "neighbor note")):
        result = client.put(
            API + "/state-window/checkin",
            headers=day_actor,
            json={"date": "2026-11-15", "fatigue": 2, "sleep_quality": 3, "note": note},
        )
        assert result.is_success
    with database.begin() as db:
        activity = text("""INSERT INTO activities(owner_id,sport,name,duration_sec,merged_into_id)
                           VALUES (:owner,'triathlon',:name,120,:parent) RETURNING id""")
        canonical = db.scalar(activity, {"owner": owner, "name": "Race", "parent": None})
        db.scalar(activity, {"owner": owner, "name": "Duplicate", "parent": canonical})
        db.scalar(activity, {"owner": stranger, "name": "Private race", "parent": None})
        db.execute(
            text("""INSERT INTO activity_segment_laps (owner_id,activity_id,position,sport)
                            VALUES (:owner,:id,0,'swim'),(:owner,:id,1,'T1')"""),
            {"owner": owner, "id": canonical},
        )
        db.execute(
            text("""INSERT INTO activity_samples(activity_id,sampled_at,lat,lon)
                           VALUES (:id,now(),51.987654,19.876543)"""),
            {"id": canonical},
        )
    result = call(client, auth, "get_training_history")
    data = result.json()["result"]["structuredContent"]
    assert data["by_sport"] == {"triathlon": {"count": 1, "duration_sec": 120, "distance_m": None}}
    assert [s["sport"] for s in data["activities"][0]["stages"]] == ["swim", "T1"]
    assert all(word not in result.text for word in ("Duplicate", "Private race", "51.987654"))
    assert client.get(AI + "/context/history", headers=auth).json() == data
    window = client.get(AI + "/context/state-window?date=2026-11-15", headers=wellness)
    assert window.json()["checkin"]["note"] == "owner note" and "neighbor note" not in window.text
    for path in ("/context/history", "/context/plans"):
        assert client.get(AI + path, headers=wellness).status_code == 403
    assert client.delete(TOKENS + "/" + token["id"], headers=other).status_code == 404
    sentinel = "private-validation-sentinel"
    results = [
        client.get(AI + "/starter-kit", headers=actor, params={"locale": sentinel}),
        call(client, auth, "get_state_window", date=sentinel),
        client.post(OAUTH + "/token", data={"code_verifier": sentinel}),
        client.post(TOKENS, headers=actor, json={"scopes": [sentinel]}),
    ]
    for response in results:
        assert response.status_code == 422 and sentinel not in response.text
        assert response.headers["cache-control"] == "no-store"


def test_apply_rechecks_changed_load_and_rejection_is_final(client, signup):
    _, actor = signup("gateway-recheck")
    _, auth = issue(client, actor, ["propose:plan"])
    plan = make_plan(client, actor)["id"]
    assert add_workout(client, actor, plan, day="2026-11-02").is_success
    result = call(
        client,
        auth,
        "propose_plan_diff",
        plan_id=plan,
        operation="add_workout",
        scheduled_date="2026-11-09",
        name="New session",
        sport="running",
        workout_dsl="- 60m Z2",
    )
    path = AI + "/proposals/" + result.json()["result"]["structuredContent"]["id"]
    assert add_workout(client, actor, plan, day="2026-11-10", dsl="- 30m Z2").is_success
    blocked = client.post(path + "/apply", headers=actor)
    assert blocked.status_code == 409 and "weekly_load" in blocked.text
    assert workout_dates(client, actor, plan) == ["2026-11-02", "2026-11-10"]
    assert (
        client.get(AI + "/proposals", headers=actor).json()["proposals"][0]["status"] == "pending"
    )
    assert client.post(path + "/reject", headers=actor).json()["status"] == "rejected"
    assert client.post(path + "/apply", headers=actor).status_code == 409
