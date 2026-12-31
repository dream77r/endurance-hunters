"""Read own Garmin Personal API data on an explicitly single-athlete installation."""

import base64
import hashlib
import json
import re
import sys
import threading
import time
import zlib
from collections.abc import Callable
from datetime import UTC, date, datetime, timedelta
from io import BytesIO
from uuid import UUID
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile

import httpx
from pydantic import BaseModel, Field, FiniteFloat, ValidationError
from sqlalchemy.orm import Session

from endurance_api.integrations import garmin_files
from endurance_api.integrations.garmin_reports import HealthReports, retry_after_seconds
from endurance_api.integrations.open_wearables_sync import WorkoutReport
from endurance_api.services import ingestion

ORIGIN = "https://personal.connectapi.garmin.com"
TOKEN_PATH = "/personalapitoken-service/personal-api/personal-api-key/token"
TOKEN_TTL_SECONDS = 23 * 60 * 60.0
TOKEN_REFRESH_MARGIN_SECONDS = 60
TOKEN_CACHE_MAX = 128
MAX_FIT_BYTES = 32 * 1024 * 1024
TRANSIENT_STATUS_CODES = frozenset({502, 503, 504})
MAX_RETRIES = 2
RETRY_BASE_SECONDS = 0.5
_TOKEN_CACHE_LOCK = threading.Lock()


class GarminPaused(RuntimeError):
    """Another worker persisted a Garmin 429 pause while this sync was running."""

    def __init__(self, retry_after: int) -> None:
        super().__init__("Garmin rate limit pause is active")
        self.retry_after = retry_after


class GarminStopped(RuntimeError):
    """The API is shutting down and should not start another Garmin request."""


def _cache_key(key: str) -> str:
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def _token_ttl(token: str) -> float:
    """Cache Garmin's bearer token until near its JWT expiry; tokens live up to 24 hours."""
    try:
        parts = token.split(".")
        if len(parts) >= 2:
            payload = parts[1] + "=" * (-len(parts[1]) % 4)
            data = json.loads(base64.urlsafe_b64decode(payload.encode("ascii")))
            exp = data.get("exp") if isinstance(data, dict) else None
            if isinstance(exp, (int, float)) and not isinstance(exp, bool):
                remaining = float(exp) - time.time() - TOKEN_REFRESH_MARGIN_SECONDS
                return max(0.0, remaining)
    except (ValueError, TypeError):
        pass
    return TOKEN_TTL_SECONDS


def _bounded_body(reply: httpx.Response, limit: int) -> bytes:
    if reply.headers.get("Content-Encoding", "identity").lower() != "identity":
        raise ValueError("Unexpected Garmin content encoding")
    if int(reply.headers.get("Content-Length", "0")) > limit:
        raise ValueError("Garmin response too large")
    body = bytearray()
    for chunk in reply.iter_bytes():
        if len(body) + len(chunk) > limit:
            raise ValueError("Garmin response too large")
        body.extend(chunk)
    return bytes(body)


def _authorized_get(
    client: httpx.Client,
    key: str,
    token_cache: dict[str, tuple[str, float]] | None,
    pause_check: Callable[[], int | None] | None,
    stop_check: Callable[[], bool] | None,
    on_rate_limit: Callable[[int | None], None] | None,
    *,
    sleep_fn: Callable[[float], None] = time.sleep,
    download: bool = False,
) -> Callable[[str, dict], httpx.Response]:
    digest = _cache_key(key)

    def ensure_can_continue() -> None:
        if stop_check is not None and stop_check():
            raise GarminStopped()
        if pause_check is None:
            return
        remaining = pause_check()
        if remaining is not None and remaining > 0:
            raise GarminPaused(remaining)

    def send_with_retry(fn: Callable[[], httpx.Response]) -> httpx.Response:
        for attempt in range(MAX_RETRIES + 1):
            ensure_can_continue()
            try:
                reply = fn()
            except httpx.TransportError:
                if attempt >= MAX_RETRIES:
                    raise
                sleep_fn(RETRY_BASE_SECONDS * (2**attempt))
                continue
            if reply.status_code == 429 and on_rate_limit is not None:
                on_rate_limit(retry_after_seconds(reply))
            if reply.status_code in TRANSIENT_STATUS_CODES and attempt < MAX_RETRIES:
                sleep_fn(RETRY_BASE_SECONDS * (2**attempt))
                continue
            return reply
        raise AssertionError("unreachable")

    def exchange_token(force_refresh: bool = False, rejected: str | None = None) -> str:
        if token_cache is not None and not force_refresh:
            cached = token_cache.get(digest)
            if cached is not None and cached[1] > time.monotonic():
                return cached[0]
        with _TOKEN_CACHE_LOCK:
            if token_cache is not None:
                cached = token_cache.get(digest)
                if (
                    cached is not None
                    and cached[1] > time.monotonic()
                    and (not force_refresh or (rejected is not None and cached[0] != rejected))
                ):
                    return cached[0]
            auth = send_with_retry(
                lambda: client.post(
                    TOKEN_PATH, headers={"Authorization": "ApiKey " + key}, follow_redirects=False
                )
            )
            auth.raise_for_status()
            token = auth.text.strip().strip('"')
            if not re.fullmatch(r"[a-zA-Z0-9._~+/=-]+", token):
                raise ValueError("Invalid Garmin token response")
            if token_cache is not None:
                if len(token_cache) >= TOKEN_CACHE_MAX and digest not in token_cache:
                    token_cache.clear()
                token_cache[digest] = (token, time.monotonic() + _token_ttl(token))
            return token

    bearer = exchange_token()

    def get(path: str, params: dict) -> httpx.Response:
        nonlocal bearer

        def request() -> httpx.Response:
            headers = {"Authorization": "Bearer " + bearer}
            if not download:
                return client.get(path, params=params, headers=headers, follow_redirects=False)
            headers["Accept-Encoding"] = "identity"
            with client.stream("GET", path, headers=headers, follow_redirects=False) as reply:
                if reply.is_success:
                    body = _bounded_body(reply, MAX_FIT_BYTES)
                elif reply.status_code == 429:
                    # retry_after_seconds also supports Garmin's JSON error body.
                    try:
                        body = _bounded_body(reply, 64 * 1024)
                    except (ValueError, httpx.RequestError):
                        body = b""
                else:
                    return reply
                return httpx.Response(
                    reply.status_code,
                    request=reply.request,
                    headers={"Retry-After": reply.headers.get("Retry-After", "")},
                    content=body,
                )

        reply = send_with_retry(request)
        if reply.status_code == 401 and (download or token_cache is not None):
            rejected = bearer
            if token_cache is not None:
                with _TOKEN_CACHE_LOCK:
                    cached = token_cache.get(digest)
                    if cached is not None and cached[0] == rejected:
                        token_cache.pop(digest, None)
            bearer = exchange_token(force_refresh=True, rejected=rejected)
            reply = send_with_retry(request)
        return reply

    return get


def download_fit(
    client: httpx.Client,
    key: str,
    external_id: str,
    *,
    token_cache: dict[str, tuple[str, float]] | None = None,
    pause_check: Callable[[], int | None] | None = None,
    stop_check: Callable[[], bool] | None = None,
    on_rate_limit: Callable[[int | None], None] | None = None,
) -> bytes:
    """Return one bounded FIT payload for a decimal Garmin activity ID, without decoding it."""
    if not isinstance(external_id, str) or not re.fullmatch(r"[0-9]+", external_id):
        raise ValueError("Invalid Garmin activity ID")
    get = _authorized_get(
        client, key, token_cache, pause_check, stop_check, on_rate_limit, download=True
    )
    reply = get(f"/download-service/files/activity/{external_id}", {})
    reply.raise_for_status()
    data = reply.content
    if data.startswith(b"PK"):
        try:
            with ZipFile(BytesIO(data)) as archive:
                entries = archive.infolist()
                if len(entries) != 1:
                    raise ValueError("Expected a single Garmin FIT file")
                entry = entries[0]
                if (
                    not entry.filename.lower().endswith(".fit")
                    or entry.file_size > MAX_FIT_BYTES
                    or entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                    or entry.flag_bits & 1
                ):
                    raise ValueError("Invalid Garmin FIT entry")
                with archive.open(entry) as stream:
                    data = stream.read(MAX_FIT_BYTES + 1)
                if len(data) != entry.file_size:
                    raise ValueError("Invalid Garmin FIT size")
        except (BadZipFile, EOFError, RuntimeError, zlib.error, OSError) as exc:
            raise ValueError("Invalid Garmin FIT archive") from exc
    if not data or data[0] not in (12, 14) or len(data) < data[0] or data[8:12] != b".FIT":
        raise ValueError("Invalid Garmin FIT header")
    return data


def fetch(
    client: httpx.Client,
    key: str,
    oldest: date,
    newest: date,
    reports: HealthReports | None = None,
    *,
    token_cache: dict[str, tuple[str, float]] | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    activities_only: bool = False,
    include_activities: bool = True,
    pause_check: Callable[[], int | None] | None = None,
    stop_check: Callable[[], bool] | None = None,
    on_rate_limit: Callable[[int | None], None] | None = None,
) -> tuple[list, list, bool]:
    get = _authorized_get(
        client, key, token_cache, pause_check, stop_check, on_rate_limit, sleep_fn=sleep_fn
    )

    def read(path: str, params: dict):
        reply = get(path, params)
        if reply.status_code == 204:
            return None
        reply.raise_for_status()
        return reply.json()

    def base_read(kind: str, path: str, params: dict):
        try:
            return read(path, params)
        except httpx.HTTPStatusError as exc:
            if reports is None or exc.response.status_code not in (403, 404):
                raise
            reports.unavailable.append(kind)
            return None

    def load_activities() -> list:
        activities = []
        for start in range(0, 2000, 100):
            page = base_read(
                "activities",
                "/activitylist-service/activities/search/activities",
                {**dates, "start": start, "limit": 100},
            )
            if page is None:
                break
            if not isinstance(page, list) or len(page) > 100:
                raise ValueError("Invalid activity page")
            activities.extend(page)
            if len(page) < 100:
                break
        else:
            raise ValueError("Too many activities")
        return activities

    dates = {"startDate": oldest.isoformat(), "endDate": newest.isoformat()}
    if activities_only:
        return [], load_activities(), False
    sleep = base_read("sleep_summary", "/sleep-service/sleep/dailySleepSummariesByDate", dates)
    if sleep is not None and not isinstance(sleep, list):
        raise ValueError("Invalid sleep response")
    if reports is not None:
        reports.keep("sleep_summary", sleep)
    wellness = list(sleep or [])
    for offset in range((newest - oldest).days + 1):
        day = (oldest + timedelta(days=offset)).isoformat()
        daily = base_read("daily", "/usersummary-service/usersummary/daily", {"calendarDate": day})
        if daily and daily.get("calendarDate") == day:
            wellness.append(daily)
            if reports is not None:
                reports.keep("daily", daily)
    activities = load_activities() if include_activities else []
    hrv_unavailable = False
    try:
        summary = read(f"/hrv-service/hrv/daily/{oldest}/{newest}", {})
        if summary is not None:
            nights = summary.get("hrvSummaries") if isinstance(summary, dict) else None
            if not isinstance(nights, list):
                raise ValueError("Invalid HRV response")
            if reports is not None:
                reports.keep("hrv_summary", nights)
            for night in nights:
                if (
                    isinstance(night, dict)
                    and isinstance(day := night.get("calendarDate"), str)
                    and oldest.isoformat() <= day <= newest.isoformat()
                ):
                    wellness.append(
                        {"calendarDate": day, "lastNightAvg": night.get("lastNightAvg")}
                    )
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code == 401:
            raise
        if exc.response.status_code == 429:
            if reports is None:
                raise
            reports.note_rate_limit(exc.response)
        hrv_unavailable = True
    except (httpx.RequestError, ValueError):
        hrv_unavailable = True
    if reports is not None:
        reports.collect(oldest, read)
        weights = reports.data.get("weight")
    else:
        weights = _read_weights(read, oldest, newest, prefer_range=False)
    wellness.extend(garmin_files.extract_weight_rows(weights, oldest, newest))
    return wellness, activities, hrv_unavailable


def _read_weights(
    read: Callable[[str, dict], object],
    oldest: date,
    newest: date,
    *,
    prefer_range: bool,
) -> object:
    paths = (
        (
            f"/weight-service/weight/range/{oldest}/{newest}",
            f"/weight-service/weight/all/{oldest}/{newest}",
        )
        if prefer_range
        else (
            f"/weight-service/weight/all/{oldest}/{newest}",
            f"/weight-service/weight/range/{oldest}/{newest}",
        )
    )
    for index, path in enumerate(paths):
        try:
            return read(path, {})
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code in (401, 429):
                raise
            if exc.response.status_code in (400, 404) and index == 0:
                continue
            return None
        except (httpx.RequestError, ValueError):
            return None
    return None


def fetch_weights(
    client: httpx.Client,
    key: str,
    oldest: date,
    newest: date,
    *,
    token_cache: dict[str, tuple[str, float]] | None = None,
    sleep_fn: Callable[[float], None] = time.sleep,
    pause_check: Callable[[], int | None] | None = None,
    stop_check: Callable[[], bool] | None = None,
    on_rate_limit: Callable[[int | None], None] | None = None,
) -> list[dict[str, object]]:
    """Fetch only weight measurements over [oldest, newest], chunked by 30 days."""
    if oldest > newest:
        return []
    get = _authorized_get(
        client, key, token_cache, pause_check, stop_check, on_rate_limit, sleep_fn=sleep_fn
    )

    def read(path: str, params: dict) -> object:
        reply = get(path, params)
        if reply.status_code == 204:
            return None
        reply.raise_for_status()
        return reply.json()

    rows: list[dict[str, object]] = []
    cursor = oldest
    while cursor <= newest:
        chunk_end = min(newest, cursor + timedelta(days=29))
        payload = _read_weights(read, cursor, chunk_end, prefer_range=True)
        rows.extend(garmin_files.extract_weight_rows(payload, cursor, chunk_end))
        cursor = chunk_end + timedelta(days=1)
    return rows


class ActivityType(BaseModel):
    typeKey: str


class Activity(BaseModel):
    activityId: int = Field(gt=0)
    activityName: str | None = None
    startTimeGMT: datetime
    duration: FiniteFloat = Field(gt=0)
    movingDuration: FiniteFloat | None = Field(default=None, ge=0)
    distance: FiniteFloat | None = Field(default=None, ge=0)
    activityType: ActivityType


_METRICS = (
    "avgPower",
    "normPower",
    "trainingStressScore",
    "intensityFactor",
    "activityTrainingLoad",
    "averageHR",
    "maxHR",
    "averageSpeed",
    "maxSpeed",
    "elevationGain",
    "elevationLoss",
    "calories",
    "averageRunningCadenceInStepsPerMinute",
    "averageBikingCadenceInRevPerMinute",
    "averageSwimCadenceInStrokesPerMinute",
    "aerobicTrainingEffect",
    "anaerobicTrainingEffect",
    "vO2MaxValue",
    "avgVerticalOscillation",
    "avgGroundContactTime",
    "avgStrideLength",
)


def import_activities(db: Session, actor: UUID, rows: list) -> WorkoutReport:
    counts = WorkoutReport()
    activity_ids: list[UUID] = []
    for row in rows:
        try:
            activity = Activity.model_validate(row)
        except ValidationError:
            counts.skipped += 1
            continue
        start = activity.startTimeGMT
        key = activity.activityType.typeKey.lower()
        disciplines = {"running": "run", "cycling": "bike", "biking": "bike", "swimming": "swim"}
        sport = disciplines.get(key.split("_")[-1], ingestion.normalize_sport(key))
        stored, added = ingestion.record_external_activity(
            db,
            actor,
            sport=sport,
            start_at=start.astimezone(UTC) if start.tzinfo else start.replace(tzinfo=UTC),
            duration_sec=activity.duration,
            distance_m=activity.distance,
            moving_time_sec=activity.movingDuration,
            name=activity.activityName,
            source="garmin_personal",
            external_id=str(activity.activityId),
            provider_athlete=None,
            attribution="Garmin Connect",
            private=True,
        )
        metrics = {
            key: value
            for key in _METRICS
            if isinstance(row, dict)
            and isinstance(value := row.get(key), (int, float))
            and not isinstance(value, bool)
            and 0 <= value <= sys.float_info.max
        }
        if metrics:
            stored.garmin_metrics = {**(stored.garmin_metrics or {}), **metrics}
        activity_ids.append(stored.id)
        if added and stored.merged_into_id is None:
            counts.imported += 1
        else:
            counts.existing += 1
    if activity_ids:
        from endurance_api.services import achievements_engine
        achievements_engine.evaluate_ingestion(db, actor, activity_ids=activity_ids)
    return counts
