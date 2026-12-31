"""Unit tests for built-in AI coach provider catalog, vault, SSRF guard, and token limits."""

from __future__ import annotations

import json
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi import HTTPException

from endurance_api.core.config import Settings
from endurance_api.models.ai_coach import AiCoachTokenUsage
from endurance_api.models.planning import MacroCycle
from endurance_api.services import ai_coach_llm as llm


def _settings(**overrides: Any) -> Settings:
    base = Settings(
        database_url="postgresql+psycopg://localhost/endurance",
        secret_key="test-secret-key-for-ai-coach-vault",
        rp_id="localhost",
        origin="http://localhost:8080",
        telegram_client_id="",
        smtp_host="",
        smtp_port=587,
        smtp_from="",
        smtp_user="",
        smtp_password="",
    )
    return replace(base, **overrides)


def test_provider_catalog_includes_opencode_go_codex_claude_grok_deepseek_gemini_openrouter():
    ids = {item["id"] for item in llm.provider_catalog()}
    assert {
        "opencode_go",
        "openai",
        "anthropic",
        "xai",
        "deepseek",
        "gemini",
        "openrouter",
        "custom",
    }.issubset(ids)
    assert llm.PROVIDERS["openrouter"].supports_oauth is True
    assert llm.PROVIDERS["anthropic"].transport == "anthropic"
    assert llm.PROVIDERS["opencode_go"].transport == "openai"


def test_api_key_encryption_roundtrip_and_hint():
    settings = _settings()
    ciphertext, hint = llm.encrypt_api_key(settings, "sk-opencode-go-secret-9876")
    assert b"secret-9876" not in ciphertext
    assert hint == "...9876"
    assert llm.decrypt_api_key(settings, ciphertext) == "sk-opencode-go-secret-9876"


def test_validate_base_url_blocks_ssrf_targets():
    assert llm.validate_base_url("https://opencode.ai/zen/go/v1/") == "https://opencode.ai/zen/go/v1"
    for bad in (
        "http://api.openai.com/v1",
        "https://localhost/v1",
        "https://127.0.0.1/v1",
        "https://169.254.169.254/latest",
        "https://10.0.0.1/v1",
        "https://internal.local/v1",
    ):
        with pytest.raises(HTTPException) as exc_info:
            llm.validate_base_url(bad)
        assert exc_info.value.status_code == 422


def test_server_default_enforces_daily_token_limit(monkeypatch: pytest.MonkeyPatch):
    owner = uuid4()
    settings = _settings(
        ai_coach_default_provider="opencode_go",
        ai_coach_default_api_key="sk-server-shared-key",
        ai_coach_default_model="deepseek-v3.2",
        ai_coach_default_daily_token_limit=1000,
    )

    class FakeSession:
        def __init__(self) -> None:
            self.usage: AiCoachTokenUsage | None = None

        def get(self, model: Any, pk: Any) -> Any:
            if model is AiCoachTokenUsage:
                return self.usage
            return None

        def add(self, obj: Any) -> None:
            if isinstance(obj, AiCoachTokenUsage):
                self.usage = obj

        def flush(self) -> None:
            pass

    fake_db = FakeSession()
    monkeypatch.setattr(llm, "_system_prompt", lambda *_a, **_kw: "system")
    monkeypatch.setattr(
        llm,
        "_run_openai_loop",
        lambda *_a, **_kw: llm.ChatResult(
            reply="План готов",
            proposals=[],
            prompt_tokens=400,
            completion_tokens=200,
        ),
    )

    res1, using_server, remaining, model = llm.chat_with_coach(
        fake_db,  # type: ignore[arg-type]
        settings,
        owner,
        messages=[{"role": "user", "content": "Привет"}],
        locale="ru",
    )
    assert res1.reply == "План готов"
    assert using_server is True
    assert model == "deepseek-v3.2"
    assert remaining == 400

    # Push usage over the daily limit and verify 429 is raised before calling provider again
    fake_db.usage = AiCoachTokenUsage(
        owner_id=owner,
        usage_date=date.today(),
        prompt_tokens=700,
        completion_tokens=300,
        total_tokens=1000,
        requests_count=2,
    )
    with pytest.raises(HTTPException) as exc_info:
        llm.chat_with_coach(
            fake_db,  # type: ignore[arg-type]
            settings,
            owner,
            messages=[{"role": "user", "content": "Ещё вопрос"}],
            locale="ru",
        )
    assert exc_info.value.status_code == 429
    assert exc_info.value.detail["code"] == "daily_token_limit_reached"  # type: ignore[index]


def test_system_prompt_forbids_disclosing_underlying_model(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(
        llm.ai_starter_kit,
        "guide",
        lambda *_a, **_kw: {
            "has_active_plan": False,
            "reference_date": "2026-12-18",
            "experience": "beginner",
            "goal": "endurance",
            "axes": {},
            "thresholds": {},
            "plan": None,
        },
    )
    monkeypatch.setattr(llm, "visible_facts", lambda *_a, **_kw: [])
    ru_prompt = llm._system_prompt(None, uuid4(), "ru", None)  # type: ignore[arg-type]
    en_prompt = llm._system_prompt(None, uuid4(), "en", None)  # type: ignore[arg-type]
    assert "не называй и не намекай" in ru_prompt
    assert "языковой модели" in ru_prompt
    assert "STRICT CONFIDENTIALITY RULE" in en_prompt
    assert "underlying LLM" in en_prompt


def test_system_prompt_keeps_exact_power_range_separate_from_zone(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(
        llm.ai_starter_kit,
        "guide",
        lambda *_a, **_kw: {
            "has_active_plan": True,
            "reference_date": "2026-12-21",
            "experience": "amateur_1_3y",
            "goal": "endurance",
            "axes": {},
            "thresholds": {"ftp_watts": 230},
            "plan": None,
        },
    )
    monkeypatch.setattr(llm, "visible_facts", lambda *_a, **_kw: [])
    ru_prompt = llm._system_prompt(None, uuid4(), "ru", None)  # type: ignore[arg-type]
    en_prompt = llm._system_prompt(None, uuid4(), "en", None)  # type: ignore[arg-type]
    assert "150-170W" in ru_prompt and "150-170W" in en_prompt
    assert "Z2" in ru_prompt and "Z2" in en_prompt
    schema = json.dumps(llm.TOOLS["propose_plan_diff"][2], ensure_ascii=False)
    assert "150-170W" in schema


def test_admin_flag_and_db_server_settings_override_env():
    admin_id = uuid4()
    other_id = uuid4()
    settings = _settings(garmin_personal_owner=admin_id)
    assert settings.is_admin(admin_id) is True
    assert settings.is_admin(other_id) is False

    from endurance_api.models.ai_coach import AiCoachServerSettings

    enc, hint = llm.encrypt_api_key(settings, "sk-admin-shared-key-4321")
    server_row = AiCoachServerSettings(
        id=1,
        enabled=True,
        provider="deepseek",
        base_url=None,
        model="deepseek-chat",
        encrypted_api_key=enc,
        key_hint=hint,
        daily_token_limit=25_000,
    )

    class FakeSession:
        def get(self, model: Any, pk: Any) -> Any:
            if model is AiCoachServerSettings and pk == 1:
                return server_row
            return None

    fake_db = FakeSession()
    ready, limit = llm.server_default_status(fake_db, settings)  # type: ignore[arg-type]
    assert ready is True
    assert limit == 25_000
    preset, base_url, api_key, model, using_server, resolved_limit = llm.resolve_credentials(
        fake_db,  # type: ignore[arg-type]
        settings,
        other_id,
    )
    assert preset.id == "deepseek"
    assert base_url == "https://api.deepseek.com/v1"
    assert api_key == "sk-admin-shared-key-4321"
    assert model == "deepseek-chat"
    assert using_server is True
    assert resolved_limit == 25_000


def test_run_coach_tool_catches_workout_dsl_error(monkeypatch: pytest.MonkeyPatch):
    from endurance_api.services.workout_dsl import WorkoutDslError

    monkeypatch.setattr(llm.ai_proposals.PROPOSAL, "validate_python", lambda args: args)

    def _boom(*_a: Any, **_kw: Any):
        raise WorkoutDslError("step needs a duration or distance")

    monkeypatch.setattr(llm.ai_proposals, "propose_for_owner", _boom)
    res = llm.run_coach_tool(None, uuid4(), "propose_plan_diff", {}, [])  # type: ignore[arg-type]
    assert "error" in res
    assert "step needs a duration or distance" in res["error"]
    assert "workout_dsl" in res["error"]


class _FakeDb:
    def __init__(self) -> None:
        self.flushed = 0

    def flush(self) -> None:
        self.flushed += 1


def test_builtin_tool_schemas_include_season_and_fact_tools_only_for_builtin_coach():
    openai_names = {tool["function"]["name"] for tool in llm._openai_tools()}
    anthropic_names = {tool["name"] for tool in llm._anthropic_tools()}
    expected = {
        "create_season_plan",
        "update_season_plan",
        "save_athlete_fact",
        "update_athlete_fact",
    }
    assert expected <= openai_names
    assert expected <= anthropic_names
    assert "create_season_plan" not in llm.TOOLS
    assert "update_season_plan" not in llm.TOOLS
    assert "save_athlete_fact" not in llm.TOOLS
    assert "update_athlete_fact" not in llm.TOOLS


def test_save_athlete_fact_returns_existing_duplicate_without_creating(
    monkeypatch: pytest.MonkeyPatch,
):
    now = datetime.now(UTC)
    existing = SimpleNamespace(
        id=uuid4(),
        category="schedule",
        content="Готов тренироваться 6 дней в неделю",
        active=True,
        created_at=now,
        updated_at=now,
    )
    monkeypatch.setattr(llm.athlete_facts, "find_duplicate", lambda *_a, **_kw: existing)

    def fail_create(*_a: Any, **_kw: Any) -> None:
        raise AssertionError("duplicate must not be created")

    monkeypatch.setattr(llm.athlete_facts, "create_fact", fail_create)
    db = _FakeDb()
    result = llm.run_coach_tool(
        db,  # type: ignore[arg-type]
        uuid4(),
        "save_athlete_fact",
        {"category": "schedule", "content": "готов тренироваться 6 дней в неделю."},
        [],
    )
    assert result["id"] == str(existing.id)
    assert result["duplicate"] is True
    assert db.flushed == 0


def test_create_season_plan_uses_safe_defaults_and_returns_plan_id(
    monkeypatch: pytest.MonkeyPatch,
):
    owner = uuid4()
    plan_id = uuid4()
    captured: dict[str, Any] = {}
    monkeypatch.setattr(llm, "today_utc", lambda: date(2026, 12, 18))

    def fake_create_plan(db: Any, owner_id: UUID, **kwargs: Any) -> MacroCycle:
        captured.update({"db": db, "owner_id": owner_id, **kwargs})
        now = datetime.now(UTC)
        return MacroCycle(
            id=plan_id,
            owner_id=owner_id,
            name=kwargs["name"],
            goal=kwargs["goal"],
            experience=kwargs["experience"],
            season_structure=kwargs["season_structure"],
            intensity_distribution=kwargs["intensity_distribution"],
            workout_focus=kwargs["workout_focus"],
            start_date=kwargs["start_date"],
            end_date=kwargs["end_date"],
            created_at=now,
            updated_at=now,
        )

    monkeypatch.setattr(llm.planning, "create_plan", fake_create_plan)
    db = _FakeDb()
    result = llm.run_coach_tool(
        db,  # type: ignore[arg-type]
        owner,
        "create_season_plan",
        {"name": "Первый сезон", "goal": "speed", "experience": "amateur_1_3y"},
        [],
    )

    assert result["id"] == str(plan_id)
    assert result["name"] == "Первый сезон"
    assert result["goal"] == "speed"
    assert captured["owner_id"] == owner
    assert captured["season_structure"] == "linear"
    assert captured["intensity_distribution"] == "polarized_80_20"
    assert captured["workout_focus"] == "speed"
    assert captured["start_date"] == date(2026, 12, 18)
    assert captured["end_date"] == date(2026, 12, 18) + timedelta(weeks=12)
    assert db.flushed == 1


def test_create_season_plan_enforces_beginner_guardrails():
    owner = uuid4()
    db = _FakeDb()
    for unsafe, expected_code in (
        (
            {"season_structure": "block"},
            "block_periodization_requires_experience",
        ),
        (
            {"intensity_distribution": "norwegian_threshold"},
            "norwegian_threshold_requires_experience",
        ),
    ):
        result = llm.run_coach_tool(
            db,  # type: ignore[arg-type]
            owner,
            "create_season_plan",
            {"experience": "beginner_lt_1y", **unsafe},
            [],
        )
        assert "error" in result
        codes = {item["code"] for item in result["violations"]}
        assert expected_code in codes
    assert db.flushed == 0


def test_update_season_plan_updates_active_plan_in_place(
    monkeypatch: pytest.MonkeyPatch,
):
    owner = uuid4()
    plan_id = uuid4()
    captured: dict[str, Any] = {}
    monkeypatch.setattr(llm, "today_utc", lambda: date(2026, 12, 18))
    monkeypatch.setattr(
        llm.ai_starter_kit,
        "guide",
        lambda *_a, **_kw: {"plan": {"id": str(plan_id)}},
    )

    def fake_update_plan(
        db: Any, owner_id: UUID, pid: UUID, **kwargs: Any
    ) -> MacroCycle:
        captured.update({"db": db, "owner_id": owner_id, "plan_id": pid, **kwargs})
        now = datetime.now(UTC)
        return MacroCycle(
            id=pid,
            owner_id=owner_id,
            name="Base",
            goal="endurance",
            experience=kwargs["experience"],
            season_structure="linear",
            intensity_distribution="polarized_80_20",
            workout_focus="endurance",
            start_date=date(2026, 6, 22),
            end_date=date(2027, 1, 10),
            created_at=now,
            updated_at=now,
        )

    monkeypatch.setattr(llm.planning, "update_plan", fake_update_plan)
    db = _FakeDb()
    result = llm.run_coach_tool(
        db,  # type: ignore[arg-type]
        owner,
        "update_season_plan",
        {"experience": "experienced_5y_plus"},
        [],
    )
    assert result["id"] == str(plan_id)
    assert result["experience"] == "experienced_5y_plus"
    assert captured["owner_id"] == owner
    assert captured["plan_id"] == plan_id
    assert captured["experience"] == "experienced_5y_plus"
    assert db.flushed == 1


def test_update_season_plan_handles_missing_and_guardrail_block(
    monkeypatch: pytest.MonkeyPatch,
):
    owner = uuid4()
    db = _FakeDb()
    monkeypatch.setattr(
        llm.ai_starter_kit,
        "guide",
        lambda *_a, **_kw: {"plan": None},
    )
    missing = llm.run_coach_tool(
        db,  # type: ignore[arg-type]
        owner,
        "update_season_plan",
        {"experience": "experienced_5y_plus"},
        [],
    )
    assert "error" in missing
    assert db.flushed == 0

    def fake_blocked(*_a: Any, **_kw: Any) -> MacroCycle:
        from endurance_api.services import guardrails

        violations = guardrails.authoring_violations(
            "beginner_lt_1y", "block", "norwegian_threshold"
        )
        raise llm.planning.GuardrailBlocked(violations)

    monkeypatch.setattr(llm.planning, "update_plan", fake_blocked)
    blocked = llm.run_coach_tool(
        db,  # type: ignore[arg-type]
        owner,
        "update_season_plan",
        {"plan_id": str(uuid4()), "experience": "beginner_lt_1y"},
        [],
    )
    assert blocked["error"] == "Guardrail blocked"
    assert {item["code"] for item in blocked["violations"]} == {
        "block_periodization_requires_experience",
        "norwegian_threshold_requires_experience",
    }
    assert db.flushed == 0


def test_save_athlete_fact_stores_trimmed_answer(monkeypatch: pytest.MonkeyPatch):
    owner = uuid4()
    fact_id = uuid4()
    captured: dict[str, Any] = {}

    def fake_create_fact(
        db: Any, owner_id: UUID, category: str, content: str
    ) -> SimpleNamespace:
        captured.update(
            {"db": db, "owner_id": owner_id, "category": category, "content": content}
        )
        now = datetime.now(UTC)
        return SimpleNamespace(
            id=fact_id,
            category=category,
            content=content,
            active=True,
            created_at=now,
            updated_at=now,
        )

    monkeypatch.setattr(llm.athlete_facts, "create_fact", fake_create_fact)
    monkeypatch.setattr(llm.athlete_facts, "find_duplicate", lambda *_a, **_kw: None)
    db = _FakeDb()
    result = llm.run_coach_tool(
        db,  # type: ignore[arg-type]
        owner,
        "save_athlete_fact",
        {"category": "schedule", "content": "  Тренировки до 7 утра  "},
        [],
    )

    assert result["id"] == str(fact_id)
    assert result["category"] == "schedule"
    assert result["content"] == "Тренировки до 7 утра"
    assert result["active"] is True
    assert captured["owner_id"] == owner
    assert captured["category"] == "schedule"
    assert captured["content"] == "Тренировки до 7 утра"
    assert db.flushed == 1

    invalid = llm.run_coach_tool(
        db,  # type: ignore[arg-type]
        owner,
        "save_athlete_fact",
        {"category": "unknown", "content": "Text"},
        [],
    )
    assert "error" in invalid


def test_system_prompt_adds_onboarding_only_without_active_plan(
    monkeypatch: pytest.MonkeyPatch,
):
    def guide(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        return {
            "has_active_plan": False,
            "reference_date": "2026-12-18",
            "experience": "beginner_lt_1y",
            "goal": "endurance",
            "axes": {},
            "thresholds": {},
            "plan": None,
        }

    monkeypatch.setattr(llm.ai_starter_kit, "guide", guide)
    monkeypatch.setattr(llm, "visible_facts", lambda *_a, **_kw: [])
    ru_prompt = llm._system_prompt(None, uuid4(), "ru", None)  # type: ignore[arg-type]
    en_prompt = llm._system_prompt(None, uuid4(), "en", None)  # type: ignore[arg-type]
    for prompt in (ru_prompt, en_prompt):
        assert "save_athlete_fact" in prompt
        assert "create_season_plan" in prompt
        assert "propose_plan_diff" in prompt
        assert "3–4" in prompt
    assert "онбординг" in ru_prompt
    assert "стаж" in ru_prompt.lower()
    assert "не называй и не намекай" in ru_prompt
    assert "onboarding" in en_prompt
    assert "experience" in en_prompt.lower()
    assert "STRICT CONFIDENTIALITY RULE" in en_prompt

    monkeypatch.setattr(
        llm.ai_starter_kit,
        "guide",
        lambda *_a, **_kw: {**guide(), "has_active_plan": True, "plan": {"id": "p"}},
    )
    ru_active = llm._system_prompt(None, uuid4(), "ru", None)  # type: ignore[arg-type]
    en_active = llm._system_prompt(None, uuid4(), "en", None)  # type: ignore[arg-type]
    for prompt in (ru_active, en_active):
        assert "save_athlete_fact" not in prompt
        assert "create_season_plan" not in prompt
        assert "3–4" not in prompt
        assert "update_season_plan" in prompt
    assert "Календарь → Стаж" in ru_active
    assert "Calendar → Experience" in en_active


def test_openai_loop_sends_provider_headers(monkeypatch: pytest.MonkeyPatch):
    import httpx

    owner = uuid4()
    captured_headers: list[dict[str, str]] = []

    class FakeClient:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        def __enter__(self) -> FakeClient:
            return self

        def __exit__(self, *_args: Any) -> None:
            pass

        def post(
            self, url: str, *, headers: dict[str, str], json: Any, timeout: Any = None
        ) -> httpx.Response:
            del timeout
            captured_headers.append(dict(headers))
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": "Привет!"}}],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 5},
                },
            )

    monkeypatch.setattr(llm.httpx, "Client", FakeClient)
    result = llm._run_openai_loop(
        None,  # type: ignore[arg-type]
        owner,
        base_url="https://opencode.ai/zen/go/v1",
        api_key="sk-test-opencode",
        model="deepseek-v4.1-flash",
        system="sys",
        messages=[{"role": "user", "content": "привет"}],
        provider_id="opencode_go",
    )
    assert result.reply == "Привет!"
    assert captured_headers[0]["x-opencode-session"] == f"eh-{owner}"

    captured_headers.clear()
    llm._run_openai_loop(
        None,  # type: ignore[arg-type]
        owner,
        base_url="https://opencode.ai/zen/go/v1",
        api_key="sk-test-opencode",
        model="deepseek-v4.1-flash",
        system="sys",
        messages=[{"role": "user", "content": "привет"}],
        provider_id="custom",
    )
    assert captured_headers[0]["x-opencode-session"] == f"eh-{owner}"

    for origin in ("", "https://diary.example.org"):
        llm._run_openai_loop(
            None,  # type: ignore[arg-type]
            owner,
            base_url=llm.PROVIDERS["openrouter"].default_base_url,
            api_key="test",
            model="test",
            system="sys",
            messages=[],
            provider_id="openrouter",
            referer=origin,
        )
        headers = captured_headers[-1]
        assert headers["X-Title"] == "Endurance Hunters"
        assert headers.get("HTTP-Referer") == (origin or None)
        assert "x-opencode-session" not in headers


def test_openai_loop_caps_steps_and_disables_tools_on_last_step(
    monkeypatch: pytest.MonkeyPatch,
):
    import httpx

    calls: list[dict[str, Any]] = []

    class FakeClient:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        def __enter__(self) -> FakeClient:
            return self

        def __exit__(self, *_args: Any) -> None:
            pass

        def post(self, url: str, *, headers: dict[str, str], json: Any, timeout: Any = None):
            calls.append({"json": dict(json), "timeout": timeout})
            if len(calls) < llm.COACH_MAX_STEPS:
                return httpx.Response(
                    200,
                    json={
                        "choices": [
                            {
                                "message": {
                                    "content": None,
                                    "tool_calls": [
                                        {
                                            "id": f"tc-{len(calls)}",
                                            "type": "function",
                                            "function": {
                                                "name": "unknown_noop",
                                                "arguments": "{}",
                                            },
                                        }
                                    ],
                                }
                            }
                        ],
                        "usage": {"prompt_tokens": 5, "completion_tokens": 5},
                    },
                )
            return httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": "Финальный ответ"}}],
                    "usage": {"prompt_tokens": 5, "completion_tokens": 5},
                },
            )

    monkeypatch.setattr(llm.httpx, "Client", FakeClient)
    monkeypatch.setattr(llm, "run_coach_tool", lambda *_a, **_kw: {"ok": True})
    result = llm._run_openai_loop(
        None,  # type: ignore[arg-type]
        uuid4(),
        base_url="https://api.openai.com/v1",
        api_key="sk-test",
        model="gpt-test",
        system="sys",
        messages=[{"role": "user", "content": "hi"}],
        provider_id="openai",
    )
    assert len(calls) == llm.COACH_MAX_STEPS
    assert llm.COACH_MAX_STEPS == 5
    assert "tools" in calls[0]["json"]
    assert "tools" not in calls[-1]["json"]
    assert calls[0]["timeout"] <= llm.COACH_REQUEST_TIMEOUT_SECONDS
    assert result.reply == "Финальный ответ"


def test_openai_loop_raises_504_on_deadline_and_timeout(monkeypatch: pytest.MonkeyPatch):
    import httpx

    clock = iter([0.0, llm.COACH_TOTAL_DEADLINE_SECONDS + 1.0])
    monkeypatch.setattr(llm.time, "monotonic", lambda: next(clock))

    class NeverCalledClient:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        def __enter__(self) -> NeverCalledClient:
            return self

        def __exit__(self, *_args: Any) -> None:
            pass

        def post(self, *_args: Any, **_kwargs: Any) -> httpx.Response:
            raise AssertionError("Should not call provider after deadline expired")

    monkeypatch.setattr(llm.httpx, "Client", NeverCalledClient)
    with pytest.raises(HTTPException) as exc_info:
        llm._run_openai_loop(
            None,  # type: ignore[arg-type]
            uuid4(),
            base_url="https://api.openai.com/v1",
            api_key="sk-test",
            model="gpt-test",
            system="sys",
            messages=[{"role": "user", "content": "hi"}],
            provider_id="openai",
        )
    assert exc_info.value.status_code == 504

    monkeypatch.setattr(llm.time, "monotonic", lambda: 0.0)

    class TimeoutClient:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        def __enter__(self) -> TimeoutClient:
            return self

        def __exit__(self, *_args: Any) -> None:
            pass

        def post(self, *_args: Any, **_kwargs: Any) -> httpx.Response:
            raise httpx.ReadTimeout("timed out")

    monkeypatch.setattr(llm.httpx, "Client", TimeoutClient)
    with pytest.raises(HTTPException) as exc_info2:
        llm._run_openai_loop(
            None,  # type: ignore[arg-type]
            uuid4(),
            base_url="https://api.openai.com/v1",
            api_key="sk-test",
            model="gpt-test",
            system="sys",
            messages=[{"role": "user", "content": "hi"}],
            provider_id="openai",
        )
    assert exc_info2.value.status_code == 504


def test_anthropic_loop_maps_timeout_to_504(monkeypatch: pytest.MonkeyPatch):
    import httpx

    monkeypatch.setattr(llm.time, "monotonic", lambda: 0.0)

    class TimeoutClient:
        def __init__(self, **_kwargs: Any) -> None:
            pass

        def __enter__(self) -> TimeoutClient:
            return self

        def __exit__(self, *_args: Any) -> None:
            pass

        def post(self, *_args: Any, **_kwargs: Any) -> httpx.Response:
            raise httpx.ReadTimeout("timed out")

    monkeypatch.setattr(llm.httpx, "Client", TimeoutClient)
    with pytest.raises(HTTPException) as exc_info:
        llm._run_anthropic_loop(
            None,  # type: ignore[arg-type]
            uuid4(),
            base_url="https://api.anthropic.com",
            api_key="sk-ant-test",
            model="claude-test",
            system="sys",
            messages=[{"role": "user", "content": "hi"}],
        )
    assert exc_info.value.status_code == 504


def test_system_prompt_preloads_snapshot_instead_of_forcing_tool_calls(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(
        llm.ai_starter_kit,
        "guide",
        lambda *_a, **_kw: {
            "has_active_plan": True,
            "reference_date": "2026-12-20",
            "experience": "amateur_1_3y",
            "goal": "endurance",
            "axes": {},
            "thresholds": {},
            "plan": {"id": "p-1"},
        },
    )
    monkeypatch.setattr(llm, "visible_facts", lambda *_a, **_kw: [])
    monkeypatch.setattr(
        llm,
        "_recent_training_snapshot",
        lambda *_a, **_kw: {
            "recent_activities": [{"sport": "cycling", "duration_min": 60}],
            "readiness": {"ctl": 42},
        },
    )
    ru_prompt = llm._system_prompt(object(), uuid4(), "ru", None)  # type: ignore[arg-type]
    assert "recent_activities" in ru_prompt
    assert "Всегда сначала смотри актуальные данные инструментами" not in ru_prompt
    en_prompt = llm._system_prompt(object(), uuid4(), "en", None)  # type: ignore[arg-type]
    assert "recent_activities" in en_prompt
    assert "Always inspect live data with get_training_history" not in en_prompt


def test_recent_training_snapshot_uses_real_fields_and_savepoints(
    monkeypatch: pytest.MonkeyPatch,
):
    owner = uuid4()
    nested_calls = 0

    class FakeNested:
        def __enter__(self) -> FakeNested:
            nonlocal nested_calls
            nested_calls += 1
            return self

        def __exit__(self, *_args: Any) -> None:
            pass

    fake_activity = SimpleNamespace(
        start_at=datetime(2026, 12, 19, 8, 0, tzinfo=UTC),
        sport="cycling",
        duration_sec=0.0,
        distance_m=None,
        rpe=6,
    )

    class FakeDb:
        def begin_nested(self) -> FakeNested:
            return FakeNested()

        def scalars(self, _stmt: Any) -> list[Any]:
            return [fake_activity]

    class FakeDump:
        def model_dump(self) -> dict[str, Any]:
            return {
                "date": date(2026, 12, 20),
                "zone_offset": "+00:00",
                "verdict": {"level": "green", "code": "ready"},
                "load": {"day": {"status": "on_track"}, "week": {"status": "on_track"}},
                "checkin": None,
                "missing": ["hrv"],
            }

    monkeypatch.setattr(llm.state_window, "build_state_window", lambda *_a, **_kw: object())
    monkeypatch.setattr(llm, "state_window_out", lambda _raw: FakeDump())

    snap = llm._recent_training_snapshot(FakeDb(), owner, "2026-12-20")  # type: ignore[arg-type]
    assert snap is not None
    assert nested_calls == 2
    assert snap["recent_activities"] == [
        {
            "date": "2026-12-19",
            "sport": "cycling",
            "duration_min": 0,
            "distance_km": None,
            "rpe": 6,
        }
    ]
    assert snap["state_window"] == {
        "date": "2026-12-20",
        "verdict": {"level": "green", "code": "ready"},
        "load": {"day": {"status": "on_track"}, "week": {"status": "on_track"}},
        "checkin": None,
        "missing": ["hrv"],
    }


def test_run_openai_loop_parses_leaked_dsml_tool_call_and_hides_markup(
    monkeypatch: pytest.MonkeyPatch,
):
    owner = uuid4()
    dsml_content = (
        "Сейчас соберу черновик недели.\n"
        "< | DSML | function_calls>\n"
        '< | DSML | invoke name="propose_plan_diff">\n'
        '< | DSML | parameter name="summary" string="true">'
        "Неделя 1 базы: 3 вело + 3 плавания</ | DSML | parameter>\n"
        '< | DSML | parameter name="operation" string="true">plan_week</ | DSML | parameter>\n'
        '< | DSML | parameter name="items" string="true">'
        '[{"name":"Плавание: техника и дыхание","scheduled_date":"2026-12-21",'
        '"sport":"swim","workout_dsl":"45m Z1"}]</ | DSML | parameter>\n'
        "</ | DSML | invoke>\n"
        "</ | DSML | function_calls>"
    )
    calls: list[dict[str, Any]] = []
    responses = [
        {
            "usage": {"prompt_tokens": 100, "completion_tokens": 80},
            "choices": [{"message": {"role": "assistant", "content": dsml_content}}],
        },
        {
            "usage": {"prompt_tokens": 120, "completion_tokens": 30},
            "choices": [
                {
                    "message": {
                        "role": "assistant",
                        "content": "Черновик готов, проверьте и подтвердите.",
                    }
                }
            ],
        },
    ]

    class FakeResp:
        def __init__(self, body: dict[str, Any]) -> None:
            self.status_code = 200
            self._body = body
            self.text = ""

        def json(self) -> dict[str, Any]:
            return self._body

    class FakeClient:
        def __init__(self, **_kw: Any) -> None:
            pass

        def __enter__(self) -> FakeClient:
            return self

        def __exit__(self, *_a: Any) -> None:
            pass

        def post(self, _url: str, **_kw: Any) -> FakeResp:
            return FakeResp(responses.pop(0))

    def fake_tool(
        _db: Any,
        _owner: UUID,
        name: str,
        args: dict[str, Any],
        created: list[dict[str, Any]],
    ) -> dict[str, Any]:
        calls.append({"name": name, "args": args})
        proposal = {"id": "p-1", "summary": args.get("summary", ""), "status": "pending"}
        created.append(proposal)
        return proposal

    monkeypatch.setattr(llm.httpx, "Client", FakeClient)
    monkeypatch.setattr(llm, "run_coach_tool", fake_tool)

    result = llm._run_openai_loop(
        None,  # type: ignore[arg-type]
        owner,
        base_url="https://example.com/v1",
        api_key="sk-test-1234",
        model="deepseek-chat",
        system="sys",
        messages=[{"role": "user", "content": "Собери неделю"}],
        provider_id="deepseek",
    )

    assert len(calls) == 1
    assert calls[0]["name"] == "propose_plan_diff"
    assert calls[0]["args"]["operation"] == "plan_week"
    assert isinstance(calls[0]["args"]["items"], list)
    assert calls[0]["args"]["items"][0]["scheduled_date"] == "2026-12-21"
    assert len(result.proposals) == 1
    assert result.reply == "Черновик готов, проверьте и подтвердите."
    assert "DSML" not in result.reply


def test_run_openai_loop_strips_truncated_dsml_fallback(monkeypatch: pytest.MonkeyPatch):
    owner = uuid4()
    truncated = (
        '< | DSML | parameter name="summary" string="true">Неделя 1</ | DSML | parameter>'
        ' < | DSML | parameter name="items" string="true">[{"name":"Вело'
    )

    class FakeResp:
        status_code = 200
        text = ""

        def json(self) -> dict[str, Any]:
            return {
                "usage": {"prompt_tokens": 50, "completion_tokens": 50},
                "choices": [{"message": {"role": "assistant", "content": truncated}}],
            }

    class FakeClient:
        def __init__(self, **_kw: Any) -> None:
            pass

        def __enter__(self) -> FakeClient:
            return self

        def __exit__(self, *_a: Any) -> None:
            pass

        def post(self, _url: str, **_kw: Any) -> FakeResp:
            return FakeResp()

    monkeypatch.setattr(llm.httpx, "Client", FakeClient)

    result = llm._run_openai_loop(
        None,  # type: ignore[arg-type]
        owner,
        base_url="https://example.com/v1",
        api_key="sk-test-1234",
        model="deepseek-chat",
        system="sys",
        messages=[{"role": "user", "content": "Собери неделю"}],
        provider_id="deepseek",
        locale="ru",
    )

    assert "DSML" not in result.reply
    assert result.reply
    assert "Не удалось" in result.reply


def test_run_openai_loop_dsml_after_created_proposals_returns_success_summary(
    monkeypatch: pytest.MonkeyPatch,
):
    owner = uuid4()
    responses = [
        {
            "usage": {"prompt_tokens": 50, "completion_tokens": 40},
            "choices": [
                {
                    "message": {
                        "role": "assistant",
                        "content": "",
                        "tool_calls": [
                            {
                                "id": "call-1",
                                "type": "function",
                                "function": {
                                    "name": "propose_plan_diff",
                                    "arguments": '{"operation":"add_workout"}',
                                },
                            }
                        ],
                    }
                }
            ],
        },
        {
            "usage": {"prompt_tokens": 60, "completion_tokens": 20},
            "choices": [
                {
                    "message": {
                        "role": "assistant",
                        "content": '< | DSML | parameter name="summary" string="true">broken',
                    }
                }
            ],
        },
    ]

    class FakeResp:
        def __init__(self, body: dict[str, Any]) -> None:
            self.status_code = 200
            self._body = body
            self.text = ""

        def json(self) -> dict[str, Any]:
            return self._body

    class FakeClient:
        def __init__(self, **_kw: Any) -> None:
            pass

        def __enter__(self) -> FakeClient:
            return self

        def __exit__(self, *_a: Any) -> None:
            pass

        def post(self, _url: str, **_kw: Any) -> FakeResp:
            return FakeResp(responses.pop(0))

    def fake_tool(
        _db: Any,
        _owner: UUID,
        _name: str,
        _args: dict[str, Any],
        created: list[dict[str, Any]],
    ) -> dict[str, Any]:
        proposal = {"id": "p-1", "summary": "add_workout", "status": "pending"}
        created.append(proposal)
        return proposal

    monkeypatch.setattr(llm.httpx, "Client", FakeClient)
    monkeypatch.setattr(llm, "run_coach_tool", fake_tool)

    result = llm._run_openai_loop(
        None,  # type: ignore[arg-type]
        owner,
        base_url="https://example.com/v1",
        api_key="sk-test-1234",
        model="deepseek-chat",
        system="sys",
        messages=[{"role": "user", "content": "Собери неделю"}],
        provider_id="deepseek",
        locale="ru",
    )

    assert len(result.proposals) == 1
    assert "DSML" not in result.reply
    assert "Не удалось" not in result.reply
    assert "черновик" in result.reply.lower()


def test_system_prompt_requires_text_agreement_before_propose_plan_diff(
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(
        llm.ai_starter_kit,
        "guide",
        lambda *_a, **_kw: {
            "has_active_plan": False,
            "reference_date": "2026-12-20",
            "experience": "beginner_lt_1y",
            "goal": "endurance",
            "axes": {},
            "thresholds": {},
            "plan": None,
        },
    )
    monkeypatch.setattr(llm, "visible_facts", lambda *_a, **_kw: [])
    ru_prompt = llm._system_prompt(object(), uuid4(), "ru", None)  # type: ignore[arg-type]
    en_prompt = llm._system_prompt(object(), uuid4(), "en", None)  # type: ignore[arg-type]
    assert "СНАЧАЛА ОБСУЖДАЙ ПЛАН ТЕКСТОМ" in ru_prompt
    assert "ТОЛЬКО после явного подтверждения" in ru_prompt
    assert "сразу предложи первую неделю" not in ru_prompt
    assert "ALWAYS DISCUSS THE PLAN IN TEXT FIRST" in en_prompt
    assert "ONLY after the athlete explicitly confirms" in en_prompt
    assert "immediately propose the first week" not in en_prompt
    assert "immediately propose" not in llm.BUILTIN_COACH_TOOLS["create_season_plan"][0]


def test_run_coach_tool_catches_guardrail_blocked_for_propose_plan_diff(
    monkeypatch: pytest.MonkeyPatch,
):
    from endurance_api.services import guardrails

    owner = uuid4()
    db = _FakeDb()
    monkeypatch.setattr(llm.ai_proposals.PROPOSAL, "validate_python", lambda args: args)

    def _load_jump(*_a: Any, **_kw: Any):
        violation = guardrails.weekly_load_violation(105.0, 490.0)
        assert violation is not None
        raise llm.planning.GuardrailBlocked([violation])

    monkeypatch.setattr(llm.ai_proposals, "propose_for_owner", _load_jump)
    blocked = llm.run_coach_tool(db, owner, "propose_plan_diff", {}, [])  # type: ignore[arg-type]
    assert "Guardrail blocked" in blocked["error"]
    assert "override=true" in blocked["error"]
    assert "override_reason" in blocked["error"]
    assert blocked["violations"][0]["code"] == "weekly_load_jump_over_12_percent"

    def _beginner(*_a: Any, **_kw: Any):
        violations = guardrails.authoring_violations(
            "beginner_lt_1y", "block", "norwegian_threshold"
        )
        raise llm.planning.GuardrailBlocked(violations)

    monkeypatch.setattr(llm.ai_proposals, "propose_for_owner", _beginner)
    blocked_exp = llm.run_coach_tool(db, owner, "propose_plan_diff", {}, [])  # type: ignore[arg-type]
    assert "Guardrail blocked" in blocked_exp["error"]
    assert "update_season_plan" in blocked_exp["error"]
    assert {item["code"] for item in blocked_exp["violations"]} == {
        "block_periodization_requires_experience",
        "norwegian_threshold_requires_experience",
    }


def test_run_openai_loop_localizes_step_exhaustion_reply(
    monkeypatch: pytest.MonkeyPatch,
):
    import httpx

    owner = uuid4()
    step = 0

    class FakeClient:
        def __init__(self, **_kw: Any) -> None:
            pass

        def __enter__(self) -> FakeClient:
            return self

        def __exit__(self, *_a: Any) -> None:
            pass

        def post(self, *_args: Any, **_kwargs: Any) -> httpx.Response:
            nonlocal step
            step += 1
            return httpx.Response(
                200,
                json={
                    "usage": {"prompt_tokens": 20, "completion_tokens": 10},
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": "",
                                "tool_calls": [
                                    {
                                        "id": f"call-{step}",
                                        "type": "function",
                                        "function": {
                                            "name": "propose_plan_diff",
                                            "arguments": "{}",
                                        },
                                    }
                                ],
                            }
                        }
                    ],
                },
            )

    def fake_tool(
        _db: Any,
        _owner: UUID,
        _name: str,
        _args: dict[str, Any],
        created: list[dict[str, Any]],
    ) -> dict[str, Any]:
        proposal = {"id": "p-1", "summary": "plan_week", "status": "pending"}
        created.append(proposal)
        return proposal

    monkeypatch.setattr(llm.httpx, "Client", FakeClient)
    monkeypatch.setattr(llm, "run_coach_tool", fake_tool)

    result = llm._run_openai_loop(
        None,  # type: ignore[arg-type]
        owner,
        base_url="https://opencode.ai/zen/go/v1",
        api_key="sk-test",
        model="deepseek-v4.1-flash",
        system="sys",
        messages=[{"role": "user", "content": "Собери неделю"}],
        provider_id="opencode_go",
        locale="ru",
    )

    assert len(result.proposals) == llm.COACH_MAX_STEPS
    assert result.reply != "Done."
    assert "черновик" in result.reply.lower()


def test_system_prompt_and_error_hint_use_valid_workout_dsl_examples(
    monkeypatch: pytest.MonkeyPatch,
):
    from endurance_api.services import workout_dsl

    monkeypatch.setattr(
        llm.ai_starter_kit,
        "guide",
        lambda *_a, **_kw: {
            "has_active_plan": True,
            "reference_date": "2026-12-26",
            "experience": "experienced_5y_plus",
            "goal": "endurance",
            "axes": {},
            "thresholds": {"ftp_watts": 230},
            "plan": {"id": "p-1"},
        },
    )
    monkeypatch.setattr(llm, "visible_facts", lambda *_a, **_kw: [])
    ru_prompt = llm._system_prompt(object(), uuid4(), "ru", None)  # type: ignore[arg-type]
    en_prompt = llm._system_prompt(object(), uuid4(), "en", None)  # type: ignore[arg-type]

    for prompt in (ru_prompt, en_prompt):
        assert "15m Z1 + 3x" not in prompt
        assert "3x(10m Z4 + 5m Z1)" not in prompt
        assert "3x(10m Z4 / 4m 58% FTP)" in prompt

    monkeypatch.setattr(llm.ai_proposals.PROPOSAL, "validate_python", lambda args: args)

    def _bad_dsl(*_a: Any, **_kw: Any):
        raise workout_dsl.WorkoutDslError("unknown target")

    monkeypatch.setattr(llm.ai_proposals, "propose_for_owner", _bad_dsl)
    res = llm.run_coach_tool(None, uuid4(), "propose_plan_diff", {}, [])  # type: ignore[arg-type]
    assert "15m Z1 + 3x" not in res["error"]
    assert "3x(10m Z4 + 5m Z1)" not in res["error"]
    assert "3x(10m Z4 / 4m 58% FTP)" in res["error"]
    assert "not '+'" in res["error"]
    parsed = workout_dsl.parse_workout(
        "15m Z1\n3x(10m Z4 / 5m Z1)\n10m Z1",
        "cycling",
        workout_dsl.Thresholds(ftp_watts=230),
    )
    assert parsed.duration_sec == 4200

