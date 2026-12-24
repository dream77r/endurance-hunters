"""Private athlete facts: CRUD, isolation, validation and MCP projection."""

from uuid import UUID

from sqlalchemy import text

API = "/api/v1"
FACTS = API + "/athlete-facts"
AI = API + "/ai"


def test_crud_isolation_and_validation(client, signup, database):
    alice_id, alice = signup("facts-alice")
    _, bob = signup("facts-bob")

    assert client.get(FACTS).status_code == 401
    empty = client.get(FACTS, headers=alice)
    assert empty.status_code == 200 and empty.json() == {"facts": []}
    assert empty.headers["cache-control"] == "no-store"

    created = client.post(
        FACTS,
        headers=alice,
        json={"category": "health", "content": "  Берегу левое колено после травмы  "},
    )
    assert created.status_code == 201
    fact = created.json()
    assert UUID(fact["id"]).version == 7
    assert fact["category"] == "health"
    assert fact["content"] == "Берегу левое колено после травмы"
    assert fact["active"] is True
    assert fact["created_at"] and fact["updated_at"]

    for payload in (
        {"category": "unknown", "content": "Text"},
        {"category": "health", "content": ""},
        {"category": "health", "content": "   "},
        {"category": "health", "content": "x" * 501},
        {"content": "Text"},
        {"category": "health"},
    ):
        invalid = client.post(FACTS, headers=alice, json=payload)
        assert invalid.status_code == 422, payload
        assert invalid.json()["detail"] == "Invalid athlete facts input"

    listed = client.get(FACTS, headers=alice)
    assert [item["id"] for item in listed.json()["facts"]] == [fact["id"]]
    assert client.get(FACTS, headers=bob).json() == {"facts": []}

    patched = client.patch(
        f"{FACTS}/{fact['id']}",
        headers=alice,
        json={"content": "Тренировки только до 6 утра", "category": "schedule", "active": False},
    )
    assert patched.status_code == 200
    updated = patched.json()
    assert updated["content"] == "Тренировки только до 6 утра"
    assert updated["category"] == "schedule"
    assert updated["active"] is False
    assert updated["updated_at"] >= fact["updated_at"]

    path = f"{FACTS}/{fact['id']}"
    assert client.patch(path, headers=alice, json={"content": " "}).status_code == 422
    assert client.patch(path, headers=alice, json={"category": None}).status_code == 422
    assert client.patch(path, headers=bob, json={"active": True}).status_code == 404
    assert client.delete(path, headers=bob).status_code == 404

    with database.connect() as db:
        owner = db.scalar(
            text("SELECT owner_id FROM athlete_facts WHERE id=:id"), {"id": fact["id"]}
        )
        assert str(owner) == alice_id

    deleted = client.delete(path, headers=alice)
    assert deleted.status_code == 204
    assert client.delete(path, headers=alice).status_code == 404
    assert client.get(FACTS, headers=alice).json() == {"facts": []}


def issue(client, actor, scopes):
    response = client.post(
        API + "/tokens", headers=actor, json={"name": "Coach", "scopes": scopes}
    )
    assert response.status_code == 201
    return {"Authorization": "Bearer " + response.json()["access_token"]}


def mcp_call(client, headers, tool, **arguments):
    return client.post(
        "/api/mcp",
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {"name": tool, "arguments": arguments},
        },
    )


def test_mcp_returns_only_owner_active_facts_and_checks_scope(client, signup):
    _, alice = signup("facts-mcp-alice")
    _, bob = signup("facts-mcp-bob")
    active = client.post(
        FACTS, headers=alice, json={"category": "life", "content": "Маленький ребёнок дома"}
    ).json()
    hidden = client.post(
        FACTS,
        headers=alice,
        json={"category": "other", "content": "Старая заметка", "active": False},
    ).json()
    client.post(
        FACTS, headers=bob, json={"category": "health", "content": "Чужая травма"}
    )

    wellness = issue(client, alice, ["read:wellness"])
    plan = issue(client, alice, ["read:plan"])
    other = issue(client, bob, ["read:wellness"])

    assert mcp_call(client, plan, "get_state_window").status_code == 403
    window = mcp_call(client, wellness, "get_state_window", date="2026-12-01")
    assert window.status_code == 200
    content = window.json()["result"]["structuredContent"]
    assert content["athlete_facts"] == [
        {"category": active["category"], "content": active["content"]}
    ]
    assert hidden["content"] not in window.text

    rest = client.get(AI + "/context/state-window", headers=wellness, params={"date": "2026-12-01"})
    assert rest.status_code == 200
    assert rest.json()["athlete_facts"] == [
        {"category": active["category"], "content": active["content"]}
    ]

    guide = mcp_call(client, plan, "get_methodology_guide", locale="ru")
    assert guide.status_code == 200
    assert guide.json()["result"]["structuredContent"]["athlete_facts"] == [
        {"category": active["category"], "content": active["content"]}
    ]

    bob_window = mcp_call(client, other, "get_state_window", date="2026-12-01")
    bob_facts = bob_window.json()["result"]["structuredContent"]["athlete_facts"]
    assert {fact["content"] for fact in bob_facts} == {"Чужая травма"}
    assert active["content"] not in bob_window.text
