"""Best-effort Telegram and email notifications when a user submits feedback."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from http.client import HTTPSConnection
from uuid import UUID

import httpx

from endurance_api.auth.email import _send_message, email_configured
from endurance_api.core.config import Settings

logger = logging.getLogger(__name__)

TELEGRAM_CAPTION_MAX = 1024
TELEGRAM_TEXT_MAX = 4096


@dataclass(frozen=True)
class FeedbackNotice:
    feedback_id: UUID
    kind: str
    message: str
    page_url: str
    viewport: str
    locale: str
    reporter: str
    has_screenshot: bool


def _format_summary(notice: FeedbackNotice, public_origin: str) -> str:
    tag = "🐞 Баг" if notice.kind == "bug" else "💡 Идея"
    lines = [f"{tag} · Endurance Hunters"]
    if notice.reporter:
        lines.append(f"От: {notice.reporter}")
    if notice.page_url:
        lines.append(f"Страница: {notice.page_url}")
    if notice.viewport:
        lines.append(f"Экран: {notice.viewport}")
    lines.append("")
    lines.append(notice.message)
    if public_origin:
        lines.append("")
        lines.append(f"Админка: {public_origin.rstrip('/')}/admin")
    return "\n".join(lines)


def _ext_for_mime(mime: str | None) -> str:
    if mime == "image/jpeg":
        return "jpg"
    if mime == "image/webp":
        return "webp"
    return "png"


def _post_telegram(request: httpx.Request) -> None:
    # Telegram authenticates in the URL. Use the request encoder only, as
    # HTTPX's client logs the full target at INFO, even on success.
    connection = HTTPSConnection("api.telegram.org", timeout=10)
    try:
        connection.request(
            "POST",
            request.url.raw_path.decode("ascii"),
            request.read(),
            {"Content-Type": request.headers["content-type"]},
        )
        if connection.getresponse().status != 200:
            raise RuntimeError("Telegram delivery failed")
    finally:
        connection.close()


def _send_telegram(
    settings: Settings,
    notice: FeedbackNotice,
    screenshot_bytes: bytes | None,
    screenshot_mime: str | None,
) -> None:
    token = settings.feedback_telegram_bot_token
    chat_id = settings.feedback_telegram_chat_id
    if not token or not chat_id:
        return
    base = f"https://api.telegram.org/bot{token}"
    text = _format_summary(notice, settings.public_origin)
    try:
        if screenshot_bytes and screenshot_mime:
            caption = text[:TELEGRAM_CAPTION_MAX]
            ext = _ext_for_mime(screenshot_mime)
            _post_telegram(
                httpx.Request(
                    "POST",
                    f"{base}/sendPhoto",
                    data={"chat_id": chat_id, "caption": caption},
                    files={"photo": (f"feedback.{ext}", screenshot_bytes, screenshot_mime)},
                )
            )
            text = text[TELEGRAM_CAPTION_MAX:]
        if text:
            _post_telegram(
                httpx.Request(
                    "POST",
                    f"{base}/sendMessage",
                    json={"chat_id": chat_id, "text": text[:TELEGRAM_TEXT_MAX]},
                )
            )
    except Exception:
        logger.warning(
            "Failed to deliver Telegram notification for feedback %s",
            notice.feedback_id,
        )


def _send_email(
    settings: Settings,
    notice: FeedbackNotice,
    admin_email: str | None,
) -> None:
    recipient = settings.feedback_notify_email or (admin_email or "").strip()
    if not recipient or not email_configured(settings):
        return
    kind_label = "Bug report" if notice.kind == "bug" else "Feature idea"
    subject = f"[Endurance Hunters] {kind_label}"
    body = _format_summary(notice, settings.public_origin)
    if notice.has_screenshot:
        body += "\n\n(Скриншот прикреплён — откройте в админке /admin)"
    try:
        _send_message(settings, recipient, subject, body)
    except Exception:
        logger.warning(
            "Failed to deliver email notification for feedback %s",
            notice.feedback_id,
            exc_info=True,
        )


def notify_feedback(
    settings: Settings,
    notice: FeedbackNotice,
    *,
    screenshot_bytes: bytes | None = None,
    screenshot_mime: str | None = None,
    admin_email: str | None = None,
) -> None:
    """Deliver best-effort Telegram and/or email notifications for a new feedback item."""
    _send_telegram(settings, notice, screenshot_bytes, screenshot_mime)
    _send_email(settings, notice, admin_email)
