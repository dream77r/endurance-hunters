"""MCP tool descriptors and HTTP discovery without live credentials or a database."""

from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from test_mcp_and_scoped_tokens import call

from endurance_api.core.config import Settings
from endurance_api.main import create_app
from endurance_api.models.api_tokens import ApiToken
from endurance_api.services import ai_proposals, ai_starter_kit, athlete_facts
from endurance_api.services.scoped_tokens import scoped_bearer

ORIGIN = "https://endurance-hunters.org"
METADATA = "/.well-known/oauth-protected-resource"
SCOPES = {
    "get_state_window": "read:wellness",
    "get_training_history": "read:activities",
    "get_methodology_guide": "read:plan",
    "propose_plan_diff": "propose:plan",
}


def app_for(public_origin: str):
    return create_app(
        settings=Settings(
            database_url="sqlite://",
            secret_key="",
            rp_id="localhost",
            origin="http://localhost:8080",
            public_origin=public_origin,
            telegram_client_id="",
            smtp_host="",
            smtp_port=587,
            smtp_from="",
            smtp_user="",
            smtp_password="",
        )
    )


def test_mcp_tool_descriptors():
    app = app_for(ORIGIN)
    app.dependency_overrides[scoped_bearer] = lambda: ApiToken(scopes=list(SCOPES.values()))
    with TestClient(app) as client:
        response = client.post("/api/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
    tools = {tool["name"]: tool for tool in response.json()["result"]["tools"]}
    assert tools.keys() == SCOPES.keys()
    for name, tool in tools.items():
        hints = tool["annotations"]
        assert hints["title"] == tool["title"] and tool["title"]
        assert hints["readOnlyHint"] is (name != "propose_plan_diff")
        assert hints["destructiveHint"] is False
        assert hints["openWorldHint"] is False
        assert tool["_meta"]["securitySchemes"] == [{"type": "oauth2", "scopes": [SCOPES[name]]}]
        assert tool["inputSchema"]["type"] == "object"
    proposal = tools["propose_plan_diff"]
    assert proposal["annotations"]["idempotentHint"] is False
    assert "pending" in proposal["description"] and "approval" in proposal["description"]


@pytest.mark.parametrize(
    ("configured", "expected"), [(ORIGIN + "/", ORIGIN), ("", "http://localhost:8080")]
)
def test_mcp_challenges_and_metadata_use_configured_origin(configured, expected):
    app = app_for(configured)
    headers = {"Host": "wrong.example", "X-Forwarded-Host": "proxy.example"}
    with TestClient(app, headers=headers) as client:
        metadata = expected + METADATA + "/api/mcp"
        for response in (client.get("/api/mcp"), client.post("/api/mcp", json={})):
            assert response.status_code == 401
            assert response.headers["www-authenticate"] == f'Bearer resource_metadata="{metadata}"'
        resource = client.get(METADATA + "/api/mcp").json()
        assert resource == client.get(METADATA).json()
        assert resource["resource"] == expected + "/api/mcp"
        assert resource["authorization_servers"] == [expected]
        assert set(resource["scopes_supported"]) == set(SCOPES.values())
        oauth = client.get("/.well-known/oauth-authorization-server").json()
        assert oauth["issuer"] == expected
        assert oauth["code_challenge_methods_supported"] == ["S256"]
        assert oauth["token_endpoint_auth_methods_supported"] == ["none"]
        for endpoint, path in (
            ("authorization", "authorize"),
            ("registration", "register"),
            ("token", "token"),
        ):
            assert oauth[f"{endpoint}_endpoint"] == expected + "/api/v1/oauth/" + path

        app.dependency_overrides[scoped_bearer] = lambda: ApiToken(
            owner_id=uuid4(), scopes=["read:plan"]
        )
        denied = call(client, {}, "get_state_window")
        assert denied.status_code == 403
        assert denied.json()["error"]["message"] == "Insufficient scope"
        assert denied.headers["www-authenticate"] == (
            'Bearer error="insufficient_scope", scope="read:wellness", '
            f'resource_metadata="{metadata}"'
        )


def test_plan_scope_excludes_health_facts_unless_wellness_granted(monkeypatch):
    monkeypatch.setattr(ai_starter_kit, "guide", lambda *a, **kw: {})
    facts = [
        {"category": "training", "content": "morning"},
        {"category": "health", "content": "sensitive"},
    ]
    monkeypatch.setattr(athlete_facts, "active_facts", lambda *_: facts)
    app = app_for(ORIGIN)
    token = ApiToken(owner_id=uuid4(), scopes=["read:plan"])
    app.dependency_overrides[scoped_bearer] = lambda: token
    with TestClient(app) as client:
        for include_health in (False, True):
            if include_health:
                token.scopes.append("read:wellness")
            response = call(client, {}, "get_methodology_guide")
            rest = client.get("/api/v1/ai/context/plans")
            assert ("sensitive" in response.text) is include_health
            assert rest.json() == response.json()["result"]["structuredContent"]
            assert rest.json()["athlete_facts"] == (facts if include_health else facts[:1])


def test_propose_only_does_not_expose_existing_workouts(monkeypatch):
    preview = {"before": {"name": "sensitive"}}
    pending = {"id": str(uuid4()), "status": "pending", "diff_payload": {"preview": preview}}
    monkeypatch.setattr(ai_proposals, "propose", lambda *a, **kw: pending)
    app = app_for(ORIGIN)
    token = ApiToken(owner_id=uuid4(), scopes=["propose:plan"])
    app.dependency_overrides[scoped_bearer] = lambda: token
    with TestClient(app) as client:
        for include_plan in (False, True):
            if include_plan:
                token.scopes.append("read:plan")
            response = call(
                client,
                {},
                "propose_plan_diff",
                plan_id=str(uuid4()),
                operation="edit_workout",
                workout_id=str(uuid4()),
                status="skipped",
            )
            result = response.json()["result"]["structuredContent"]
            assert result["id"] == pending["id"] and result["status"] == "pending"
            assert ("sensitive" in response.text) is include_plan


@pytest.mark.parametrize(("name", "scope"), SCOPES.items())
def test_mcp_lists_only_granted_tools(name, scope):
    app = app_for(ORIGIN)
    app.dependency_overrides[scoped_bearer] = lambda: ApiToken(scopes=[scope])
    with TestClient(app) as client:
        response = client.post("/api/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
        assert [tool["name"] for tool in response.json()["result"]["tools"]] == [name]
        for other in SCOPES.keys() - {name}:
            assert call(client, {}, other).status_code == 403
