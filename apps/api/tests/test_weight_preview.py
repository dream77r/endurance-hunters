import io
from datetime import date
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException
from PIL import Image

from endurance_api.integrations.garmin_connect import GarminConnectClient
from endurance_api.services import ai_coach_llm as llm
from endurance_api.services import weight_preview


def test_daily_garmin_grams():
    client = Mock()
    client._request.return_value = {
        "dateWeightList": [{"weight": 76500}, {"weight": None}, {"weight": -12}, {"weight": 76900}]
    }
    assert GarminConnectClient.daily_weights(client, date(2026, 1, 2)) == [76.5, 76.9]
    client._request.assert_called_once_with(
        "GET", "weight-service/weight/dayview/2026-01-02?includeAll=true"
    )


@pytest.mark.parametrize("provider", ["openai", "anthropic"])
def test_preview_counts_usage_without_chat_or_tools(monkeypatch, provider):
    image = io.BytesIO()
    Image.new("RGB", (30, 20)).save(image, "PNG")
    owner = uuid4()
    db = Mock()
    monkeypatch.setattr(
        llm,
        "resolve_credentials",
        lambda *_: (llm.PROVIDERS[provider], "https://example.org", "key", "model", True, 500),
    )
    monkeypatch.setattr(llm, "get_daily_usage", lambda *_: None)
    daily, usage = Mock(), Mock()
    monkeypatch.setattr(llm, "record_daily_usage", daily)
    monkeypatch.setattr(llm, "record_model_usage", usage)

    def post(self, url, *, headers, json):
        assert "tools" not in json
        assert len(json["messages"]) == 1
        content = json["messages"][0]["content"]
        assert content[1]["type"] == ("image" if provider == "anthropic" else "image_url")
        answer = '{"kg": 72.3, "day": "2026-01-02"}'
        return httpx.Response(
            200,
            json={
                "choices": [{"message": {"content": answer}}],
                "content": [{"type": "text", "text": answer}],
                "usage": {
                    "input_tokens": 123,
                    "prompt_tokens": 123,
                    "output_tokens": 20,
                    "completion_tokens": 20,
                },
            },
        )

    monkeypatch.setattr(httpx.Client, "post", post)
    result = weight_preview.recognize(db, Mock(), owner, image.getvalue())
    assert result is not None
    assert result.kg == 72.3 and result.day == date(2026, 1, 2)
    daily.assert_called_once_with(db, owner, prompt_tokens=123, completion_tokens=20)
    usage.assert_called_once()
    db.add.assert_not_called()


def test_invalid_image_rejected_before_provider():
    with pytest.raises(HTTPException) as exc:
        weight_preview.recognize(Mock(), Mock(), uuid4(), b"bad")
    assert exc.value.status_code == 422


def test_image_limit_stops_before_request(monkeypatch):
    image = io.BytesIO()
    Image.new("RGB", (30, 20)).save(image, "PNG")
    monkeypatch.setattr(
        llm,
        "resolve_credentials",
        lambda *_: (llm.PROVIDERS["openai"], "https://example.org", "key", "model", True, 5),
    )
    monkeypatch.setattr(llm, "get_daily_usage", lambda *_: Mock(total_tokens=5))
    post = Mock()
    monkeypatch.setattr(httpx.Client, "post", post)
    with pytest.raises(HTTPException) as exc:
        weight_preview.recognize(Mock(), Mock(), uuid4(), image.getvalue())
    assert exc.value.status_code == 429
    post.assert_not_called()


def test_preview_routes_only_return_candidates(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from endurance_api.core.db import session
    from endurance_api.core.security import current_user
    from endurance_api.routers import ai_coach, integrations
    from endurance_api.services import garmin_delivery

    app = FastAPI()
    app.state.settings = Mock()
    app.include_router(ai_coach.router)
    app.include_router(integrations.router)
    owner, db = uuid4(), Mock()
    app.dependency_overrides[current_user] = lambda: owner
    app.dependency_overrides[session] = lambda: db
    garmin = Mock()
    garmin.daily_weights.return_value = [70.1, 70.3]
    load = Mock(return_value=garmin)
    monkeypatch.setattr(garmin_delivery, "load_client", load)
    monkeypatch.setattr(garmin_delivery, "save_client_token", Mock())
    extract = Mock(return_value=weight_preview.Reading(kg=72))
    monkeypatch.setattr(weight_preview, "recognize", extract)
    with TestClient(app) as client:
        result = client.get("/integrations/garmin/weight?day=2026-03-20")
        assert result.json() == {"weights": [70.1, 70.3]}
        assert load.call_args.args[1:] == (db, owner)
        garmin.daily_weights.assert_called_once_with(date(2026, 3, 20))
        response = client.post("/ai/coach/weight-preview", files={"image": ("a.jpg", b"jpg")})
        assert response.json() == {"kg": 72, "day": None}
        extract.assert_called_once_with(db, app.state.settings, owner, b"jpg")
    db.add.assert_not_called()
