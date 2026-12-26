"""User feedback (bug reports and feature ideas) with annotated screenshots and admin triage."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.responses import Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import BaseModel, Field
from sqlalchemy import func, select

from endurance_api.core.db import DB
from endurance_api.core.security import (
    DEMO_IDS,
    Actor,
    decode_bearer_token,
    signing_key,
    unauthorized,
)
from endurance_api.models.feedback import UserFeedback
from endurance_api.models.user import User
from endurance_api.services.feedback_notify import FeedbackNotice

router = APIRouter()

FeedbackKind = Literal["bug", "idea"]
FeedbackStatus = Literal["new", "in_progress", "resolved", "dismissed"]

MAX_SCREENSHOT_BYTES = 4 * 1024 * 1024
MIN_MESSAGE_LEN = 3
MAX_MESSAGE_LEN = 4000


def _detect_image_mime(data: bytes) -> str | None:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


def _optional_user(
    request: Request,
    db: DB,
    bearer: Annotated[
        HTTPAuthorizationCredentials | None, Depends(HTTPBearer(auto_error=False))
    ],
) -> tuple[User | None, bool]:
    """Return (user, is_demo). Invalid bearer tokens still fail with 401."""
    if bearer is None:
        return None, False
    user_id = decode_bearer_token(bearer.credentials, signing_key(request))
    if user_id in DEMO_IDS:
        if not request.app.state.settings.demo_mode:
            raise unauthorized()
        return None, True
    user = db.get(User, user_id)
    if user is None:
        raise unauthorized()
    return user, False


def _require_admin(request: Request, actor: Actor) -> UUID:
    if not request.app.state.settings.is_admin(actor):
        raise HTTPException(status_code=403, detail="Admin access required")
    return actor


class FeedbackCreatedOut(BaseModel):
    id: UUID
    kind: FeedbackKind
    status: FeedbackStatus
    has_screenshot: bool
    created_at: datetime


class FeedbackItemOut(BaseModel):
    id: UUID
    kind: FeedbackKind
    status: FeedbackStatus
    message: str
    page_url: str
    user_agent: str
    viewport: str
    locale: str
    contact_email: str | None
    user_id: UUID | None
    user_email: str | None
    user_display_name: str | None
    has_screenshot: bool
    admin_note: str | None
    created_at: datetime
    updated_at: datetime


class FeedbackCountsOut(BaseModel):
    total: int
    new: int
    in_progress: int
    resolved: int
    dismissed: int


class AdminFeedbackListOut(BaseModel):
    items: list[FeedbackItemOut]
    counts: FeedbackCountsOut


class AdminFeedbackUpdateIn(BaseModel):
    status: FeedbackStatus | None = None
    admin_note: str | None = Field(default=None, max_length=2000)


def _serialize_item(row: UserFeedback, user: User | None) -> FeedbackItemOut:
    kind: FeedbackKind = "idea" if row.kind == "idea" else "bug"
    status: FeedbackStatus = (
        row.status
        if row.status in ("new", "in_progress", "resolved", "dismissed")
        else "new"
    )  # type: ignore[assignment]
    return FeedbackItemOut(
        id=row.id,
        kind=kind,
        status=status,
        message=row.message,
        page_url=row.page_url,
        user_agent=row.user_agent,
        viewport=row.viewport,
        locale=row.locale,
        contact_email=row.contact_email,
        user_id=row.user_id,
        user_email=user.email if user else None,
        user_display_name=user.display_name if user else None,
        has_screenshot=row.screenshot_bytes is not None and len(row.screenshot_bytes) > 0,
        admin_note=row.admin_note,
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


@router.post("/feedback", status_code=201)
async def submit_feedback(
    request: Request,
    db: DB,
    identity: Annotated[tuple[User | None, bool], Depends(_optional_user)],
    kind: Annotated[FeedbackKind, Form()],
    message: Annotated[str, Form()],
    page_url: Annotated[str, Form()] = "",
    viewport: Annotated[str, Form()] = "",
    locale: Annotated[str, Form()] = "ru",
    contact_email: Annotated[str | None, Form()] = None,
    screenshot: Annotated[UploadFile | None, File()] = None,
) -> FeedbackCreatedOut:
    cleaned_message = message.strip()
    if len(cleaned_message) < MIN_MESSAGE_LEN or len(cleaned_message) > MAX_MESSAGE_LEN:
        raise HTTPException(
            status_code=422,
            detail=f"Message must be between {MIN_MESSAGE_LEN} and {MAX_MESSAGE_LEN} characters",
        )

    cleaned_url = page_url.strip()[:500]
    cleaned_viewport = viewport.strip()[:40]
    cleaned_locale = "en" if locale.strip().lower().startswith("en") else "ru"
    cleaned_ua = (request.headers.get("user-agent") or "").strip()[:300]

    user, is_demo = identity
    cleaned_email = (contact_email or "").strip()[:255] or None
    if cleaned_email is None and user is not None and user.email:
        cleaned_email = user.email

    screenshot_bytes: bytes | None = None
    screenshot_mime: str | None = None
    if screenshot is not None:
        raw = await screenshot.read(MAX_SCREENSHOT_BYTES + 1)
        if len(raw) > MAX_SCREENSHOT_BYTES:
            raise HTTPException(
                status_code=413,
                detail="Screenshot exceeds the 4 MB limit",
            )
        if len(raw) > 0:
            detected = _detect_image_mime(raw)
            if detected is None:
                raise HTTPException(
                    status_code=415,
                    detail="Screenshot must be PNG, JPEG, or WebP",
                )
            screenshot_bytes = raw
            screenshot_mime = detected

    now = datetime.now(UTC)
    item = UserFeedback(
        id=uuid4(),
        user_id=user.id if user is not None else None,
        kind=kind,
        status="new",
        message=cleaned_message,
        page_url=cleaned_url,
        user_agent=cleaned_ua,
        viewport=cleaned_viewport,
        locale=cleaned_locale,
        contact_email=cleaned_email,
        screenshot_bytes=screenshot_bytes,
        screenshot_mime=screenshot_mime,
        created_at=now,
        updated_at=now,
    )
    db.add(item)
    db.flush()

    settings = request.app.state.settings
    admin_email: str | None = None
    admin_id = settings.admin_user_id or settings.garmin_personal_owner
    if admin_id is not None:
        admin_user = db.get(User, admin_id)
        if admin_user is not None and admin_user.email:
            admin_email = admin_user.email

    if user is not None:
        reporter = user.email or user.display_name or str(user.id)
    elif is_demo:
        reporter = f"demo ({cleaned_email})" if cleaned_email else "demo"
    else:
        reporter = cleaned_email or "guest"

    notice = FeedbackNotice(
        feedback_id=item.id,
        kind=item.kind,
        message=item.message,
        page_url=item.page_url,
        viewport=item.viewport,
        locale=item.locale,
        reporter=reporter,
        has_screenshot=screenshot_bytes is not None,
    )
    request.app.state.notify_feedback(
        settings,
        notice,
        screenshot_bytes=screenshot_bytes,
        screenshot_mime=screenshot_mime,
        admin_email=admin_email,
    )

    return FeedbackCreatedOut(
        id=item.id,
        kind=kind,
        status="new",
        has_screenshot=screenshot_bytes is not None,
        created_at=item.created_at,
    )


@router.get("/admin/feedback")
def list_admin_feedback(
    request: Request,
    db: DB,
    actor: Actor,
    status: Annotated[FeedbackStatus | None, Query()] = None,
    kind: Annotated[FeedbackKind | None, Query()] = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
) -> AdminFeedbackListOut:
    _require_admin(request, actor)

    count_rows = db.execute(
        select(UserFeedback.status, func.count(UserFeedback.id)).group_by(UserFeedback.status)
    ).all()
    by_status = {str(st): int(cnt) for st, cnt in count_rows}
    counts = FeedbackCountsOut(
        total=sum(by_status.values()),
        new=by_status.get("new", 0),
        in_progress=by_status.get("in_progress", 0),
        resolved=by_status.get("resolved", 0),
        dismissed=by_status.get("dismissed", 0),
    )

    stmt = (
        select(UserFeedback, User)
        .outerjoin(User, User.id == UserFeedback.user_id)
        .order_by(UserFeedback.created_at.desc())
        .limit(limit)
    )
    if status is not None:
        stmt = stmt.where(UserFeedback.status == status)
    if kind is not None:
        stmt = stmt.where(UserFeedback.kind == kind)

    rows = db.execute(stmt).all()
    return AdminFeedbackListOut(
        items=[_serialize_item(fb, usr) for fb, usr in rows],
        counts=counts,
    )


@router.get("/admin/feedback/{feedback_id}/screenshot")
def get_admin_feedback_screenshot(
    feedback_id: UUID,
    request: Request,
    db: DB,
    actor: Actor,
) -> Response:
    _require_admin(request, actor)
    item = db.get(UserFeedback, feedback_id)
    if item is None or not item.screenshot_bytes or not item.screenshot_mime:
        raise HTTPException(status_code=404, detail="Screenshot not found")
    return Response(
        content=item.screenshot_bytes,
        media_type=item.screenshot_mime,
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.patch("/admin/feedback/{feedback_id}")
def update_admin_feedback(
    feedback_id: UUID,
    body: AdminFeedbackUpdateIn,
    request: Request,
    db: DB,
    actor: Actor,
) -> FeedbackItemOut:
    _require_admin(request, actor)
    item = db.get(UserFeedback, feedback_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Feedback not found")

    if body.status is not None:
        item.status = body.status
    if "admin_note" in body.model_fields_set:
        cleaned_note = body.admin_note.strip() if body.admin_note else None
        item.admin_note = cleaned_note
    item.updated_at = datetime.now(UTC)
    db.flush()

    user = db.get(User, item.user_id) if item.user_id is not None else None
    return _serialize_item(item, user)
