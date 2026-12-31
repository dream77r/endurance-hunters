"""Tests for cross-thread AI coach history search (second brain tool)."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session

from endurance_api.models.ai_coach import AiCoachMessage, AiCoachThread
from endurance_api.services import ai_coach_llm as llm


def test_search_coach_history_tool_is_registered_and_prompted(database: Engine, signup):
    owner_id, _ = signup("memory-prompt")
    assert "search_coach_history" in llm.BUILTIN_COACH_TOOLS

    openai_names = {t["function"]["name"] for t in llm._openai_tools()}
    anthropic_names = {t["name"] for t in llm._anthropic_tools()}
    assert "search_coach_history" in openai_names
    assert "search_coach_history" in anthropic_names

    with Session(database) as db:
        ru_prompt = llm._system_prompt(db, UUID(str(owner_id)), "ru", None)
        en_prompt = llm._system_prompt(db, UUID(str(owner_id)), "en", None)
    assert "search_coach_history" in ru_prompt
    assert "search_coach_history" in en_prompt


def test_search_coach_history_cross_thread_isolation_and_ranking(database: Engine, signup):
    alice_id, _ = signup("memory-alice")
    bob_id, _ = signup("memory-bob")
    alice = UUID(str(alice_id))
    bob = UUID(str(bob_id))

    now = datetime.now(UTC)
    with Session(database) as db:
        t_old = AiCoachThread(
            owner_id=alice,
            title="План к марафону",
            archived_at=now - timedelta(days=1),
        )
        t_active = AiCoachThread(
            owner_id=alice,
            title="Разбор колена",
            archived_at=None,
        )
        t_bob = AiCoachThread(
            owner_id=bob,
            title="Чужой диалог",
            archived_at=None,
        )
        db.add_all([t_old, t_active, t_bob])
        db.flush()

        t_old_id = t_old.id
        t_active_id = t_active.id

        db.add_all(
            [
                AiCoachMessage(
                    owner_id=alice,
                    thread_id=t_old_id,
                    role="user",
                    content="В мае хочу пробежать марафон быстрее 3:30, болит колено после темпа.",
                    created_at=now - timedelta(days=10),
                ),
                AiCoachMessage(
                    owner_id=alice,
                    thread_id=t_active_id,
                    role="assistant",
                    content="По колену лучше временно снизить объём и убрать спуски.",
                    created_at=now - timedelta(days=2),
                ),
                AiCoachMessage(
                    owner_id=alice,
                    thread_id=t_active_id,
                    role="user",
                    content="Ок, проверю пульс на 100% усилии в зале.",
                    created_at=now - timedelta(days=1),
                ),
                AiCoachMessage(
                    owner_id=alice,
                    thread_id=t_active_id,
                    role="assistant",
                    content="Длинная заметка: " + ("текст " * 160) + "марафон",
                    created_at=now - timedelta(days=5),
                ),
                AiCoachMessage(
                    owner_id=bob,
                    thread_id=t_bob.id,
                    role="user",
                    content="Секретный марафон Боба и его колено — нельзя показывать Алисе!",
                    created_at=now,
                ),
            ]
        )
        db.commit()

        # Multi-token query ranks message matching both "марафон" and "колено" first,
        # includes archived threads by default, and never leaks Bob's message.
        res = llm.run_coach_tool(
            db,
            alice,
            "search_coach_history",
            {"query": "марафон колено", "limit": 10},
            [],
        )
        assert "error" not in res
        matches = res["matches"]
        assert len(matches) == 3
        assert all("Боба" not in m["content"] for m in matches)
        assert matches[0]["thread_id"] == str(t_old_id)
        assert matches[0]["thread_title"] == "План к марафону"
        assert matches[0]["archived"] is True
        assert matches[0]["role"] == "user"

        # Excluding archived threads hides the old archived thread.
        active_only = llm.run_coach_tool(
            db,
            alice,
            "search_coach_history",
            {"query": "марафон колено", "include_archived": False},
            [],
        )
        assert all(not m["archived"] for m in active_only["matches"])
        assert all(m["thread_id"] == str(t_active_id) for m in active_only["matches"])

        # Long content is truncated safely for compact tool output.
        long_res = llm.run_coach_tool(
            db,
            alice,
            "search_coach_history",
            {"query": "заметка"},
            [],
        )
        assert len(long_res["matches"]) == 1
        assert len(long_res["matches"][0]["content"]) <= 601

        # Wildcard characters are escaped and matched literally.
        pct_res = llm.run_coach_tool(
            db,
            alice,
            "search_coach_history",
            {"query": "100%"},
            [],
        )
        assert len(pct_res["matches"]) == 1
        assert "100%" in pct_res["matches"][0]["content"]

        # Punctuation-only query returns empty matches cleanly.
        empty_res = llm.run_coach_tool(
            db,
            alice,
            "search_coach_history",
            {"query": "!!! ???"},
            [],
        )
        assert empty_res == {"query": "!!! ???", "matches": []}

        # Invalid arguments return a clean error dict.
        bad_res = llm.run_coach_tool(
            db,
            alice,
            "search_coach_history",
            {"query": "марафон", "limit": 99},
            [],
        )
        assert "error" in bad_res
