"""Direct Garmin Connect session client for uploading and scheduling workouts.

Uses garminconnect's saved OAuth/DI token format
(``~/.garminconnect/garmin_tokens.json`` or ``~/.garminconnect_base64``).
Here we consume that token format and call Garmin Connect's private
workout-service API without adding a proprietary FIT SDK.
"""

from __future__ import annotations

import base64
import json
import time
from datetime import date, timedelta
from typing import Any
from uuid import UUID

import httpx
from cryptography.fernet import Fernet

from endurance_api.integrations import garmin_files

API_ORIGIN = "https://connectapi.garmin.com"
AUTH_ORIGIN = "https://diauth.garmin.com"
TOKEN_PATH = "/di-oauth2-service/oauth/token"
TIMEOUT = 20
AUTH_TIMEOUT = 30
MAX_TOKEN_CHARS = 65536

NATIVE_HEADERS = {
    "User-Agent": "GCM-Android-5.23",
    "X-Garmin-User-Agent": (
        "com.garmin.android.apps.connectmobile/5.23; ; "
        "Google/sdk_gphone64_arm64/google; Android/33; Dalvik/2.1.0"
    ),
    "X-Garmin-Paired-App-Version": "10861",
    "X-Garmin-Client-Platform": "Android",
    "X-App-Ver": "10861",
    "X-Lang": "en",
    "X-GCExperience": "GC5",
    "Accept-Language": "en-US,en;q=0.9",
}

_TOKEN_FIELDS = ("di_token", "di_refresh_token", "di_client_id")
_SEAL_PREFIX = b"garmin-connect:"


class GarminConnectError(RuntimeError):
    """Garmin Connect request failed."""


class GarminConnectAuthError(GarminConnectError):
    """Stored Garmin Connect token is missing, expired or rejected."""


class GarminConnectRateLimit(GarminConnectError):
    """Garmin Connect rate limited the request."""


def parse_token(value: str) -> str:
    """Accept the token JSON or its base64 file and return canonical JSON."""
    raw = value.strip()
    if not raw or len(raw) > MAX_TOKEN_CHARS:
        raise ValueError("Invalid Garmin Connect token")
    if not raw.startswith("{"):
        compact = "".join(raw.split())
        try:
            raw = base64.b64decode(compact, validate=True).decode("utf-8")
        except (ValueError, UnicodeDecodeError):
            raise ValueError("Invalid Garmin Connect token") from None
    try:
        data = json.loads(raw)
    except (ValueError, TypeError):
        raise ValueError("Invalid Garmin Connect token") from None
    if not isinstance(data, dict):
        raise ValueError("Invalid Garmin Connect token")
    result: dict[str, str] = {}
    for field in _TOKEN_FIELDS:
        item = data.get(field)
        if not isinstance(item, str) or not item.strip() or len(item) > 16384:
            raise ValueError("Invalid Garmin Connect token")
        result[field] = item.strip()
    return json.dumps(result, separators=(",", ":"), sort_keys=True)


def seal_token(vault_key: str, owner: UUID, token_json: str) -> bytes:
    """Encrypt a Garmin Connect token bound to one athlete UUID."""
    return Fernet(vault_key).encrypt(_SEAL_PREFIX + owner.bytes + token_json.encode("utf-8"))


def open_token(vault_key: str, owner: UUID, ciphertext: bytes) -> str:
    """Decrypt and validate one athlete's Garmin Connect token."""
    payload = Fernet(vault_key).decrypt(bytes(ciphertext))
    prefix = _SEAL_PREFIX + owner.bytes
    if not payload.startswith(prefix):
        raise ValueError("Invalid stored Garmin Connect token")
    return parse_token(payload[len(prefix):].decode("utf-8"))


def _jwt_client_id(token: str) -> str | None:
    try:
        parts = token.split(".")
        if len(parts) < 2:
            return None
        payload = parts[1] + "=" * (-len(parts[1]) % 4)
        data = json.loads(base64.urlsafe_b64decode(payload.encode()).decode())
        value = data.get("client_id")
        return str(value) if value else None
    except Exception:
        return None


def _token_expires_soon(token: str) -> bool:
    try:
        parts = token.split(".")
        if len(parts) < 2:
            return False
        payload = parts[1] + "=" * (-len(parts[1]) % 4)
        data = json.loads(base64.urlsafe_b64decode(payload.encode()).decode())
        exp = data.get("exp")
        return bool(exp and time.time() > int(exp) - 900)
    except Exception:
        return False


class GarminConnectClient:
    """Minimal client for Garmin Connect's private connectapi endpoints."""

    def __init__(
        self,
        token_json: str,
        *,
        transport: httpx.BaseTransport | None = None,
    ) -> None:
        data = json.loads(parse_token(token_json))
        self.di_token: str = data["di_token"]
        self.di_refresh_token: str = data["di_refresh_token"]
        self.di_client_id: str = data["di_client_id"]
        self._transport = transport

    def dumps(self) -> str:
        return json.dumps(
            {
                "di_token": self.di_token,
                "di_refresh_token": self.di_refresh_token,
                "di_client_id": self.di_client_id,
            },
            separators=(",", ":"),
            sort_keys=True,
        )

    def __enter__(self) -> GarminConnectClient:
        return self

    def __exit__(self, *_args: object) -> None:
        return None

    def _headers(self) -> dict[str, str]:
        return {
            **NATIVE_HEADERS,
            "Authorization": "Bearer " + self.di_token,
            "Accept": "application/json",
        }

    def _refresh(self) -> None:
        if not self.di_refresh_token or not self.di_client_id:
            raise GarminConnectAuthError("Reconnect Garmin Connect")
        basic = base64.b64encode(f"{self.di_client_id}:".encode()).decode()
        headers = {
            **NATIVE_HEADERS,
            "Authorization": "Basic " + basic,
            "Accept": "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            "Cache-Control": "no-cache",
        }
        with httpx.Client(
            timeout=AUTH_TIMEOUT,
            transport=self._transport,
        ) as client:
            response = client.post(
                AUTH_ORIGIN + TOKEN_PATH,
                headers=headers,
                data={
                    "grant_type": "refresh_token",
                    "client_id": self.di_client_id,
                    "refresh_token": self.di_refresh_token,
                },
            )
        if response.status_code == 429:
            raise GarminConnectRateLimit("Garmin Connect rate limit")
        if response.status_code in (400, 401, 403):
            raise GarminConnectAuthError("Reconnect Garmin Connect")
        if response.status_code >= 400:
            raise GarminConnectError("Garmin Connect token refresh failed")
        try:
            payload = response.json()
            token = payload["access_token"]
            if not isinstance(token, str) or not token:
                raise ValueError
            self.di_token = token
            refresh = payload.get("refresh_token")
            if isinstance(refresh, str) and refresh:
                self.di_refresh_token = refresh
            self.di_client_id = _jwt_client_id(token) or self.di_client_id
        except (ValueError, KeyError, TypeError):
            raise GarminConnectAuthError("Reconnect Garmin Connect") from None

    def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: dict[str, Any] | None = None,
    ) -> Any:
        if _token_expires_soon(self.di_token):
            self._refresh()
        with httpx.Client(timeout=TIMEOUT, transport=self._transport) as client:
            response = client.request(
                method,
                API_ORIGIN + "/" + path.lstrip("/"),
                headers=self._headers(),
                json=json_body,
            )
            if response.status_code == 401:
                self._refresh()
                response = client.request(
                    method,
                    API_ORIGIN + "/" + path.lstrip("/"),
                    headers=self._headers(),
                    json=json_body,
                )
        if response.status_code == 204:
            return {}
        if response.status_code == 429:
            raise GarminConnectRateLimit("Garmin Connect rate limit")
        if response.status_code in (401, 403):
            raise GarminConnectAuthError("Reconnect Garmin Connect")
        if response.status_code >= 400:
            raise GarminConnectError("Garmin Connect request failed")
        if not response.content:
            return {}
        try:
            return response.json()
        except ValueError:
            return {}

    def validate(self) -> dict[str, Any]:
        payload = self._request("GET", "userprofile-service/socialProfile")
        if not isinstance(payload, dict):
            raise GarminConnectAuthError("Reconnect Garmin Connect")
        return payload

    def upload_workout(self, workout: dict[str, Any]) -> dict[str, Any]:
        payload = self._request(
            "POST", "workout-service/workout", json_body=workout
        )
        if not isinstance(payload, dict) or not isinstance(payload.get("workoutId"), int):
            raise GarminConnectError("Garmin Connect did not return a workout id")
        return payload

    def schedule_workout(self, workout_id: int, day: date) -> dict[str, Any]:
        payload = self._request(
            "POST",
            f"workout-service/schedule/{int(workout_id)}",
            json_body={"date": day.isoformat()},
        )
        return payload if isinstance(payload, dict) else {}

    def unschedule_workout(self, scheduled_workout_id: int) -> None:
        self._request("DELETE", f"workout-service/schedule/{int(scheduled_workout_id)}")

    def delete_workout(self, workout_id: int) -> None:
        self._request("DELETE", f"workout-service/workout/{int(workout_id)}")

    def daily_weights(self, day: date) -> list[float]:
        """Return the selected local day's scale readings in kg, without profile data."""
        payload = self._request(
            "GET", f"weight-service/weight/dayview/{day.isoformat()}?includeAll=true"
        )
        rows = payload.get("dateWeightList") if isinstance(payload, dict) else None
        if not isinstance(rows, list):
            raise GarminConnectError("Invalid Garmin weight response")
        weights: list[float] = []
        for row in rows:
            grams = row.get("weight") if isinstance(row, dict) else None
            if isinstance(grams, int | float) and 1000 <= grams <= 700000:
                weights.append(grams / 1000)
        return weights

    def weight_range(self, oldest: date, newest: date) -> list[dict[str, object]]:
        """Return dated scale readings in kg across [oldest, newest], chunked by 90 days."""
        if oldest > newest:
            return []
        rows: list[dict[str, object]] = []
        cursor = oldest
        while cursor <= newest:
            chunk_end = min(newest, cursor + timedelta(days=89))
            payload = self._request(
                "GET",
                f"weight-service/weight/range/{cursor.isoformat()}/{chunk_end.isoformat()}"
                "?includeAll=true",
            )
            if payload and not isinstance(payload, (dict, list)):
                raise GarminConnectError("Invalid Garmin weight response")
            rows.extend(garmin_files.extract_weight_rows(payload, cursor, chunk_end))
            cursor = chunk_end + timedelta(days=1)
        return rows

    def scheduled_workouts(self, day: date) -> list[dict[str, Any]]:
        query = {
            "query": (
                "query{workoutScheduleSummariesScalar("
                f'startDate:"{day.isoformat()}", endDate:"{day.isoformat()}")}}'
            )
        }
        payload = self._request(
            "POST", "graphql-gateway/graphql", json_body=query
        )
        entries = (
            ((payload.get("data") or {}).get("workoutScheduleSummariesScalar") or [])
            if isinstance(payload, dict)
            else []
        )
        if not isinstance(entries, list):
            raise GarminConnectError("Garmin Connect returned an invalid schedule")
        return [entry for entry in entries if isinstance(entry, dict)]

    def workout_details(self, identifier: int | str) -> dict[str, Any]:
        key = str(identifier).strip()
        if not key:
            raise GarminConnectError("Missing Garmin workout id")
        if "-" in key:
            path = f"workout-service/fbt-adaptive/{key}"
        elif key.isdigit():
            path = f"workout-service/workout/{int(key)}"
        else:
            raise GarminConnectError("Invalid Garmin workout id")
        payload = self._request("GET", path)
        if not isinstance(payload, dict):
            raise GarminConnectError("Garmin Connect returned invalid workout details")
        return payload

    def scheduled_workout_ids(self, day: date, workout_id: int) -> list[int]:
        query = {
            "query": (
                "query{workoutScheduleSummariesScalar("
                f'startDate:"{day.isoformat()}", endDate:"{day.isoformat()}")}}'
            )
        }
        payload = self._request(
            "POST", "graphql-gateway/graphql", json_body=query
        )
        entries = (
            ((payload.get("data") or {}).get("workoutScheduleSummariesScalar") or [])
            if isinstance(payload, dict)
            else []
        )
        result: list[int] = []
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            scheduled = entry.get("scheduledWorkoutId")
            if scheduled is None:
                scheduled = entry.get("workoutScheduleId")
            if entry.get("workoutId") == workout_id and type(scheduled) is int:
                result.append(scheduled)
        return result
