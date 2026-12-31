"""Read-only Endurance Hunters helpers for a single trusted self-host. Python 3.13."""

import json
import re
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import date, datetime, tzinfo
from http.client import HTTPException, HTTPSConnection

_PAGE = 20
_LIMIT = 1_048_576
_STATUS = ("demo_enabled", "email_registration_enabled", "telegram_enabled", "passkey_enabled")


class ReadError(Exception):
    """The read failed. Server data, credentials and underlying errors are omitted."""


@dataclass
class Sport:
    sessions: int = 0
    distance_m: float | None = None
    duration_sec: float | None = None
    distances: int = 0
    durations: int = 0

    def add(self, row: dict) -> None:
        """Sum known values only and retain their individual coverage counts."""
        self.sessions += 1
        if _valid_number(row.get("duration_sec")):
            self.duration_sec = (self.duration_sec or 0) + row["duration_sec"]
            self.durations += 1
        if _valid_number(row.get("distance_m")):
            self.distance_m = (self.distance_m or 0) + row["distance_m"]
            self.distances += 1


def _valid_number(value: object) -> bool:
    return type(value) in (int, float) and 0 <= value <= 1e15


@dataclass
class Week:
    sports: dict[str, Sport]
    covered: bool
    undated: int

    def remaining_minutes(self, target: float) -> float | None:
        """Return the signed gap to a manual goal, or None for incomplete data."""
        if not _valid_number(target):
            raise ValueError("Expected a non-negative minute target")
        if not self.covered or self.undated or not self.sports:
            return None
        total = 0.0
        for sport in self.sports.values():
            if sport.durations != sport.sessions or sport.duration_sec is None:
                return None
            total += sport.duration_sec
        return target - total / 60


def _check_week(monday: date, zone: tzinfo) -> None:
    if type(monday) is not date or monday.weekday() or not isinstance(zone, tzinfo):
        raise ValueError("Expected a Monday date and an explicit timezone")


def _date(row: dict, zone: tzinfo) -> date | None:
    try:
        moment = datetime.fromisoformat(row["start_at"])
        if moment.tzinfo is not None:
            return moment.astimezone(zone).date()
    except (KeyError, TypeError, ValueError, OverflowError):
        pass
    return None


def summarize(rows: Iterable[dict], monday: date, *, zone: tzinfo, covered: bool = True) -> Week:
    """Aggregate a supplied log by local start date. Pass covered=False for extracts."""
    _check_week(monday, zone)
    result = Week({}, covered, 0)
    seen: set[str] = set()
    for row in rows:
        if not isinstance(row, dict):
            raise ReadError("Unexpected activity")
        identifier = row.get("id")
        if isinstance(identifier, str) and identifier:
            if identifier in seen:
                continue
            seen.add(identifier)
        day = _date(row, zone)
        if day is None:
            result.undated += 1
        elif 0 <= (day - monday).days < 7:
            sport = row.get("sport")
            if not isinstance(sport, str) or not re.fullmatch("[a-zA-Z0-9_-]{1,48}", sport):
                sport = "other"
            result.sports.setdefault(sport, Sport()).add(row)
    return result


@dataclass(frozen=True, slots=True, init=False)
class Client:
    """Only HTTPS. No session, cookies, environment proxy, redirects or token storage."""

    _host: str
    _port: int

    def __init__(self, origin: str):
        match = re.fullmatch(r"https://([A-Za-z0-9.-]{1,253})(?::([0-9]{1,5}))?/?", origin)
        if not match or any(
            not re.fullmatch("[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?", part)
            for part in match[1].split(".")
        ):
            raise ValueError("Expected an HTTPS origin with a DNS name or IPv4 address")
        port = int(match[2] or 443)
        if not 1 <= port <= 65535:
            raise ValueError("Invalid HTTPS port")
        object.__setattr__(self, "_host", match[1])
        object.__setattr__(self, "_port", port)

    def _read(self, offset: int | None = None, token: str | None = None) -> dict:
        headers = {"Accept": "application/json"}
        path = "/api/v1/public/status"
        if offset is not None:
            path = f"/api/v1/ai/context/history?limit={_PAGE}&offset={offset}"
            headers["Authorization"] = f"Bearer {token}"
        try:
            conn = HTTPSConnection(self._host, self._port, timeout=10)
            try:
                conn.set_debuglevel(0)
                conn.request("GET", path, headers=headers)
                response = conn.getresponse()
                if response.status != 200:
                    raise ReadError(f"Server refused read (HTTP {response.status})")
                raw = response.read(_LIMIT + 1)
            finally:
                conn.close()
            if len(raw) <= _LIMIT:
                body = json.loads(raw)
                if isinstance(body, dict):
                    return body
        except (HTTPException, OSError, ValueError, RecursionError, OverflowError):
            pass
        raise ReadError("Transport failure or invalid response")

    def status(self) -> dict[str, bool]:
        """Public capability flags. This endpoint receives no Authorization header."""
        data = self._read()
        if not all(isinstance(data.get(key), bool) for key in _STATUS):
            raise ReadError("Unexpected status response")
        return {key: data[key] for key in _STATUS}

    def week(self, monday: date, *, zone: tzinfo, token: str) -> Week:
        """Read up to 60 recent sessions using a dedicated read:activities PAT."""
        _check_week(monday, zone)
        if not isinstance(token, str) or not re.fullmatch(
            r"eh_pat_[0-9a-f]{8}_[A-Za-z0-9_-]{43}", token
        ):
            raise ValueError("Expected a personal access token")
        rows: dict[str, dict] = {}
        covered = False
        for offset in range(0, 3 * _PAGE, _PAGE):
            page = self._read(offset, token).get("activities")
            if not isinstance(page, list) or len(page) > _PAGE:
                raise ReadError("Unexpected history response")
            before = len(rows)
            for row in page:
                if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not row["id"]:
                    raise ReadError("Unexpected activity")
                rows.setdefault(row["id"], row)
            if page and len(rows) == before:
                break
            if len(page) < _PAGE or any(
                day < monday for row in page if (day := _date(row, zone)) is not None
            ):
                covered = True
                break
        return summarize(rows.values(), monday, zone=zone, covered=covered)
