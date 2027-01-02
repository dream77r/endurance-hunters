"""Tests for voice dictation cleanup, sports glossary, and LLM finalization."""

from __future__ import annotations

import asyncio
import json
from dataclasses import replace
from typing import Any
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient

from endurance_api.core.config import Settings
from endurance_api.services import voice_polish


def _settings(**overrides: Any) -> Settings:
    defaults: dict[str, Any] = {
        "database_url": "sqlite:///:memory:",
        "secret_key": "test-secret",
        "rp_id": "localhost",
        "origin": "http://localhost:8080",
        "telegram_client_id": "",
        "smtp_host": "",
        "smtp_port": 587,
        "smtp_from": "",
        "smtp_user": "",
        "smtp_password": "",
        "voice_polish_enabled": True,
        "voice_polish_url": "",
        "voice_polish_model": "fast-7b",
        "voice_polish_api_key": "",
        "voice_polish_timeout_sec": 4.5,
    }
    defaults.update(overrides)
    return Settings(**defaults)


def test_silence_hallucination_filtered_in_ru_but_not_en() -> None:
    assert voice_polish.clean_utterance("Okay.", locale="ru") == ""
    assert voice_polish.clean_utterance("Oh. Okay.", locale="ru") == ""
    assert voice_polish.clean_utterance("Mm-hmm.", locale="ru") == ""
    assert voice_polish.clean_utterance("Yeah.", locale="ru") == ""
    assert voice_polish.clean_utterance("Okay.", locale="en") == "Okay."


def test_strip_dashes_and_sports_glossary() -> None:
    raw = "В гармине — тсс 65, фтп 280, зона зет 2, 5—10 минут в звифте и страву загрузил."
    got = voice_polish.clean_utterance(raw, locale="ru")
    assert "—" not in got
    assert "Garmin" in got
    assert "TSS 65" in got
    assert "FTP 280" in got
    assert "Z2" in got
    assert "5-10 минут" in got
    assert "Zwift" in got
    assert "Strava" in got


def test_extended_sports_brands_and_russian_words_preserved() -> None:
    raw = (
        "На марафон взял карбоновые кроссовки, бегал в хоках, сравнивал с асиксами, "
        "саукони и саломонами; данные из тренинг-пиксе, вупе, трейнер-роуд, руви, "
        "комуте, эпл хэлс, гугл фит, май фитнес пал, фэт-сикрет, айронмене и эндуранс хантерс."
    )
    got = voice_polish.clean_utterance(raw, locale="ru")
    assert "карбоновые кроссовки" in got
    for expected in (
        "Hoka",
        "Asics",
        "Saucony",
        "Salomon",
        "TrainingPeaks",
        "Whoop",
        "TrainerRoad",
        "Rouvy",
        "Komoot",
        "Apple Health",
        "Google Fit",
        "MyFitnessPal",
        "FatSecret",
        "Ironman",
        "Endurance Hunters",
    ):
        assert expected in got


def test_glossary_avoids_false_positives_on_common_russian_words() -> None:
    raw = (
        "Кому-то хомут, хоккее, хоку, рви, руби, лупа, суп, аура, "
        "карбоновые кроссовки, каденс 180, трейл и триатлон."
    )
    assert voice_polish.clean_utterance(raw, locale="ru") == raw


def test_system_prompts_guide_latin_brands_without_substitution() -> None:
    ru_prompt = voice_polish._build_system_prompt("ru")
    assert "оригинальную латиницу без русских падежных окончаний" in ru_prompt
    assert "никогда не подменяй одно название другим" in ru_prompt
    assert "карбоновые кроссовки" in ru_prompt

    en_prompt = voice_polish._build_system_prompt("en")
    assert "never substitute one name for a different one" in en_prompt


def test_guardrail_accepts_llm_brand_latinization_preserving_numbers() -> None:
    assert voice_polish._is_acceptable_polish(
        "на марафон взял карбоновые кроссовки найк и сравнил с оура пульс был 148",
        "На марафон взял карбоновые кроссовки Nike и сравнил с Oura, пульс был 148.",
    )


def test_polish_transcript_uses_llm_and_enforces_guardrails() -> None:
    cfg = _settings(voice_polish_url="http://127.0.0.1:11437/v1/chat/completions")

    def ok_handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        assert body["model"] == "fast-7b"
        return httpx.Response(
            200,
            json={
                "choices": [
                    {
                        "message": {
                            "content": "Сегодня катнул в Zwift — пульс ровный, VO2max вырос."
                        }
                    }
                ]
            },
        )

    transport = httpx.MockTransport(ok_handler)
    real_client = httpx.Client(transport=transport)
    with patch("endurance_api.services.voice_polish.httpx.Client", return_value=real_client):
        out = voice_polish.polish_transcript(
            "сегодня катнул в звифте пульс ровный во2макс вырос",
            locale="ru",
            settings=cfg,
        )
    assert out == "Сегодня катнул в Zwift, пульс ровный, VO2max вырос."


def test_polish_rejects_meta_chatter_and_falls_back_on_error() -> None:
    cfg = _settings(voice_polish_url="http://127.0.0.1:11437/v1/chat/completions")
    raw = "сегодня в гармине фтп 290 и рпе 7"

    chatter_client = httpx.Client(
        transport=httpx.MockTransport(
            lambda _req: httpx.Response(
                200,
                json={
                    "choices": [{"message": {"content": "Вот исправленный текст: что-то другое"}}]
                },
            )
        )
    )
    with patch("endurance_api.services.voice_polish.httpx.Client", return_value=chatter_client):
        out = voice_polish.polish_transcript(raw, locale="ru", settings=cfg)
    assert out == "сегодня в Garmin FTP 290 и RPE 7"

    def fail_handler(_req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    fail_client = httpx.Client(transport=httpx.MockTransport(fail_handler))
    with patch("endurance_api.services.voice_polish.httpx.Client", return_value=fail_client):
        out2 = voice_polish.polish_transcript(raw, locale="ru", settings=cfg)
    assert out2 == "сегодня в Garmin FTP 290 и RPE 7"


def test_polish_transcript_async_happy_path() -> None:
    cfg = _settings(voice_polish_url="http://127.0.0.1:11437/v1/chat/completions")
    real_async_client = httpx.AsyncClient(
        transport=httpx.MockTransport(
            lambda _req: httpx.Response(
                200,
                json={
                    "choices": [
                        {"message": {"content": "Проверь Intervals.icu и Garmin за вчера."}}
                    ]
                },
            )
        )
    )
    with patch(
        "endurance_api.services.voice_polish.httpx.AsyncClient",
        return_value=real_async_client,
    ):
        out = asyncio.run(
            voice_polish.polish_transcript_async(
                "проверь интервалс и гармин за вчера", locale="ru", settings=cfg
            )
        )
    assert out == "Проверь Intervals.icu и Garmin за вчера."


def test_transcribe_endpoint_applies_voice_polish(
    client: TestClient, signup: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, auth_headers = signup("voice-polish-http")
    app: Any = client.app
    monkeypatch.setattr(
        app.state,
        "settings",
        replace(
            app.state.settings,
            voice_transcribe_url="http://gigaam:8090/transcribe",
            voice_polish_enabled=True,
            voice_polish_url="",
        ),
    )

    real_client = httpx.Client(
        transport=httpx.MockTransport(
            lambda _req: httpx.Response(
                200, json={"text": "В гармине — фтп 275, тсс 60."}
            )
        )
    )
    with patch("endurance_api.routers.ai_coach.httpx.Client", return_value=real_client):
        resp = client.post(
            "/api/v1/ai/coach/transcribe",
            headers=auth_headers,
            files={"file": ("voice.webm", b"fake-audio-bytes", "audio/webm")},
            data={"locale": "ru"},
        )
    assert resp.status_code == 200
    assert resp.json() == {"text": "В Garmin, FTP 275, TSS 60."}


def test_transcribe_stream_emits_replace_before_done(
    client: TestClient, signup: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, auth_headers = signup("voice-polish-ws")
    app: Any = client.app
    monkeypatch.setattr(
        app.state,
        "settings",
        replace(
            app.state.settings,
            voice_transcribe_stream_url="ws://gigaam:8091/stream",
            voice_polish_enabled=True,
            voice_polish_url="http://127.0.0.1:11437/v1/chat/completions",
        ),
    )

    class FakeUpstream:
        def __init__(self) -> None:
            self._messages = [
                json.dumps({"type": "stream_start", "langs": "ru,en"}),
                json.dumps({"type": "partial", "open": "Okay.", "tail": ""}),
                json.dumps({"type": "commit", "text": "в гармине — фтп 280"}),
                json.dumps({"type": "commit", "text": "Mm-hmm."}),
                json.dumps({"type": "commit", "text": "в звифте зона зет 2"}),
                json.dumps({"type": "done", "lang": "ru,en"}),
            ]

        async def __aenter__(self) -> FakeUpstream:
            return self

        async def __aexit__(self, *_args: object) -> None:
            return None

        async def send(self, _data: object) -> None:
            return None

        def __aiter__(self) -> FakeUpstream:
            self._iter = iter(self._messages)
            return self

        async def __anext__(self) -> str:
            try:
                return next(self._iter)
            except StopIteration as exc:
                raise StopAsyncIteration from exc

    async def fake_polish(text: str, *, locale: str, settings: Settings) -> str:
        assert locale == "ru"
        assert text == "в Garmin, FTP 280 в Zwift зона Z2"
        return "В Garmin FTP 280, в Zwift зона Z2."

    with (
        patch(
            "endurance_api.routers.ai_coach.websockets.connect",
            return_value=FakeUpstream(),
        ),
        patch(
            "endurance_api.services.voice_polish.polish_transcript_async",
            side_effect=fake_polish,
        ),
        client.websocket_connect(
            "/api/v1/ai/coach/transcribe/stream?locale=ru", headers=auth_headers
        ) as ws,
    ):
        received: list[dict[str, Any]] = []
        while True:
            msg = json.loads(ws.receive_text())
            received.append(msg)
            if msg.get("type") == "done":
                break

    types = [m["type"] for m in received]
    assert types == ["stream_start", "commit", "commit", "replace", "done"]
    assert received[1]["text"] == "в Garmin, FTP 280"
    assert received[2]["text"] == "в Zwift зона Z2"
    assert received[3]["text"] == "В Garmin FTP 280, в Zwift зона Z2."


def test_polish_guardrail_rejects_paraphrase_reordering_parens_and_changed_numbers() -> None:
    cfg = _settings(voice_polish_url="http://127.0.0.1:11437/v1/chat/completions")

    # 1. Paraphrasing / synonym rewrite -> rejected, falls back to deterministic cleanup
    raw_para = (
        "Не нужно, чтобы она это делала, нужно, чтобы она только подчищала "
        "и собирала правильно слова, но не меняла порядок слов."
    )
    para_client = httpx.Client(
        transport=httpx.MockTransport(
            lambda _req: httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "content": (
                                    "Она не должна этого делать, ей нужно только правильно "
                                    "собирать и подчищать слова без изменения их порядка."
                                )
                            }
                        }
                    ]
                },
            )
        )
    )
    with patch("endurance_api.services.voice_polish.httpx.Client", return_value=para_client):
        assert voice_polish.polish_transcript(raw_para, locale="ru", settings=cfg) == raw_para

    # 2. Clause reordering with the exact same words -> rejected
    assert not voice_polish._is_acceptable_polish(
        "сделай завтра интервалы 5 по 1000 метров в зоне Z4 с отдыхом 2 минуты",
        "завтра в зоне Z4 с отдыхом 2 минуты сделай интервалы 5 по 1000 метров",
    )

    # 3. Altered workout number -> rejected
    assert not voice_polish._is_acceptable_polish(
        "сделай завтра интервалы 5 по 1000 метров в зоне Z4 с отдыхом 2 минуты",
        "Сделай завтра интервалы 6 по 1000 метров в зоне Z4 с отдыхом 2 минуты.",
    )

    # 4. Newly invented parentheses -> rejected
    assert not voice_polish._is_acceptable_polish(
        "сегодня катнул в Zwift час пульс ровный в Garmin TSS 55",
        "Сегодня катнул в Zwift час (пульс ровный) в Garmin TSS 55.",
    )

    # 5. Clean punctuation + capitalization + Latin sports terms in same order -> accepted
    assert voice_polish._is_acceptable_polish(
        "сделай завтра интервалы 5 по 1000 метров в зоне Z4 с отдыхом 2 минуты",
        "Сделай завтра интервалы 5 по 1000 метров в зоне Z4 с отдыхом 2 минуты.",
    )

    # 6. EN locale paraphrasing rejected while punctuation-only edit accepted
    assert not voice_polish._is_acceptable_polish(
        "Do not let the model rephrase my workout notes",
        "My workout notes should not be rephrased by the model",
    )
    assert voice_polish._is_acceptable_polish(
        "do not let the model rephrase my workout notes",
        "Do not let the model rephrase my workout notes.",
    )
