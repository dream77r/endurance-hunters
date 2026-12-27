"""Read-only, bounded Garmin Connect published-calendar snapshots."""

import asyncio
import json
import logging
import re
from collections import Counter, defaultdict
from collections.abc import Callable, Iterable
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

import httpx
from cryptography.fernet import Fernet, InvalidToken
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.orm import Session

from endurance_api.core.security import DEMO_IDS

EXPORT_URL = re.compile(
    r"(?:https|webcal)://connect\.garmin\.com/((?:app|modern)/calendar/export/[A-Za-z0-9_~.-]+)"
)
MAX_BYTES = 1024 * 1024
TIMEOUT = 12

# httpcore DEBUG traces can include a Location header containing the private URL.
# Filter only the calendar request's context, including concurrent requests in other tasks.
_private_transfer = ContextVar("garmin_calendar_transfer", default=False)


def _allow_trace(record: logging.LogRecord) -> bool:
    return not _private_transfer.get()


for _logger in ("httpcore.connection", "httpcore.http11", "httpcore.http2"):
    logging.getLogger(_logger).addFilter(_allow_trace)


@contextmanager
def _private_trace():
    token = _private_transfer.set(True)
    try:
        yield
    finally:
        _private_transfer.reset(token)


def normalize_url(value: str) -> str:
    match = EXPORT_URL.fullmatch(value)
    if not match or len(value) > 2048 or value.rsplit("/", 1)[1] in {".", ".."}:
        raise ValueError("Invalid Garmin calendar link")
    return "https://connect.garmin.com/" + match[1]


async def download(url: str, transport: httpx.AsyncBaseTransport | None) -> bytes:
    # Use the transport directly: Client.send logs the full request URL at INFO.
    request = httpx.Request("GET", normalize_url(url), headers={"Accept-Encoding": "identity"},
                            extensions={"timeout": httpx.Timeout(TIMEOUT).as_dict()})
    with _private_trace():
        return await _download(request, transport)


async def _download(request: httpx.Request, transport: httpx.AsyncBaseTransport | None) -> bytes:
    async with asyncio.timeout(TIMEOUT), transport or httpx.AsyncHTTPTransport() as connection:
        response = await connection.handle_async_request(request)
        try:
            if response.status_code != 200 or response.headers.get(
                "Content-Encoding", "identity"
            ).lower() != "identity":
                raise ValueError("Calendar unavailable")
            if int(response.headers.get("Content-Length", 0)) > MAX_BYTES:
                raise ValueError("Calendar too large")
            body = bytearray()
            async for chunk in response.aiter_bytes():
                if len(body) + len(chunk) > MAX_BYTES:
                    raise ValueError("Calendar too large")
                body.extend(chunk)
            return bytes(body)
        finally:
            await response.aclose()


def _day(value: str, params: dict[str, str], zone: ZoneInfo) -> date:
    if re.fullmatch(r"[0-9]{8}", value):
        return datetime.strptime(value, "%Y%m%d").date()
    if not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z?", value):
        raise ValueError("Invalid event date or time")
    stamp = datetime.strptime(value.removesuffix("Z"), "%Y%m%dT%H%M%S")
    source = ZoneInfo(params["TZID"]) if "TZID" in params else zone
    if value.endswith("Z"):
        source = UTC
    return stamp.replace(tzinfo=source).astimezone(zone).date()


def parse(body: bytes, today: date, zone: ZoneInfo) -> list[dict[str, str]]:
    # Unfold bytes first: a fold may split a multibyte UTF-8 character.
    if b"\x00" in body:
        raise ValueError("Invalid calendar text")
    lines = re.sub(rb"\r?\n[ \t]", b"", body).decode("utf-8-sig").strip().splitlines()
    if not lines or lines[0].upper() != "BEGIN:VCALENDAR" or lines[-1].upper() != "END:VCALENDAR":
        raise ValueError("Incomplete calendar")
    stack: list[str] = []
    fields: dict[str, str] = {}
    events: dict[tuple[str, str], dict[str, str]] = {}
    day: date | None = None
    for line in lines:
        prop, sep, value = line.partition(":")
        if not sep:
            if line:
                raise ValueError("Invalid calendar property")
            continue
        name, *parameters = prop.split(";")
        name = name.upper()
        if name == "BEGIN":
            stack.append(value.upper())
            if stack == ["VCALENDAR", "VEVENT"]:
                fields, day = {}, None
        elif name == "END":
            if not stack or stack[-1] != value.upper():
                raise ValueError("Incomplete calendar component")
            if stack == ["VCALENDAR", "VEVENT"]:
                title = fields.get("SUMMARY", "").strip()
                key = (fields.get("UID") or f"{day}:{title}", fields.get("RECURRENCE-ID", ""))
                if fields.get("STATUS", "").upper() == "CANCELLED":
                    events.pop(key, None)
                elif day is None:
                    raise ValueError("Missing event date")
                elif title and today <= day < today + timedelta(days=30):
                    events[key] = {"day": day.isoformat(), "title": title}
            stack.pop()
        elif stack == ["VCALENDAR", "VEVENT"]:
            if name == "DTSTART":
                params = dict(p.split("=", 1) for p in parameters if "=" in p)
                day = _day(value, {k.upper(): v.strip('"') for k, v in params.items()}, zone)
            elif name == "SUMMARY":
                fields[name] = re.sub(r"\\([nN,;\\])", lambda m: "\n" if m[1].lower() == "n"
                                      else m[1], value)
            elif name in {"UID", "STATUS", "RECURRENCE-ID"}:
                fields[name] = value
    if stack:
        raise ValueError("Incomplete calendar")
    return sorted(events.values(), key=lambda event: (event["day"], event["title"]))


class CalendarStatus(BaseModel):
    connected: bool = False
    count: int = 0
    updated_at: datetime | None = None
    failed: bool = False


def status(db: Session, actor: UUID) -> CalendarStatus:
    row = db.execute(text("""
        SELECT jsonb_array_length(events) AS count, updated_at, failed
        FROM garmin_calendars WHERE owner_id=:id
    """), {"id": actor}).mappings().first()
    return CalendarStatus(connected=True, **row) if row else CalendarStatus()


def refresh(db: Session, actor: UUID, key: str, transport: httpx.AsyncBaseTransport | None,
            *, due_only: bool = False) -> bool:
    condition = "AND next_sync <= now() FOR UPDATE SKIP LOCKED" if due_only else "FOR UPDATE"
    row = db.execute(text(f"""
        SELECT ciphertext, timezone FROM garmin_calendars WHERE owner_id=:id {condition}
    """), {"id": actor}).first()
    if row is None:
        return False
    events = None
    try:
        payload = Fernet(key).decrypt(bytes(row.ciphertext))
        prefix = b"calendar:" + actor.bytes
        if not payload.startswith(prefix):
            raise ValueError("Invalid stored calendar")
        url = payload[len(prefix):].decode("ascii")
        zone = ZoneInfo(row.timezone)
        content = asyncio.run(download(url, transport))
        events = json.dumps(parse(content, datetime.now(zone).date(), zone))
    except (httpx.HTTPError, TimeoutError, InvalidToken, ValueError, KeyError, OverflowError):
        pass  # Keep the last successful snapshot, never log provider URLs or error text.
    db.execute(text("""
        UPDATE garmin_calendars SET next_sync=now()+interval '6 hours',
            events=coalesce(CAST(:events AS jsonb), events), failed=:failed,
            updated_at=CASE WHEN :failed THEN updated_at ELSE now() END WHERE owner_id=:id
    """), {"id": actor, "events": events, "failed": events is None})
    return True


def refresh_due(db: Session, key: str, transport: httpx.AsyncBaseTransport | None,
                owner: UUID | None = None, *, limit: int = 20,
                should_stop: Callable[[], bool] | None = None) -> int:
    params: dict[str, object] = {"limit": limit}
    condition = "next_sync <= now()"
    if owner is not None:
        condition += " AND owner_id=:owner"
        params["owner"] = owner
    ids = db.scalars(text(f"""
        SELECT owner_id FROM garmin_calendars
        WHERE {condition}
        ORDER BY next_sync
        LIMIT :limit
    """), params).all()
    refreshed = 0
    for actor in ids:
        if should_stop is not None and should_stop():
            break
        if refresh(db, actor, key, transport, due_only=True):
            refreshed += 1
    return refreshed


def titles_by_day(db: Session, allowed: bool, actor: UUID, owner: UUID,
                  first: date, last: date, *,
                  local: Callable[[], Iterable[tuple[date, str | None]]]) -> dict[date, list[str]]:
    """Return only extra Garmin events, matching visible sessions once per day."""
    if not allowed or owner != actor or actor in DEMO_IDS:
        return {}
    row = db.execute(text("SELECT timezone, events FROM garmin_calendars WHERE owner_id=:id"),
                     {"id": actor}).first()
    titles: dict[date, list[str]] = defaultdict(list)
    if row:
        start = max(first, datetime.now(ZoneInfo(row.timezone)).date())
        for event in row.events:
            day = date.fromisoformat(event["day"])
            if start <= day <= last:
                titles[day].append(event["title"])
    if not titles:
        return {}

    def key(title: str) -> str:
        return " ".join(title.casefold().split())

    remaining = Counter((day, key(name)) for day, name in local() if name)
    extra: dict[date, list[str]] = defaultdict(list)
    for day, names in titles.items():
        for title in names:
            pair = (day, key(title))
            if remaining[pair]:
                remaining[pair] -= 1
            else:
                extra[day].append(title)
    return dict(extra)
