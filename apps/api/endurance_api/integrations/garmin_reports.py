"""Daily reports from Garmin Personal API. An unavailable section does not erase history."""

import json
import math
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date
from email.utils import parsedate_to_datetime
from uuid import UUID

import httpx
from sqlalchemy import text
from sqlalchemy.orm import Session

MAX_RETRY_SECONDS = 10 * 365 * 24 * 60 * 60


def _bounded_retry(value: object) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return min(value, MAX_RETRY_SECONDS) if value >= 0 else None
    if isinstance(value, float):
        if not math.isfinite(value) or value < 0:
            return None
        return min(math.ceil(value), MAX_RETRY_SECONDS)
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        if text.isdigit():
            if len(text) > 13:
                return MAX_RETRY_SECONDS
            return min(int(text), MAX_RETRY_SECONDS)
        try:
            number = float(text)
        except (OverflowError, ValueError):
            return None
        if not math.isfinite(number) or number < 0:
            return None
        return min(math.ceil(number), MAX_RETRY_SECONDS)
    return None


def retry_after_seconds(response: httpx.Response, *, now: float | None = None) -> int | None:
    """Return Garmin's delay from Retry-After (seconds or HTTP-date) or its JSON 429 body."""
    now_ts = time.time() if now is None else now
    header = response.headers.get("Retry-After")
    if header:
        value = header.strip()
        if value.isdigit():
            return _bounded_retry(value)
        try:
            when = parsedate_to_datetime(value)
            if when.tzinfo is None:
                when = when.replace(tzinfo=UTC)
            seconds = max(0, math.ceil(when.timestamp() - now_ts))
            return min(seconds, MAX_RETRY_SECONDS)
        except (TypeError, ValueError, OverflowError):
            pass
    try:
        body = response.json()
    except ValueError:
        body = None
    if isinstance(body, dict) and "retryInSeconds" in body:
        return _bounded_retry(body["retryInSeconds"])
    return None


@dataclass
class HealthReports:
    data: dict = field(default_factory=dict)
    unavailable: list[str] = field(default_factory=list)
    rate_limited: bool = False
    retry_after: int | None = None

    def keep(self, kind: str, value: object) -> None:
        if isinstance(value, (list, dict)) and value:
            self.data[kind] = value

    def note_rate_limit(self, response: httpx.Response) -> None:
        self.rate_limited = True
        delay = retry_after_seconds(response)
        if delay is not None and (self.retry_after is None or delay > self.retry_after):
            self.retry_after = delay

    def collect(self, day: date, read: Callable) -> None:
        dates = {"startDate": str(day), "endDate": str(day)}
        for kind, path, params in [
            ("heart_rate", "/wellness-service/wellness/dailyHeartRate", {"date": str(day)}),
            ("sleep", "/sleep-service/sleep/dailySleep", {"date": str(day)}),
            ("hrv", f"/hrv-service/hrv/{day}", {}),
            ("body_battery", "/wellness-service/wellness/bodyBattery/reports/daily", dates),
            ("spo2", f"/wellness-service/wellness/daily/spo2acclimation/{day}", {}),
            ("stress", f"/usersummary-service/stats/stress/daily/{day}/{day}", {}),
            ("steps", f"/usersummary-service/stats/steps/daily/{day}/{day}", {}),
            ("hydration", f"/usersummary-service/stats/hydration/daily/{day}/{day}", {}),
            ("weight", f"/weight-service/weight/all/{day}/{day}", {}),
            ("vo2max", f"/metrics-service/metrics/maxmet/daily/{day}/{day}", {}),
            ("fitness_age", f"/fitnessage-service/fitnessage/v2/{day}", {"fullHistoryScan": False}),
            ("nutrition", f"/nutrition-service/food/logs/{day}", {"includeMedia": False}),
            ("cycle", f"/periodichealth-service/menstrualcycle/dayview/{day}", {}),
            ("cycle_summary", f"/periodichealth-service/menstrualcycle/summary/{day}", {}),
            ("movement", f"/wellnessactivity-service/activity/summary/range/{day}/{day}", {}),
            ("weight_goal", f"/goal-service/goal/user/effective/weightgoal/{day}/{day}", {}),
        ]:
            if self.rate_limited:
                break
            try:
                self.keep(kind, read(path, params))
            except httpx.HTTPStatusError as exc:
                status = exc.response.status_code
                if status == 401:
                    raise
                if status == 429:
                    self.note_rate_limit(exc.response)
                elif kind == "weight" and status in (400, 404):
                    try:
                        self.keep(kind, read(f"/weight-service/weight/range/{day}/{day}", {}))
                    except httpx.HTTPStatusError as fallback_exc:
                        if fallback_exc.response.status_code == 401:
                            raise
                        if fallback_exc.response.status_code == 429:
                            self.note_rate_limit(fallback_exc.response)
                        elif fallback_exc.response.status_code != 404:
                            self.unavailable.append(kind)
                    except (httpx.RequestError, ValueError):
                        self.unavailable.append(kind)
                elif status != 404:
                    self.unavailable.append(kind)
            except (httpx.RequestError, ValueError):
                self.unavailable.append(kind)

    def store(self, db: Session, actor: UUID, day: date) -> None:
        for kind, payload in self.data.items():
            db.execute(text("""
                INSERT INTO garmin_health_reports (owner_id, day, kind, payload)
                VALUES (:actor,:day,:kind,CAST(:payload AS jsonb))
                ON CONFLICT (owner_id, day, kind) DO UPDATE SET payload=EXCLUDED.payload
                WHERE garmin_health_reports.payload IS DISTINCT FROM EXCLUDED.payload
            """), {"actor": actor, "day": day, "kind": kind, "payload": json.dumps(payload)})
