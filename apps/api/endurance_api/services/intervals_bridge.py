"""Import activities from the official Intervals.icu API.

The host is fixed: the API key is never sent to an address taken from input.
Only the athlete path segment is quoted. Imported records keep the external id,
the provider and an attribution string. Activities whose provider is Strava are
stored as ``strava_api`` and stay private, including after deduplication.
Restricted Strava stubs without a start or duration are skipped, not invented.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from typing import Any, Literal
from urllib.parse import quote
from uuid import UUID

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.integrations import open_wearables_adapter as ow
from endurance_api.models.planning import PlannedWorkout
from endurance_api.services import ingestion, planning
from endurance_api.services.intervals_connection import Credential

INTERVALS_BASE = "https://intervals.icu"
API_KEY_USER = "API_KEY"
EVENT_PREFIX = "endurance-hunters:"


class IntervalsError(RuntimeError):
    """The provider answered with something we cannot import."""


@dataclass(frozen=True)
class ImportResult:
    imported: int
    existing: int
    skipped: int
    activity_ids: list[UUID] = field(default_factory=list)


def fetch_history(
    client: httpx.Client,
    athlete_id: str,
    credential: Credential,
    oldest: date,
    newest: date,
    section: Literal["activities", "wellness", "events"] = "activities",
) -> list[dict[str, Any]]:
    response = client.get(
        f"{INTERVALS_BASE}/api/v1/athlete/{quote(athlete_id, safe='')}/{section}",
        params={"oldest": oldest.isoformat(), "newest": newest.isoformat()},
        **credential.request_kwargs(),
    )
    if response.status_code != httpx.codes.OK:
        raise IntervalsError(f"Intervals.icu returned HTTP {response.status_code}")
    try:
        payload = response.json()
    except ValueError:
        raise IntervalsError("Intervals.icu returned an unexpected body") from None
    if not isinstance(payload, list):
        raise IntervalsError("Intervals.icu returned an unexpected body")
    return [item for item in payload if isinstance(item, dict)]


def parse_start(value: object) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed.replace(tzinfo=UTC) if parsed.tzinfo is None else parsed.astimezone(UTC)


def _seconds(value: object) -> float | None:
    return float(value) if isinstance(value, int | float) and value >= 0 else None


def _meters(value: object) -> float | None:
    return float(value) if isinstance(value, int | float) and value >= 0 else None


def import_activities(
    db: Session, owner_id: UUID, athlete_id: str, items: list[dict[str, Any]]
) -> ImportResult:
    imported = existing = skipped = 0
    activity_ids: list[UUID] = []
    for item in items:
        external_id = str(item.get("id") or "").strip()
        raw_source = str(item.get("source") or "").strip().upper()
        source = "strava_api" if raw_source == "STRAVA" else "intervals_icu"
        start = parse_start(item.get("start_date"))
        # Canonical duration stays elapsed for dedup; time in motion is its own
        # column so a challenge can score real movement without breaking merges.
        duration = _seconds(item.get("elapsed_time")) or _seconds(item.get("moving_time"))
        moving = _seconds(item.get("moving_time"))
        if not external_id or start is None or not duration:
            skipped += 1
            continue
        activity, created = ingestion.record_external_activity(
            db,
            owner_id,
            sport=ingestion.normalize_sport(
                item.get("type") if isinstance(item.get("type"), str) else None
            ),
            start_at=start,
            duration_sec=duration,
            distance_m=_meters(item.get("distance")),
            name=item.get("name") if isinstance(item.get("name"), str) else None,
            source=source,
            external_id=external_id,
            provider_athlete=athlete_id,
            attribution=f"Intervals.icu · {raw_source or 'unknown'} · athlete {athlete_id}",
            private=source == "strava_api" or item.get("private", False) is not False,
            moving_time_sec=moving,
        )
        activity_ids.append(activity.id)
        if created:
            imported += 1
        else:
            existing += 1
    from endurance_api.services import achievements_engine
    achievements_engine.evaluate_ingestion(db, owner_id, activity_ids=activity_ids)
    return ImportResult(
        imported=imported, existing=existing, skipped=skipped, activity_ids=activity_ids
    )


def import_wellness(
    db: Session,
    actor: UUID,
    rows: list[dict[str, Any]],
    oldest: date,
    newest: date,
) -> ow.ImportResult:
    source = ow.SourceIn(provider="intervals_icu", source="intervals_api")
    sleep: list[ow.SleepSummaryIn] = []
    recovery: list[ow.RecoverySummaryIn] = []
    details: dict[date, dict[str, float]] = {}
    skipped = 0

    def reading(value: object, minimum: float, maximum: float) -> float | None:
        if isinstance(value, bool) or not isinstance(value, int | float):
            return None
        return value if minimum <= value <= maximum else None

    for row in rows:
        try:
            day = date.fromisoformat(str(row.get("id")))
            if not oldest <= day <= newest:
                raise ValueError
        except ValueError:
            skipped += 1
            continue
        seconds = reading(row.get("sleepSecs"), 1, 86400)
        rmssd = reading(row.get("hrv"), 0.01, 10000)
        sdnn = reading(row.get("hrvSDNN"), 0.01, 10000)
        has_sleep = any(v is not None for v in (seconds, rmssd, sdnn))
        if has_sleep:
            sleep.append(ow.SleepSummaryIn(
                date=day, source=source,
                duration_minutes=round(seconds / 60) if seconds is not None else None,
                avg_hrv_rmssd_ms=rmssd, avg_hrv_sdnn_ms=sdnn,
            ))
        bpm = reading(row.get("restingHR"), 1, 1000)
        if bpm is not None and int(bpm) == bpm:
            recovery.append(ow.RecoverySummaryIn(
                date=day, source=source, resting_heart_rate_bpm=int(bpm),
                metric_sources={"resting_heart_rate_bpm": source},
            ))
        for key, metric, minimum, maximum in (
            ("weight", "weight_kg", 1, 700),
            ("steps", "steps", 0, 1000000),
            ("sleepScore", "sleep_score", 1, 100),
            ("spO2", "avg_spo2_pct", 1, 100),
            ("respiration", "awake_respiration_rate", 1, 200),
        ):
            if key == "weight" and row.get("tempWeight"):
                continue
            value = reading(row.get(key), minimum, maximum)
            if value is not None:
                details.setdefault(day, {})[metric] = value
        if not has_sleep and bpm is None and day not in details:
            skipped += 1
    imported = ow.ingest(db, actor, ow.DailySummaryPayload(
        sleep=sleep, recovery=recovery, daily_values=details, daily_source=source,
    ))
    return ow.ImportResult(
        imported.created,
        imported.updated,
        imported.unchanged,
        imported.skipped + skipped,
    )


def _event_dsl(row: dict[str, Any]) -> str:
    document = row.get("workout_doc")
    if document is None:
        seconds = row.get("moving_time")
        if type(seconds) is not int or seconds <= 0:
            raise ValueError("Missing duration")
        return f"{seconds}s open"

    steps = document.get("steps") if isinstance(document, dict) else None
    if not isinstance(steps, list) or not 1 <= len(steps) <= 100:
        raise ValueError("Unsupported interval structure")
    units = {"power": {"%ftp": "% FTP", "w": " W", "watts": " W"}, "hr": {"bpm": " BPM"}}
    lines = []
    for step in steps:
        if not isinstance(step, dict) or any(
            value
            for key, value in step.items()
            if key not in {"duration", "hr", "power", "text", "text_locale", "_hr", "_power"}
        ):
            raise ValueError("Step needs an unrepresented target or phase")
        seconds = step.get("duration")
        if type(seconds) is not int or seconds <= 0:
            raise ValueError("Missing interval duration")
        targets = []
        for channel, suffixes in units.items():
            target = step.get(channel)
            if target is None:
                continue
            if not isinstance(target, dict) or set(target) - {"value", "units"}:
                raise ValueError("Unsupported interval target")
            value = target.get("value")
            suffix = suffixes.get(str(target.get("units")).lower())
            if (
                not isinstance(value, int | float) or isinstance(value, bool)
                or not 0 < value <= 10000 or suffix is None
            ):
                raise ValueError("Unsupported interval unit or value")
            targets.append(f"{value}{suffix}")
        lines.append(f"{seconds}s " + (" + ".join(targets) or "open"))
    return "\n".join(lines)


def import_events(
    db: Session,
    owner: UUID,
    athlete_id: str,
    plan_id: UUID,
    rows: list[dict[str, Any]],
    oldest: date,
    newest: date,
) -> ImportResult:
    """Import sessions whose duration and targets have an equivalent in the local DSL."""
    planning.lock_athlete(db, owner)
    existing_refs = set(
        db.scalars(
            select(PlannedWorkout.intervals_event_ref).where(
                PlannedWorkout.owner_id == owner,
                PlannedWorkout.intervals_event_ref.is_not(None),
            )
        )
    )
    imported = existing = skipped = 0
    for row in rows:
        event_id = row.get("id")
        if (
            type(event_id) is not int
            or row.get("category") != "WORKOUT"
            or row.get("hide_from_athlete")
            or row.get("for_week")
        ):
            skipped += 1
            continue
        ref = f"{athlete_id}/{event_id}"
        source = row.get("external_id")
        if isinstance(source, str) and source.startswith(EVENT_PREFIX):
            try:
                local_id = UUID(source.removeprefix(EVENT_PREFIX))
            except ValueError:
                local_id = None
            if local_id and db.scalar(select(PlannedWorkout.id).where(
                PlannedWorkout.owner_id == owner, PlannedWorkout.id == local_id
            )):
                existing += 1
                continue
        if ref in existing_refs:
            existing += 1
            continue
        name = row.get("name")
        if not isinstance(name, str) or not name.strip() or len(name) > 120:
            skipped += 1
            continue
        sport = ingestion.normalize_sport(str(row.get("type")))
        if row.get("type") == "WeightTraining":
            sport = "strength"
        try:
            day = datetime.fromisoformat(str(row.get("start_date_local"))).date()
            if not oldest <= day <= newest:
                raise ValueError
            workout, _ = planning.prepare_workout(
                db,
                owner,
                plan_id,
                scheduled_date=day,
                sport=sport,
                name=name,
                workout_dsl_text=_event_dsl(row),
            )
        except (ValueError, planning.GuardrailBlocked):
            skipped += 1
            continue
        workout.intervals_event_ref = ref
        db.add(workout)
        db.flush()
        existing_refs.add(ref)
        imported += 1
    return ImportResult(imported, existing, skipped)
