"""Integration tests for persistent AI coach threads, soft-archive, and migration 0042."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine, text
from test_migration_0005 import run_alembic, tables

from endurance_api.services import ai_coach_llm as llm

API = "/api/v1/ai/coach"


def _stub_coach(monkeypatch: pytest.MonkeyPatch, reply_prefix: str = "Ответ") -> None:
    def fake_chat(
        _db: Any,
        _settings: Any,
        _owner: UUID,
        *,
        messages: list[dict[str, str]],
        locale: str = "ru",
        week_context: str | None = None,
    ):
        del locale, week_context
        last = messages[-1]["content"]
        return (
            llm.ChatResult(
                reply=f"{reply_prefix}: {last}",
                proposals=[],
                prompt_tokens=10,
                completion_tokens=5,
            ),
            True,
            1000,
            "test-model",
        )

    monkeypatch.setattr(llm, "chat_with_coach", fake_chat)


def test_ai_coach_threads_lifecycle_and_soft_archive(
    client, signup, database, monkeypatch: pytest.MonkeyPatch
):
    _stub_coach(monkeypatch)
    alice_id, alice = signup("threads-alice")
    _, bob = signup("threads-bob")

    assert client.get(f"{API}/threads").status_code == 401
    assert client.get(f"{API}/threads", headers=alice).json() == {"threads": []}
    empty_msgs = client.get(f"{API}/messages", headers=alice)
    assert empty_msgs.status_code == 200
    assert empty_msgs.json() == {"thread_id": None, "messages": [], "has_more": False}

    # First chat without thread_id creates a thread automatically.
    c1 = client.post(
        f"{API}/chat",
        headers=alice,
        json={"messages": [{"role": "user", "content": "Собери план на неделю"}]},
    )
    assert c1.status_code == 200
    t1 = c1.json()["thread_id"]
    assert UUID(t1)
    assert c1.json()["thread_title"] == "Собери план на неделю"

    # Follow-up in the same thread keeps messages grouped together.
    c2 = client.post(
        f"{API}/chat",
        headers=alice,
        json={
            "thread_id": t1,
            "messages": [
                {"role": "user", "content": "Собери план на неделю"},
                {"role": "assistant", "content": "Ответ: Собери план на неделю"},
                {"role": "user", "content": "Сделай среду легче"},
            ],
        },
    )
    assert c2.status_code == 200
    assert c2.json()["thread_id"] == t1

    # Starting a new chat without thread_id creates a second thread without touching the first.
    c3 = client.post(
        f"{API}/chat",
        headers=alice,
        json={"messages": [{"role": "user", "content": "Разбери мой сон за неделю"}]},
    )
    assert c3.status_code == 200
    t2 = c3.json()["thread_id"]
    assert t2 != t1

    # List threads newest first with message counts and previews.
    listed = client.get(f"{API}/threads", headers=alice)
    assert listed.status_code == 200
    threads = listed.json()["threads"]
    assert [row["id"] for row in threads] == [t2, t1]
    assert threads[0]["message_count"] == 2
    assert threads[0]["last_message_preview"] == "Ответ: Разбери мой сон за неделю"
    assert threads[1]["message_count"] == 4
    assert threads[1]["last_message_preview"] == "Ответ: Сделай среду легче"

    # Default GET /messages returns the latest active thread.
    default_msgs = client.get(f"{API}/messages", headers=alice).json()
    assert default_msgs["thread_id"] == t2
    assert len(default_msgs["messages"]) == 2

    # Fetching older thread returns its full history and supports cursor pagination.
    t1_page1 = client.get(
        f"{API}/messages",
        headers=alice,
        params={"thread_id": t1, "limit": 2},
    ).json()
    assert t1_page1["thread_id"] == t1
    assert t1_page1["has_more"] is True
    assert [m["content"] for m in t1_page1["messages"]] == [
        "Сделай среду легче",
        "Ответ: Сделай среду легче",
    ]
    t1_page2 = client.get(
        f"{API}/messages",
        headers=alice,
        params={"thread_id": t1, "limit": 2, "before_id": t1_page1["messages"][0]["id"]},
    ).json()
    assert t1_page2["has_more"] is False
    assert [m["content"] for m in t1_page2["messages"]] == [
        "Собери план на неделю",
        "Ответ: Собери план на неделю",
    ]

    # Isolation: Bob cannot see or touch Alice's threads.
    assert client.get(f"{API}/threads", headers=bob).json() == {"threads": []}
    assert client.get(f"{API}/messages", headers=bob, params={"thread_id": t1}).status_code == 404
    assert (
        client.post(
            f"{API}/chat",
            headers=bob,
            json={"thread_id": t1, "messages": [{"role": "user", "content": "hi"}]},
        ).status_code
        == 404
    )
    assert client.post(f"{API}/threads/{t1}/archive", headers=bob).status_code == 404
    assert client.delete(f"{API}/threads/{t1}", headers=bob).status_code == 404

    # Deleting a thread soft-archives it: hidden from user, retained in DB for server.
    assert client.delete(f"{API}/threads/{t1}", headers=alice).status_code == 204
    assert [row["id"] for row in client.get(f"{API}/threads", headers=alice).json()["threads"]] == [
        t2
    ]
    assert client.get(f"{API}/messages", headers=alice, params={"thread_id": t1}).status_code == 404
    assert (
        client.post(
            f"{API}/chat",
            headers=alice,
            json={"thread_id": t1, "messages": [{"role": "user", "content": "again"}]},
        ).status_code
        == 404
    )

    # DELETE /messages also soft-archives active threads rather than removing rows.
    assert client.delete(f"{API}/messages", headers=alice).status_code == 204
    assert client.get(f"{API}/threads", headers=alice).json() == {"threads": []}
    assert client.get(f"{API}/messages", headers=alice).json() == {
        "thread_id": None,
        "messages": [],
        "has_more": False,
    }

    with database.connect() as db:
        total_threads = db.scalar(
            text("SELECT count(*) FROM ai_coach_threads WHERE owner_id = :owner"),
            {"owner": alice_id},
        )
        archived_threads = db.scalar(
            text(
                "SELECT count(*) FROM ai_coach_threads "
                "WHERE owner_id = :owner AND archived_at IS NOT NULL"
            ),
            {"owner": alice_id},
        )
        total_messages = db.scalar(
            text("SELECT count(*) FROM ai_coach_messages WHERE owner_id = :owner"),
            {"owner": alice_id},
        )
        assert total_threads == 2
        assert archived_threads == 2
        assert total_messages == 6


def test_ai_coach_create_thread_endpoint(client, signup, monkeypatch: pytest.MonkeyPatch):
    _stub_coach(monkeypatch)
    _, alice = signup("threads-explicit")
    created = client.post(f"{API}/threads", headers=alice, json={"title": "  Марафон  осенью  "})
    assert created.status_code == 201
    thread = created.json()
    assert thread["title"] == "Марафон осенью"
    assert thread["message_count"] == 0
    assert thread["last_message_preview"] == ""

    empty_title = client.post(f"{API}/threads", headers=alice, json={})
    assert empty_title.status_code == 201
    t_id = empty_title.json()["id"]
    sent = client.post(
        f"{API}/chat",
        headers=alice,
        json={"thread_id": t_id, "messages": [{"role": "user", "content": "Первая цель"}]},
    )
    assert sent.status_code == 200
    assert sent.json()["thread_id"] == t_id
    assert sent.json()["thread_title"] == "Первая цель"

    archived = client.post(f"{API}/threads/{t_id}/archive", headers=alice)
    assert archived.status_code == 200
    assert archived.json()["id"] == t_id
    assert archived.json()["archived_at"]


def test_ai_coach_threads_migration_0042_backfills_and_roundtrips(database):
    name = "eh_mig42_" + uuid4().hex
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as db:
        db.execute(text(f'CREATE DATABASE "{name}"'))
    engine = create_engine(database.url.set(database=name), hide_parameters=True)
    url = engine.url.render_as_string(hide_password=False)
    try:
        run_alembic(url, "upgrade", "0041")
        assert "ai_coach_threads" not in tables(engine)
        t0 = datetime(2026, 12, 1, 10, 0, tzinfo=UTC)
        with engine.begin() as db:
            owner = db.scalar(
                text(
                    "INSERT INTO users(email,password_hash) "
                    "VALUES ('mig42@example.org','test') RETURNING id"
                )
            )
            db.execute(
                text(
                    "INSERT INTO ai_coach_messages(id, owner_id, role, content, created_at) "
                    "VALUES (:id, :owner, 'user', 'План   на   зиму', :ts)"
                ),
                {"id": uuid4(), "owner": owner, "ts": t0},
            )
            db.execute(
                text(
                    "INSERT INTO ai_coach_messages(id, owner_id, role, content, created_at) "
                    "VALUES (:id, :owner, 'assistant', 'Начнём с базы', :ts)"
                ),
                {"id": uuid4(), "owner": owner, "ts": t0 + timedelta(seconds=5)},
            )

        run_alembic(url, "upgrade", "0042")
        assert "ai_coach_threads" in tables(engine)
        with engine.begin() as db:
            thread_row = db.execute(
                text("SELECT id, title, created_at, updated_at, archived_at FROM ai_coach_threads")
            ).one()
            assert thread_row.title == "План на зиму"
            assert thread_row.archived_at is None
            assert thread_row.updated_at > thread_row.created_at
            linked = db.scalar(
                text(
                    "SELECT count(*) FROM ai_coach_messages "
                    "WHERE thread_id = :tid"
                ),
                {"tid": thread_row.id},
            )
            assert linked == 2
            db.execute(text("DELETE FROM users WHERE email = 'mig42@example.org'"))
            assert db.scalar(text("SELECT count(*) FROM ai_coach_threads")) == 0
            assert db.scalar(text("SELECT count(*) FROM ai_coach_messages")) == 0

        run_alembic(url, "downgrade", "0041")
        assert "ai_coach_threads" not in tables(engine)
        run_alembic(url, "upgrade", "0042")
        assert "ai_coach_threads" in tables(engine)

        # Idempotency check: upgrading to 0042 when tables/columns already exist
        # (matching production where ai_coach_threads was pre-created) must succeed.
        with engine.begin() as db:
            db.execute(text("UPDATE alembic_version SET version_num = '0041'"))
        run_alembic(url, "upgrade", "0042")
        assert "ai_coach_threads" in tables(engine)
    finally:
        engine.dispose()
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))
        admin.dispose()
