"""Read a single linked user's wellness history from the Open Wearables v1 API."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from uuid import UUID

import httpx
from pydantic import AwareDatetime, BaseModel, Field, FiniteFloat, ValidationError
from sqlalchemy.orm import Session

from endurance_api.integrations.open_wearables_adapter import ImportPayload, SourceIn
from endurance_api.services import ingestion


# The adapter validates native source attribution and units before persistence.
def _pages(
    client: httpx.Client,
    path: str,
    filters: Mapping[str, str | list[str]],
    *,
    offset_paging: bool = False,
) -> list:
    rows: list = []
    params = httpx.QueryParams(filters).set("limit", 100)
    seen: set[str] = set()
    for _ in range(100):
        response = client.get(path, params=params)
        response.raise_for_status()
        page = response.json()
        if not isinstance(page, dict):
            raise ValueError("Invalid page")
        data, pagination = page.get("data"), page.get("pagination")
        if not isinstance(data, list) or not isinstance(pagination, dict) or len(data) > 100:
            raise ValueError("Invalid page")
        if not isinstance(pagination.get("has_more"), bool):
            raise ValueError("Missing page boundary")
        rows.extend(data)
        if not pagination["has_more"]:
            return rows
        if not data:
            raise ValueError("Empty non-final page")
        if offset_paging:
            params = params.set("offset", len(rows))
        else:
            cursor = pagination.get("next_cursor")
            if not isinstance(cursor, str) or not cursor or cursor in seen:
                raise ValueError("Invalid cursor")
            params = params.set("cursor", cursor)
            seen.add(cursor)
    raise ValueError("Too many pages for this date range")


def fetch(client: httpx.Client, remote: UUID, oldest: str, newest: str) -> ImportPayload:
    root = f"api/v1/users/{remote}/"
    dates = {"start_date": oldest, "end_date": newest}
    return ImportPayload.model_validate(
        {
            "sleep": _pages(client, root + "summaries/sleep", dates),
            "recovery": _pages(client, root + "summaries/recovery", dates),
            "health_scores": _pages(
                client,
                root + "health-scores",
                {**dates, "category": "stress"},
                offset_paging=True,
            ),
            "timeseries": _pages(
                client,
                root + "timeseries",
                {
                    "start_time": oldest,
                    "end_time": newest,
                    "resolution": "1day",
                    "types": [
                        "steps", "resting_heart_rate", "garmin_stress_level",
                        "weight", "oxygen_saturation", "respiratory_rate",
                    ],
                },
            ),
        }
    )


class WorkoutIn(BaseModel):
    id: UUID
    type: str
    source: SourceIn
    start_time: AwareDatetime
    end_time: AwareDatetime
    name: str | None = None
    distance_meters: FiniteFloat | None = Field(None, ge=0)
    moving_time_seconds: int | None = Field(None, ge=0)


@dataclass
class WorkoutReport:
    imported: int = 0
    existing: int = 0
    skipped: int = 0


def fetch_workouts(client: httpx.Client, remote: UUID, oldest: str, newest: str) -> list:
    return _pages(
        client,
        f"api/v1/users/{remote}/events/workouts",
        {
            "start_date": oldest,
            "end_date": newest,
            "source_selection": "per_session",
        },
    )


def ingest_workouts(db: Session, actor: UUID, remote: UUID, rows: list) -> WorkoutReport:
    report = WorkoutReport()
    activity_ids: list[UUID] = []
    sports = {"cycling": "bike", "running": "run", "swimming": "swim"}
    for row in rows:
        try:
            item = WorkoutIn.model_validate(row)
        except ValidationError:
            report.skipped += 1
            continue
        elapsed = (item.end_time - item.start_time).total_seconds()
        if elapsed <= 0 or (item.moving_time_seconds or 0) > elapsed:
            report.skipped += 1
            continue
        activity, added = ingestion.record_external_activity(
            db,
            actor,
            sport=sports.get(item.type.lower(), ingestion.normalize_sport(item.type)),
            start_at=item.start_time,
            duration_sec=elapsed,
            moving_time_sec=item.moving_time_seconds,
            distance_m=item.distance_meters,
            name=item.name,
            source="open_wearables",
            external_id=f"{remote}/{item.id}",
            provider_athlete=str(remote),
            attribution=f"Open Wearables · {item.source.provider}",
            private=True,
        )
        activity_ids.append(activity.id)
        if added and activity.merged_into_id is None:
            report.imported += 1
        else:
            report.existing += 1
    if activity_ids:
        from endurance_api.services import achievements_engine
        achievements_engine.evaluate_ingestion(db, actor, activity_ids=activity_ids)
    return report
