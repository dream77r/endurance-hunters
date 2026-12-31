"""Tests for user feedback submission, screenshots, notifications, and admin triage."""

from __future__ import annotations

from dataclasses import replace
from typing import Any
from uuid import UUID

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from endurance_api.services.feedback_notify import FeedbackNotice, notify_feedback

# Minimal valid 1x1 PNG bytes.
TINY_PNG = (
    b"\x89PNG\r\n\x1a\n"
    b"\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89"
    b"\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4"
    b"\x00\x00\x00\x00IEND\xaeB`\x82"
)


def _make_admin(test_app: FastAPI, user_id: str) -> None:
    test_app.state.settings = replace(
        test_app.state.settings,
        admin_user_id=UUID(user_id),
    )


def test_feedback_submit_with_screenshot_and_admin_triage(
    test_app: FastAPI, client: TestClient, signup: Any
) -> None:
    notices: list[dict[str, Any]] = []

    def capture_notice(
        settings: Any,
        notice: FeedbackNotice,
        *,
        screenshot_bytes: bytes | None = None,
        screenshot_mime: str | None = None,
        admin_email: str | None = None,
    ) -> None:
        notices.append(
            {
                "notice": notice,
                "bytes": screenshot_bytes,
                "mime": screenshot_mime,
                "admin_email": admin_email,
            }
        )

    test_app.state.notify_feedback = capture_notice

    admin_id, admin_headers = signup("fb-admin")
    _athlete_id, athlete_headers = signup("fb-athlete")
    _make_admin(test_app, admin_id)

    # Authenticated athlete submits a bug with an annotated PNG screenshot.
    res = client.post(
        "/api/v1/feedback",
        headers=athlete_headers,
        data={
            "kind": "bug",
            "message": "График пульса обрезается справа на узком экране",
            "page_url": "/stats",
            "viewport": "390x844",
            "locale": "ru",
        },
        files={"screenshot": ("screen.png", TINY_PNG, "image/png")},
    )
    assert res.status_code == 201
    created = res.json()
    assert created["kind"] == "bug"
    assert created["status"] == "new"
    assert created["has_screenshot"] is True
    feedback_id = created["id"]

    assert len(notices) == 1
    assert notices[0]["notice"].kind == "bug"
    assert notices[0]["notice"].page_url == "/stats"
    assert notices[0]["notice"].has_screenshot is True
    assert notices[0]["bytes"] == TINY_PNG
    assert notices[0]["mime"] == "image/png"
    assert notices[0]["admin_email"] == "fb-admin@example.org"

    # Guest submits an idea without a screenshot.
    guest_res = client.post(
        "/api/v1/feedback",
        data={
            "kind": "idea",
            "message": "Добавьте экспорт недели в PDF",
            "page_url": "/calendar",
            "contact_email": "guest@example.org",
            "locale": "ru",
        },
    )
    assert guest_res.status_code == 201
    assert guest_res.json()["has_screenshot"] is False

    # Regular athlete cannot access admin endpoints.
    forbidden = client.get(
        "/api/v1/admin/feedback",
        headers=athlete_headers,
    )
    assert forbidden.status_code == 403

    # Admin lists all feedback items and counts.
    listing = client.get("/api/v1/admin/feedback", headers=admin_headers)
    assert listing.status_code == 200
    body = listing.json()
    assert body["counts"]["total"] >= 2
    assert body["counts"]["new"] >= 2
    bug_item = next(item for item in body["items"] if item["id"] == feedback_id)
    assert bug_item["user_email"] == "fb-athlete@example.org"
    assert bug_item["has_screenshot"] is True
    assert bug_item["viewport"] == "390x844"

    # Filter by kind=idea.
    ideas_only = client.get("/api/v1/admin/feedback?kind=idea", headers=admin_headers)
    assert ideas_only.status_code == 200
    assert all(item["kind"] == "idea" for item in ideas_only.json()["items"])

    # Admin downloads the screenshot.
    shot = client.get(
        f"/api/v1/admin/feedback/{feedback_id}/screenshot",
        headers=admin_headers,
    )
    assert shot.status_code == 200
    assert shot.headers["content-type"] == "image/png"
    assert shot.content == TINY_PNG

    # Admin updates status and adds a note.
    patched = client.patch(
        f"/api/v1/admin/feedback/{feedback_id}",
        headers=admin_headers,
        json={"status": "in_progress", "admin_note": "Воспроизвели на 390px"},
    )
    assert patched.status_code == 200
    updated = patched.json()
    assert updated["status"] == "in_progress"
    assert updated["admin_note"] == "Воспроизвели на 390px"


def test_feedback_validation_rejects_short_message_and_bad_image(client: TestClient) -> None:
    short = client.post(
        "/api/v1/feedback",
        data={"kind": "bug", "message": "hi"},
    )
    assert short.status_code == 422

    bad_file = client.post(
        "/api/v1/feedback",
        data={"kind": "bug", "message": "Неверный формат файла"},
        files={"screenshot": ("fake.png", b"not-an-image-at-all", "image/png")},
    )
    assert bad_file.status_code == 415


def test_feedback_notify_handles_transport_errors_gracefully(
    test_app: FastAPI, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def boom(*args: Any, **kwargs: Any) -> Any:
        raise RuntimeError("network down at https://api.telegram.org/bot123:test/sendPhoto")

    monkeypatch.setattr("endurance_api.services.feedback_notify.HTTPSConnection", boom)
    settings = replace(
        test_app.state.settings,
        feedback_telegram_bot_token="123:test",
        feedback_telegram_chat_id="999",
    )
    notice = FeedbackNotice(
        feedback_id=UUID("00000000-0000-0000-0000-000000000001"),
        kind="bug",
        message="Test resilience",
        page_url="/",
        viewport="390x844",
        locale="ru",
        reporter="test@example.org",
        has_screenshot=True,
    )
    # Must not raise even when Telegram is unreachable.
    notify_feedback(
        settings,
        notice,
        screenshot_bytes=TINY_PNG,
        screenshot_mime="image/png",
    )
    assert "Failed to deliver Telegram notification" in caplog.text
    assert "123:test" not in caplog.text
    assert "api.telegram.org/bot" not in caplog.text


@pytest.mark.parametrize("photo", [False, True])
def test_telegram_transport_keeps_urls_out_of_logs(
    test_app: FastAPI,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    photo: bool,
) -> None:
    calls: list[tuple[str, bytes, str]] = []

    class Connection:
        status = 200

        def __init__(self, host: str, timeout: int):
            assert host == "api.telegram.org"
            assert timeout == 10

        def request(self, method: str, path: str, body: bytes, headers: dict[str, str]) -> None:
            assert method == "POST"
            calls.append((path, body, headers["Content-Type"]))

        def getresponse(self) -> Connection:
            return self

        def close(self) -> None:
            pass

    monkeypatch.setattr("endurance_api.services.feedback_notify.HTTPSConnection", Connection)
    settings = replace(
        test_app.state.settings,
        feedback_telegram_bot_token="123:test",
        feedback_telegram_chat_id="999",
    )
    notice = FeedbackNotice(UUID(int=1), "bug", "x" * 1500, "/", "", "ru", "", photo)
    caplog.set_level("INFO")
    notify_feedback(
        settings, notice, screenshot_bytes=TINY_PNG if photo else None, screenshot_mime="image/png"
    )
    assert len(calls) == (2 if photo else 1)
    if photo:
        assert calls[0][0].endswith("/sendPhoto")
        assert TINY_PNG in calls[0][1] and calls[0][2].startswith("multipart/form-data")
    assert calls[-1][0].endswith("/sendMessage")
    assert b"999" in calls[-1][1] and calls[-1][2] == "application/json"
    assert "123:test" not in caplog.text
