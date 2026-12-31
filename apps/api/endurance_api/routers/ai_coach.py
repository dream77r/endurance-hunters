"""Built-in AI coach configuration (BYOK + OpenRouter OAuth) and chat endpoints."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from datetime import UTC, datetime, timedelta
from typing import Annotated, Literal
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit
from uuid import UUID

import httpx
import websockets
from fastapi import (
    APIRouter,
    File,
    Form,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
    WebSocket,
    WebSocketDisconnect,
)
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, or_, select, text, update
from sqlalchemy.orm import Session

from endurance_api.core.db import DB
from endurance_api.core.extensions import daily_limit as effective_limit
from endurance_api.core.security import DEMO_IDS, Actor, decode_bearer_token
from endurance_api.models.ai_coach import (
    AiCoachConfig,
    AiCoachMessage,
    AiCoachModelUsage,
    AiCoachServerSettings,
    AiCoachThread,
    AiCoachTokenUsage,
)
from endurance_api.models.api_tokens import PlanProposal
from endurance_api.models.user import User
from endurance_api.services import ai_coach_llm as llm
from endurance_api.services import voice_polish, weight_preview
from endurance_api.services.methodology_catalog import Locale

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/ai/coach", tags=["ai-coach"])


class ConfigPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    provider: llm.ProviderId
    model: str = Field(min_length=1, max_length=128)
    base_url: str | None = Field(default=None, max_length=512)
    api_key: str | None = Field(default=None, max_length=512)


class OpenRouterExchangePayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str = Field(min_length=1, max_length=512)
    code_verifier: str = Field(min_length=16, max_length=256)
    model: str | None = Field(default=None, max_length=128)


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=8000)


class ChatPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    messages: list[ChatMessage] = Field(min_length=1, max_length=30)
    locale: Locale = "ru"
    week_context: str | None = Field(default=None, max_length=1500)
    thread_id: UUID | None = None


class CreateThreadPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, max_length=120)


class AdminServerConfigPayload(BaseModel):
    model_config = ConfigDict(extra="forbid")

    enabled: bool = True
    provider: llm.ProviderId
    model: str = Field(min_length=1, max_length=128)
    base_url: str | None = Field(default=None, max_length=512)
    api_key: str | None = Field(default=None, max_length=512)
    daily_token_limit: int = Field(default=50_000, ge=0, le=10_000_000)


def _require_admin(request: Request, actor) -> None:
    if not request.app.state.settings.is_admin(actor):
        raise HTTPException(403, "Admin access required")


def _config_response(db: DB, request: Request, owner_id):
    settings = request.app.state.settings
    row = db.get(AiCoachConfig, owner_id)
    default_ready, limit = llm.server_default_status(db, settings)
    if default_ready and row is None:
        limit = effective_limit(db, owner_id, limit)
    usage = llm.get_daily_usage(db, owner_id) if default_ready else None
    used_today = usage.total_tokens if usage is not None else 0
    remaining = max(0, limit - used_today) if (default_ready and limit > 0) else None

    return {
        "providers": llm.provider_catalog(),
        "is_admin": settings.is_admin(owner_id),
        "configured": row is not None,
        "provider": row.provider if row else None,
        "base_url": row.base_url if row else None,
        "model": row.model if row else None,
        "key_hint": row.key_hint if row else None,
        "auth_mode": row.auth_mode if row else None,
        "server_default_available": default_ready,
        # Never expose the underlying server model name to users.
        "server_default_model": None,
        "server_voice_available": bool(settings.voice_transcribe_url),
        "server_voice_stream_available": bool(settings.voice_transcribe_stream_url),
        "daily_token_limit": limit if (default_ready and limit > 0) else None,
        "tokens_used_today": used_today if default_ready else 0,
        "tokens_remaining_today": remaining,
    }


def _admin_config_response(db: DB, request: Request):
    settings = request.app.state.settings
    row = db.get(AiCoachServerSettings, 1)
    today = llm.today_utc()
    totals = db.execute(
        select(
            func.coalesce(func.sum(AiCoachTokenUsage.total_tokens), 0),
            func.count(AiCoachTokenUsage.owner_id),
        ).where(AiCoachTokenUsage.usage_date == today)
    ).one()
    today_tokens = int(totals[0] or 0)
    today_users = int(totals[1] or 0)

    if row is not None:
        return {
            "providers": llm.provider_catalog(),
            "source": "db",
            "enabled": row.enabled,
            "provider": row.provider,
            "base_url": row.base_url,
            "model": row.model,
            "key_hint": row.key_hint,
            "daily_token_limit": row.daily_token_limit,
            "today_total_tokens": today_tokens,
            "today_active_users": today_users,
        }

    if llm.server_default_ready(settings):
        preset = llm.PROVIDERS[settings.ai_coach_default_provider]  # type: ignore[index]
        return {
            "providers": llm.provider_catalog(),
            "source": "env",
            "enabled": True,
            "provider": settings.ai_coach_default_provider,
            "base_url": settings.ai_coach_default_base_url or None,
            "model": settings.ai_coach_default_model or preset.default_model,
            "key_hint": "..." + settings.ai_coach_default_api_key[-4:],
            "daily_token_limit": settings.ai_coach_default_daily_token_limit,
            "today_total_tokens": today_tokens,
            "today_active_users": today_users,
        }

    return {
        "providers": llm.provider_catalog(),
        "source": "none",
        "enabled": False,
        "provider": None,
        "base_url": None,
        "model": None,
        "key_hint": None,
        "daily_token_limit": settings.ai_coach_default_daily_token_limit,
        "today_total_tokens": today_tokens,
        "today_active_users": today_users,
    }


@router.get("/config")
def get_config(request: Request, db: DB, actor: Actor):
    return _config_response(db, request, actor)


@router.put("/config")
def save_config(payload: ConfigPayload, request: Request, db: DB, actor: Actor):
    settings = request.app.state.settings
    preset = llm.PROVIDERS[payload.provider]
    model = payload.model.strip()
    if not model:
        raise HTTPException(422, "Model name is required")

    raw_base_url = (payload.base_url or "").strip()
    if preset.requires_base_url and not raw_base_url:
        raise HTTPException(422, "Base URL is required for custom provider")
    validated_url = llm.validate_base_url(raw_base_url) if raw_base_url else None

    row = db.get(AiCoachConfig, actor)
    raw_key = (payload.api_key or "").strip()
    if row is None and not raw_key:
        raise HTTPException(422, "API key is required")

    if raw_key:
        encrypted, hint = llm.encrypt_api_key(settings, raw_key)
    else:
        assert row is not None
        encrypted, hint = row.encrypted_api_key, row.key_hint

    if row is None:
        row = AiCoachConfig(
            owner_id=actor,
            provider=payload.provider,
            base_url=validated_url,
            model=model,
            encrypted_api_key=encrypted,
            key_hint=hint,
            auth_mode="api_key",
        )
        db.add(row)
    else:
        row.provider = payload.provider
        row.base_url = validated_url
        row.model = model
        row.encrypted_api_key = encrypted
        row.key_hint = hint
        if raw_key:
            row.auth_mode = "api_key"
    db.flush()
    return _config_response(db, request, actor)


@router.delete("/config", status_code=204)
def delete_config(db: DB, actor: Actor):
    row = db.get(AiCoachConfig, actor)
    if row is not None:
        db.delete(row)
        db.flush()
    return Response(status_code=204)


@router.post("/openrouter/exchange")
def openrouter_exchange(
    payload: OpenRouterExchangePayload,
    request: Request,
    db: DB,
    actor: Actor,
):
    settings = request.app.state.settings
    raw_key = llm.exchange_openrouter_pkce(payload.code, payload.code_verifier)
    encrypted, hint = llm.encrypt_api_key(settings, raw_key)
    preset = llm.PROVIDERS["openrouter"]
    model = (payload.model or "").strip() or preset.default_model

    row = db.get(AiCoachConfig, actor)
    if row is None:
        row = AiCoachConfig(
            owner_id=actor,
            provider="openrouter",
            base_url=None,
            model=model,
            encrypted_api_key=encrypted,
            key_hint=hint,
            auth_mode="openrouter_oauth",
        )
        db.add(row)
    else:
        row.provider = "openrouter"
        row.base_url = None
        row.model = model
        row.encrypted_api_key = encrypted
        row.key_hint = hint
        row.auth_mode = "openrouter_oauth"
    db.flush()
    return _config_response(db, request, actor)


MAX_AUDIO_BYTES = 10 * 1024 * 1024
_THREAD_TITLE_MAX = 120
_THREAD_LIST_LIMIT = 100


def _derive_thread_title(raw: str, max_len: int = _THREAD_TITLE_MAX) -> str:
    collapsed = " ".join(raw.split())
    if len(collapsed) <= max_len:
        return collapsed
    return collapsed[: max_len - 1].rstrip() + "…"


def _thread_out(
    row: AiCoachThread,
    *,
    message_count: int = 0,
    last_message_preview: str = "",
) -> dict[str, object]:
    return {
        "id": str(row.id),
        "title": row.title,
        "created_at": row.created_at.isoformat(),
        "updated_at": row.updated_at.isoformat(),
        "message_count": message_count,
        "last_message_preview": last_message_preview,
    }


def _archive_thread(db: DB, actor: Actor, thread_id: UUID) -> AiCoachThread:
    row = db.scalar(
        select(AiCoachThread).where(
            AiCoachThread.id == thread_id,
            AiCoachThread.owner_id == actor,
        )
    )
    if row is None:
        raise HTTPException(404, "Thread not found")
    if row.archived_at is None:
        row.archived_at = datetime.now(UTC)
        db.flush()
    return row


@router.get("/threads")
def list_threads(db: DB, actor: Actor):
    threads = list(
        db.scalars(
            select(AiCoachThread)
            .where(
                AiCoachThread.owner_id == actor,
                AiCoachThread.archived_at.is_(None),
            )
            .order_by(AiCoachThread.updated_at.desc(), AiCoachThread.id.desc())
            .limit(_THREAD_LIST_LIMIT)
        )
    )
    if not threads:
        return {"threads": []}

    thread_ids = [t.id for t in threads]
    counts: dict[UUID, int] = {
        tid: int(cnt)
        for tid, cnt in db.execute(
            select(AiCoachMessage.thread_id, func.count(AiCoachMessage.id))
            .where(
                AiCoachMessage.owner_id == actor,
                AiCoachMessage.thread_id.in_(thread_ids),
            )
            .group_by(AiCoachMessage.thread_id)
        )
    }
    previews: dict[UUID, str] = {}
    for tid, content in db.execute(
        select(AiCoachMessage.thread_id, AiCoachMessage.content)
        .distinct(AiCoachMessage.thread_id)
        .where(
            AiCoachMessage.owner_id == actor,
            AiCoachMessage.thread_id.in_(thread_ids),
        )
        .order_by(
            AiCoachMessage.thread_id,
            AiCoachMessage.created_at.desc(),
            AiCoachMessage.id.desc(),
        )
    ):
        previews[tid] = _derive_thread_title(content or "")

    return {
        "threads": [
            _thread_out(
                row,
                message_count=counts.get(row.id, 0),
                last_message_preview=previews.get(row.id, ""),
            )
            for row in threads
        ]
    }


@router.post("/threads", status_code=201)
def create_thread(payload: CreateThreadPayload, db: DB, actor: Actor):
    now = datetime.now(UTC)
    row = AiCoachThread(
        owner_id=actor,
        title=_derive_thread_title(payload.title or ""),
        created_at=now,
        updated_at=now,
    )
    db.add(row)
    db.flush()
    return _thread_out(row)


@router.post("/threads/{thread_id}/archive")
def archive_thread(thread_id: UUID, db: DB, actor: Actor):
    row = _archive_thread(db, actor, thread_id)
    assert row.archived_at is not None
    return {"id": str(row.id), "archived_at": row.archived_at.isoformat()}


@router.delete("/threads/{thread_id}", status_code=204)
def delete_thread(thread_id: UUID, db: DB, actor: Actor):
    """Soft-archive the thread for the user while retaining messages on the server."""
    _archive_thread(db, actor, thread_id)
    return Response(status_code=204)


@router.get("/messages")
def list_messages(
    db: DB,
    actor: Actor,
    thread_id: UUID | None = None,
    limit: Annotated[int, Query(ge=1, le=500)] = 200,
    before_id: UUID | None = None,
):
    if thread_id is not None:
        thread = db.scalar(
            select(AiCoachThread).where(
                AiCoachThread.id == thread_id,
                AiCoachThread.owner_id == actor,
                AiCoachThread.archived_at.is_(None),
            )
        )
        if thread is None:
            raise HTTPException(404, "Thread not found")
    else:
        thread = db.scalar(
            select(AiCoachThread)
            .where(
                AiCoachThread.owner_id == actor,
                AiCoachThread.archived_at.is_(None),
            )
            .order_by(AiCoachThread.updated_at.desc(), AiCoachThread.id.desc())
            .limit(1)
        )
        if thread is None:
            return {"thread_id": None, "messages": [], "has_more": False}

    stmt = select(AiCoachMessage).where(
        AiCoachMessage.owner_id == actor,
        AiCoachMessage.thread_id == thread.id,
    )
    if before_id is not None:
        cursor = db.scalar(
            select(AiCoachMessage).where(
                AiCoachMessage.id == before_id,
                AiCoachMessage.owner_id == actor,
                AiCoachMessage.thread_id == thread.id,
            )
        )
        if cursor is None:
            raise HTTPException(404, "Message cursor not found")
        stmt = stmt.where(
            or_(
                AiCoachMessage.created_at < cursor.created_at,
                (AiCoachMessage.created_at == cursor.created_at)
                & (AiCoachMessage.id < cursor.id),
            )
        )

    rows = list(
        db.scalars(
            stmt.order_by(AiCoachMessage.created_at.desc(), AiCoachMessage.id.desc()).limit(
                limit + 1
            )
        )
    )
    has_more = len(rows) > limit
    if has_more:
        rows = rows[:limit]
    rows.reverse()

    proposal_ids: list[UUID] = []
    for row in rows:
        for prop in row.proposals_json or []:
            raw_id = prop.get("id") if isinstance(prop, dict) else None
            if isinstance(raw_id, str):
                with contextlib.suppress(ValueError):
                    proposal_ids.append(UUID(raw_id))
    live_statuses: dict[str, str] = {}
    if proposal_ids:
        for pid, status in db.execute(
            select(PlanProposal.id, PlanProposal.status).where(
                PlanProposal.owner_id == actor,
                PlanProposal.id.in_(proposal_ids),
            )
        ):
            live_statuses[str(pid)] = status

    items = []
    for row in rows:
        proposals = []
        for prop in row.proposals_json or []:
            if isinstance(prop, dict):
                copy = dict(prop)
                pid = str(copy.get("id", ""))
                if pid in live_statuses:
                    copy["status"] = live_statuses[pid]
                proposals.append(copy)
        items.append(
            {
                "id": str(row.id),
                "thread_id": str(row.thread_id),
                "role": row.role,
                "content": row.content,
                "proposals": proposals,
                "created_at": row.created_at.isoformat(),
            }
        )
    return {"thread_id": str(thread.id), "messages": items, "has_more": has_more}


@router.delete("/messages", status_code=204)
def clear_messages(db: DB, actor: Actor):
    """Archive all active threads instead of physically deleting chat history."""
    db.execute(
        update(AiCoachThread)
        .where(
            AiCoachThread.owner_id == actor,
            AiCoachThread.archived_at.is_(None),
        )
        .values(archived_at=datetime.now(UTC))
    )
    db.flush()
    return Response(status_code=204)


def _with_query_param(url: str, key: str, value: str) -> str:
    parts = urlsplit(url)
    params = dict(parse_qsl(parts.query, keep_blank_values=True))
    params[key] = value
    return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(params), parts.fragment))


@router.websocket("/transcribe/stream")
async def transcribe_voice_stream(websocket: WebSocket):
    """Proxy live 16 kHz mono PCM f32le chunks to a streaming ASR WebSocket server.

    Authentication uses either the ``Authorization: Bearer <token>`` header or
    the first JSON message ``{"type":"auth","token":"...","locale":"ru"}`` so
    credentials never appear in URL query strings.
    """
    settings = websocket.app.state.settings
    stream_url = settings.voice_transcribe_stream_url
    if not stream_url:
        await websocket.close(code=1011, reason="Voice streaming is not configured")
        return

    await websocket.accept()
    auth_header = websocket.headers.get("authorization", "")
    token = auth_header[7:].strip() if auth_header.lower().startswith("bearer ") else ""
    locale: str = websocket.query_params.get("locale", "ru").strip().lower() or "ru"
    if locale not in {"ru", "en"}:
        locale = "ru"

    if not token:
        try:
            raw_auth = await asyncio.wait_for(websocket.receive_text(), timeout=10.0)
            auth_payload = json.loads(raw_auth)
            if not isinstance(auth_payload, dict) or auth_payload.get("type") != "auth":
                await websocket.close(code=4401, reason="Authentication required")
                return
            token = str(auth_payload.get("token") or "").strip()
            requested_locale = str(auth_payload.get("locale") or locale).strip().lower()
            if requested_locale in {"ru", "en"}:
                locale = requested_locale
        except (TimeoutError, WebSocketDisconnect, json.JSONDecodeError):
            with contextlib.suppress(Exception):
                await websocket.close(code=4401, reason="Authentication required")
            return

    try:
        user_id = decode_bearer_token(token, settings.secret_key)
    except HTTPException:
        await websocket.close(code=4401, reason="Invalid or expired credentials")
        return

    if user_id in DEMO_IDS:
        await websocket.close(code=4403, reason="Demo is read-only")
        return

    with Session(websocket.app.state.engine) as db:
        if db.get(User, user_id) is None:
            await websocket.close(code=4401, reason="Invalid or expired credentials")
            return

    upstream_url = _with_query_param(stream_url, "language", locale)
    try:
        async with websockets.connect(
            upstream_url,
            max_size=4 * 1024 * 1024,
            open_timeout=10,
            ping_interval=20,
            ping_timeout=45,
        ) as upstream:
            eof_sent = False

            async def client_to_upstream() -> None:
                nonlocal eof_sent
                while True:
                    msg = await websocket.receive()
                    if msg.get("type") == "websocket.disconnect":
                        if not eof_sent:
                            eof_sent = True
                            with contextlib.suppress(Exception):
                                await upstream.send(b"")
                        return
                    data = msg.get("bytes")
                    if data is not None:
                        if len(data) > 1024 * 1024:
                            await websocket.send_text(
                                json.dumps({"type": "error", "error": "Audio chunk too large"})
                            )
                            return
                        if len(data) == 0:
                            eof_sent = True
                        await upstream.send(data)
                        continue
                    text = msg.get("text")
                    if text is not None:
                        await upstream.send(text)

            async def upstream_to_client() -> None:
                committed_parts: list[str] = []
                polish_enabled = settings.voice_polish_enabled
                async for reply in upstream:
                    if not isinstance(reply, str):
                        await websocket.send_bytes(reply)
                        continue
                    try:
                        payload = json.loads(reply)
                    except json.JSONDecodeError:
                        await websocket.send_text(reply)
                        continue
                    if not isinstance(payload, dict):
                        await websocket.send_text(reply)
                        continue
                    msg_type = payload.get("type")
                    if msg_type == "partial" and polish_enabled:
                        open_txt = str(payload.get("open") or "")
                        tail_txt = str(payload.get("tail") or "")
                        combined = voice_polish.join_transcript_parts([open_txt, tail_txt])
                        if combined and voice_polish.is_silence_hallucination(
                            combined, locale=locale
                        ):
                            continue
                        payload["open"] = voice_polish.strip_dashes(open_txt)
                        payload["tail"] = voice_polish.strip_dashes(tail_txt)
                        await websocket.send_text(json.dumps(payload, ensure_ascii=False))
                        continue
                    if msg_type == "commit":
                        raw_txt = str(payload.get("text") or "")
                        cleaned = voice_polish.clean_utterance(
                            raw_txt, locale=locale, enabled=polish_enabled
                        )
                        if not cleaned:
                            continue
                        committed_parts.append(cleaned)
                        payload["text"] = cleaned
                        await websocket.send_text(json.dumps(payload, ensure_ascii=False))
                        continue
                    if msg_type == "replace":
                        raw_txt = str(payload.get("text") or "")
                        cleaned = voice_polish.clean_utterance(
                            raw_txt, locale=locale, enabled=polish_enabled
                        )
                        committed_parts = [cleaned] if cleaned else []
                        payload["text"] = cleaned
                        await websocket.send_text(json.dumps(payload, ensure_ascii=False))
                        continue
                    if msg_type == "done":
                        raw_full = voice_polish.join_transcript_parts(committed_parts)
                        if raw_full and polish_enabled and settings.voice_polish_url:
                            polished = await voice_polish.polish_transcript_async(
                                raw_full, locale=locale, settings=settings
                            )
                            if polished and polished != raw_full:
                                replace_msg = json.dumps(
                                    {"type": "replace", "text": polished}, ensure_ascii=False
                                )
                                await websocket.send_text(replace_msg)
                        await websocket.send_text(reply)
                        continue
                    await websocket.send_text(reply)

            tasks = [
                asyncio.create_task(client_to_upstream()),
                asyncio.create_task(upstream_to_client()),
            ]
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in pending:
                task.cancel()
            with contextlib.suppress(Exception):
                await asyncio.gather(*pending, return_exceptions=True)
            for task in done:
                exc = task.exception()
                if exc and not isinstance(exc, (WebSocketDisconnect, websockets.ConnectionClosed)):
                    raise exc
    except WebSocketDisconnect:
        return
    except Exception as exc:
        logger.warning("Voice stream error: %s", exc)
        with contextlib.suppress(Exception):
            await websocket.send_text(
                json.dumps({"type": "error", "error": f"Voice stream error: {exc}"})
            )
            await websocket.close(code=1011)


@router.post("/transcribe")
def transcribe_voice(
    request: Request,
    actor: Actor,
    file: Annotated[UploadFile, File(...)],
    locale: Annotated[Locale, Form()] = "ru",
):
    del actor
    url = request.app.state.settings.voice_transcribe_url
    if not url:
        raise HTTPException(503, "Voice transcription service is not configured")
    audio = file.file.read(MAX_AUDIO_BYTES + 1)
    if not audio:
        raise HTTPException(422, "Audio recording is empty")
    if len(audio) > MAX_AUDIO_BYTES:
        raise HTTPException(413, "Audio recording is too large")
    filename = file.filename or "voice.webm"
    content_type = file.content_type or "audio/webm"
    try:
        with httpx.Client(timeout=45.0) as client:
            resp = client.post(
                url,
                files={"file": (filename, audio, content_type)},
                data={"language": locale},
            )
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"Voice transcription service unreachable: {exc}") from exc
    if resp.status_code >= 400:
        raise HTTPException(502, f"Voice transcription failed ({resp.status_code})")
    payload = resp.json() if resp.content else {}
    text = voice_polish.polish_transcript(
        str(payload.get("text") or ""),
        locale=locale,
        settings=request.app.state.settings,
    )
    return {"text": text}


@router.post("/weight-preview")
def preview_weight(
    request: Request, db: DB, actor: Actor, image: Annotated[UploadFile, File()]
) -> weight_preview.Reading | None:
    raw = image.file.read(weight_preview.MAX_BYTES + 1)
    return weight_preview.recognize(db, request.app.state.settings, actor, raw)


@router.post("/chat")
def chat(payload: ChatPayload, request: Request, db: DB, actor: Actor):
    settings = request.app.state.settings
    user_ts = datetime.now(UTC)
    last_msg = payload.messages[-1]
    if payload.thread_id is not None:
        thread = db.scalar(
            select(AiCoachThread).where(
                AiCoachThread.id == payload.thread_id,
                AiCoachThread.owner_id == actor,
                AiCoachThread.archived_at.is_(None),
            )
        )
        if thread is None:
            raise HTTPException(404, "Thread not found")
        if not thread.title and last_msg.role == "user":
            thread.title = _derive_thread_title(last_msg.content)
    else:
        initial_title = _derive_thread_title(last_msg.content) if last_msg.role == "user" else ""
        thread = AiCoachThread(
            owner_id=actor,
            title=initial_title,
            created_at=user_ts,
            updated_at=user_ts,
        )
        db.add(thread)
        db.flush()

    if last_msg.role == "user":
        db.add(
            AiCoachMessage(
                owner_id=actor,
                thread_id=thread.id,
                role="user",
                content=last_msg.content,
                proposals_json=[],
                created_at=user_ts,
            )
        )
        thread.updated_at = user_ts
        db.flush()
    result, using_server_key, remaining, model = llm.chat_with_coach(
        db,
        settings,
        actor,
        messages=[{"role": m.role, "content": m.content} for m in payload.messages],
        locale=payload.locale,
        week_context=payload.week_context,
    )
    reply_ts = max(datetime.now(UTC), user_ts + timedelta(milliseconds=1))
    db.add(
        AiCoachMessage(
            owner_id=actor,
            thread_id=thread.id,
            role="assistant",
            content=result.reply,
            proposals_json=result.proposals,
            created_at=reply_ts,
        )
    )
    thread.updated_at = reply_ts
    db.flush()
    return {
        "thread_id": str(thread.id),
        "thread_title": thread.title,
        "reply": result.reply,
        "proposals": result.proposals,
        "model": "Endurance Hunters" if using_server_key else model,
        "using_server_key": using_server_key,
        "usage": {
            "prompt_tokens": result.prompt_tokens,
            "completion_tokens": result.completion_tokens,
            "total_tokens": result.total_tokens,
        },
        "tokens_remaining_today": remaining,
    }


@router.get("/admin/config")
def admin_get_config(request: Request, db: DB, actor: Actor):
    _require_admin(request, actor)
    return _admin_config_response(db, request)


@router.put("/admin/config")
def admin_save_config(
    payload: AdminServerConfigPayload,
    request: Request,
    db: DB,
    actor: Actor,
):
    _require_admin(request, actor)
    settings = request.app.state.settings
    preset = llm.PROVIDERS[payload.provider]
    model = payload.model.strip()
    if not model:
        raise HTTPException(422, "Model name is required")

    raw_base_url = (payload.base_url or "").strip()
    if preset.requires_base_url and not raw_base_url:
        raise HTTPException(422, "Base URL is required for custom provider")
    validated_url = llm.validate_base_url(raw_base_url) if raw_base_url else None

    row = db.get(AiCoachServerSettings, 1)
    raw_key = (payload.api_key or "").strip()
    if row is None and not raw_key:
        raise HTTPException(422, "API key is required")

    if raw_key:
        encrypted, hint = llm.encrypt_api_key(settings, raw_key)
    else:
        assert row is not None
        encrypted, hint = row.encrypted_api_key, row.key_hint

    if row is None:
        row = AiCoachServerSettings(
            id=1,
            enabled=payload.enabled,
            provider=payload.provider,
            base_url=validated_url,
            model=model,
            encrypted_api_key=encrypted,
            key_hint=hint,
            daily_token_limit=payload.daily_token_limit,
        )
        db.add(row)
    else:
        row.enabled = payload.enabled
        row.provider = payload.provider
        row.base_url = validated_url
        row.model = model
        row.encrypted_api_key = encrypted
        row.key_hint = hint
        row.daily_token_limit = payload.daily_token_limit
    db.flush()
    return _admin_config_response(db, request)


@router.delete("/admin/config", status_code=204)
def admin_delete_config(request: Request, db: DB, actor: Actor):
    _require_admin(request, actor)
    row = db.get(AiCoachServerSettings, 1)
    if row is not None:
        db.delete(row)
        db.flush()
    return Response(status_code=204)


def uuid7_iso(uid: UUID) -> str | None:
    if uid.version != 7:
        return None
    ts_ms = uid.int >> 80
    if ts_ms <= 0:
        return None
    return datetime.fromtimestamp(ts_ms / 1000, tz=UTC).isoformat()


@router.get("/admin/overview")
def admin_overview(request: Request, db: DB, actor: Actor):
    _require_admin(request, actor)
    today = llm.today_utc()
    server_row = db.get(AiCoachServerSettings, 1)
    settings = request.app.state.settings
    default_limit = (
        server_row.daily_token_limit
        if server_row is not None
        else settings.ai_coach_default_daily_token_limit
    )
    server_provider = (
        server_row.provider
        if server_row is not None
        else (settings.ai_coach_default_provider or None)
    )
    server_model = (
        server_row.model
        if server_row is not None
        else (settings.ai_coach_default_model or None)
    )

    ready, _ = llm.server_default_status(db, settings)
    if not ready:
        server_model = None
    elif not server_model and server_provider:
        server_model = llm.PROVIDERS[server_provider].default_model  # type: ignore[index]

    users = db.scalars(select(User)).all()
    configs = {cfg.owner_id: cfg for cfg in db.scalars(select(AiCoachConfig)).all()}

    daily_rows = db.scalars(select(AiCoachTokenUsage)).all()
    server_today_by_user: dict[UUID, tuple[int, int]] = {}
    server_total_by_user: dict[UUID, tuple[int, int]] = {}
    last_date_by_user: dict[UUID, str] = {}
    server_tokens_today = 0
    server_tokens_total = 0
    server_requests_today = 0
    server_requests_total = 0

    for row in daily_rows:
        server_tokens_total += row.total_tokens
        server_requests_total += row.requests_count
        prev_tot, prev_req = server_total_by_user.get(row.owner_id, (0, 0))
        server_total_by_user[row.owner_id] = (
            prev_tot + row.total_tokens,
            prev_req + row.requests_count,
        )
        date_iso = row.usage_date.isoformat()
        if date_iso > last_date_by_user.get(row.owner_id, ""):
            last_date_by_user[row.owner_id] = date_iso
        if row.usage_date == today:
            server_tokens_today += row.total_tokens
            server_requests_today += row.requests_count
            server_today_by_user[row.owner_id] = (row.total_tokens, row.requests_count)

    model_rows = db.scalars(select(AiCoachModelUsage)).all()
    models_agg: dict[tuple[str, str, bool], dict[str, int]] = {}
    models_by_user: dict[UUID, set[str]] = {}
    user_model_today: dict[UUID, tuple[int, int]] = {}
    user_model_total: dict[UUID, tuple[int, int]] = {}

    for row in model_rows:
        key = (row.provider, row.model, row.using_server_key)
        bucket = models_agg.setdefault(
            key,
            {
                "tokens_today": 0,
                "tokens_total": 0,
                "requests_today": 0,
                "requests_total": 0,
            },
        )
        bucket["tokens_total"] += row.total_tokens
        bucket["requests_total"] += row.requests_count
        if row.usage_date == today:
            bucket["tokens_today"] += row.total_tokens
            bucket["requests_today"] += row.requests_count
            pt, pr = user_model_today.get(row.owner_id, (0, 0))
            user_model_today[row.owner_id] = (pt + row.total_tokens, pr + row.requests_count)
        ut, ur = user_model_total.get(row.owner_id, (0, 0))
        user_model_total[row.owner_id] = (ut + row.total_tokens, ur + row.requests_count)
        models_by_user.setdefault(row.owner_id, set()).add(row.model)
        date_iso = row.usage_date.isoformat()
        if date_iso > last_date_by_user.get(row.owner_id, ""):
            last_date_by_user[row.owner_id] = date_iso

    user_items: list[dict[str, object]] = []
    near_limit = limit_reached = 0
    real_users_count = 0
    active_today_ids: set[UUID] = set()

    for user in users:
        is_demo = user.id in DEMO_IDS
        if not is_demo:
            real_users_count += 1
        cfg = configs.get(user.id)
        key_mode = "byok" if cfg is not None else "server"
        if cfg is not None:
            provider = cfg.provider
            model = cfg.model
            daily_limit: int | None = None
            t_today, r_today = user_model_today.get(user.id, (0, 0))
            t_total, r_total = user_model_total.get(user.id, (0, 0))
        else:
            provider = server_provider
            model = server_model
            daily_limit = effective_limit(db, user.id, default_limit) if ready else default_limit
            t_today, r_today = server_today_by_user.get(user.id, (0, 0))
            t_total, r_total = server_total_by_user.get(user.id, (0, 0))
        if not is_demo and daily_limit and daily_limit > 0:
            if t_today >= daily_limit:
                limit_reached += 1
            elif t_today * 5 >= daily_limit * 4:
                near_limit += 1
        if r_today > 0 or t_today > 0:
            active_today_ids.add(user.id)

        if is_demo:
            auth_kind = "demo"
            contact = "Demo"
        elif user.email:
            auth_kind = "email"
            contact = user.email
        else:
            auth_kind = "telegram"
            contact = f"Telegram · {str(user.id)[:6]}"

        used_models = sorted(models_by_user.get(user.id, set()))
        if not used_models and model and (t_total > 0 or cfg is not None):
            used_models = [model]

        user_items.append(
            {
                "id": str(user.id),
                "contact": contact,
                "auth_kind": auth_kind,
                "is_demo": is_demo,
                "registered_at": uuid7_iso(user.id),
                "key_mode": key_mode,
                "provider": provider,
                "model": model,
                "daily_limit": daily_limit,
                "tokens_today": t_today,
                "requests_today": r_today,
                "tokens_total": t_total,
                "requests_total": r_total,
                "last_active_date": last_date_by_user.get(user.id),
                "models_used": used_models,
            }
        )

    user_items.sort(
        key=lambda item: (
            int(item["tokens_today"]),  # type: ignore[arg-type]
            int(item["tokens_total"]),  # type: ignore[arg-type]
            str(item["registered_at"] or ""),
        ),
        reverse=True,
    )

    model_items = [
        {
            "provider": provider,
            "model": model,
            "using_server_key": using_server_key,
            **stats,
        }
        for (provider, model, using_server_key), stats in models_agg.items()
    ]
    model_items.sort(
        key=lambda item: (int(item["tokens_total"]), int(item["tokens_today"])),
        reverse=True,
    )

    return {
        "today": today.isoformat(),
        "summary": {
            "users_total": real_users_count,
            "users_active_today": len(active_today_ids),
            "server_tokens_today": server_tokens_today,
            "server_tokens_total": server_tokens_total,
            "server_requests_today": server_requests_today,
            "server_requests_total": server_requests_total,
            "default_daily_limit": default_limit,
            "near_limit_today": near_limit,
            "limit_reached_today": limit_reached,
            "subscription_requests": db.scalar(
                text("SELECT count(*) FROM cloud_waitlist WHERE role = 'athlete'")
            ),
        },
        "models": model_items,
        "users": user_items,
    }
