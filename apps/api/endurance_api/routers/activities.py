"""Authenticated activity intake. Raw GPS samples are never returned here."""

from __future__ import annotations

import gzip
import zlib
from datetime import UTC, date, datetime, timedelta
from io import BytesIO
from pathlib import Path, PurePosixPath
from typing import Annotated
from uuid import UUID, uuid4
from zipfile import BadZipFile, ZipFile
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import endurance_core
from fastapi import APIRouter, File, HTTPException, Query, Request, Response, UploadFile
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.models.activity import Activity, ActivitySegmentLap, ActivitySourceLink
from endurance_api.services import (
    achievements_engine,
    ingestion,
    performance,
    power_peaks,
    worker_queue,
)
from endurance_api.services.context_tags import normalize_tags

router = APIRouter(prefix="/activities")

MEDIA_TYPES = frozenset({"fit", "gpx", "tcx"})


class SourceLinkOut(BaseModel):
    id: UUID
    source: str
    format: str | None
    external_id: str | None
    provider_athlete: str | None
    attribution: str | None
    private: bool


class SegmentOut(BaseModel):
    position: int
    sport: str
    start_at: datetime | None
    duration_sec: float | None
    distance_m: float | None


class ActivityOut(BaseModel):
    id: UUID
    owner_id: UUID
    sport: str
    name: str | None
    start_at: datetime | None
    duration_sec: float | None
    distance_m: float | None
    tags: list[str]
    rpe: int | None
    interval_rpe: list[dict[str, object]] | None
    auto_share_blocked: bool
    auto_share_reason: str | None
    exclude_from_analytics: bool
    analytics_threshold_date: date | None
    has_relative_stream: bool
    merged_into_id: UUID | None
    merged_activity_ids: list[UUID]
    source_links: list[SourceLinkOut]
    segments: list[SegmentOut]
    created_at: datetime


class ActivityListOut(BaseModel):
    items: list[ActivityOut]


class IntervalRpeIn(BaseModel):
    label: str | None = Field(default=None, max_length=80)
    offset_sec: int | None = Field(default=None, ge=0, le=604800)
    rpe: int = Field(ge=1, le=10)

    @field_validator("label")
    @classmethod
    def _label(cls, value: str | None) -> str | None:
        if value is None:
            return None
        trimmed = value.strip()
        return trimmed or None


class ActivityContextIn(BaseModel):
    tags: list[str] | None = None
    rpe: int | None = Field(default=None, ge=1, le=10)
    interval_rpe: list[IntervalRpeIn] | None = Field(default=None, max_length=100)

    @field_validator("tags")
    @classmethod
    def _tags(cls, value: list[str] | None) -> list[str] | None:
        return None if value is None else normalize_tags(value)


class ActivityAnalyticsIn(BaseModel):
    exclude_from_analytics: bool | None = None
    analytics_threshold_date: date | None = None


class ActivityRecalculateIn(BaseModel):
    threshold_date: date | None = None
    reset: bool = False


class WeekSportOut(BaseModel):
    sport: str
    activity_count: int
    duration_sec: float | None
    distance_m: float | None


class WeekOut(BaseModel):
    week_start: date
    activity_count: int
    duration_sec: float | None
    distance_m: float | None
    by_sport: list[WeekSportOut]


class WeeklyOut(BaseModel):
    start: date
    end: date
    weeks: list[WeekOut]


class UnmergeOut(BaseModel):
    unmerged: list[UUID]
    activities: list[ActivityOut]


def serialize_activity(db: Session, activity: Activity) -> ActivityOut:
    links = db.scalars(
        select(ActivitySourceLink)
        .where(ActivitySourceLink.activity_id == activity.id)
        .order_by(ActivitySourceLink.created_at, ActivitySourceLink.id)
    ).all()
    segments = db.scalars(
        select(ActivitySegmentLap)
        .where(ActivitySegmentLap.activity_id == activity.id)
        .order_by(ActivitySegmentLap.position)
    ).all()
    merged = db.scalars(
        select(Activity.id)
        .where(Activity.merged_into_id == activity.id)
        .order_by(Activity.created_at)
    ).all()
    return ActivityOut(
        id=activity.id,
        owner_id=activity.owner_id,
        sport=activity.sport,
        name=activity.name,
        start_at=activity.start_at,
        duration_sec=activity.duration_sec,
        distance_m=activity.distance_m,
        tags=list(activity.tags or []),
        rpe=activity.rpe,
        interval_rpe=activity.interval_rpe,
        auto_share_blocked=activity.auto_share_blocked,
        auto_share_reason=ingestion.share_reason(db, activity),
        exclude_from_analytics=bool(activity.exclude_from_analytics),
        analytics_threshold_date=activity.analytics_threshold_date,
        has_relative_stream=activity.relative_stream is not None,
        merged_into_id=activity.merged_into_id,
        merged_activity_ids=list(merged),
        source_links=[
            SourceLinkOut(
                id=link.id,
                source=link.source,
                format=link.format,
                external_id=link.external_id,
                provider_athlete=link.provider_athlete,
                attribution=link.attribution,
                private=link.private,
            )
            for link in links
        ],
        segments=[
            SegmentOut(
                position=segment.position,
                sport=segment.sport,
                start_at=segment.start_at,
                duration_sec=segment.duration_sec,
                distance_m=segment.distance_m,
            )
            for segment in segments
        ],
        created_at=activity.created_at,
    )


def owned_activity(db: Session, owner_id: UUID, activity_id: UUID) -> Activity:
    activity = db.scalar(
        select(Activity).where(Activity.id == activity_id, Activity.owner_id == owner_id)
    )
    if activity is None:
        raise HTTPException(404, "Activity not found")
    return activity


@router.post("/upload", status_code=201)
def upload_activity(
    request: Request,
    response: Response,
    actor: Actor,
    db: DB,
    file: Annotated[UploadFile, File()],
) -> ActivityOut:
    """Fix the original, then decode and process it. Repeated files are idempotent."""
    settings = request.app.state.settings
    filename = Path(file.filename or "")
    media_type = filename.suffix.lower().lstrip(".")
    if media_type not in MEDIA_TYPES:
        raise HTTPException(422, "Expected a .fit, .gpx or .tcx file")
    data = file.file.read(settings.max_upload_bytes + 1)
    if not data:
        raise HTTPException(422, "Empty activity file")
    if len(data) > settings.max_upload_bytes:
        raise HTTPException(413, "Activity file is too large")

    return _intake(request, response, actor, db, filename, data)


def _intake(
    request: Request, response: Response, actor: UUID, db: Session, filename: Path, data: bytes,
    *, defer_achievements: bool = False,
) -> ActivityOut:
    store = request.app.state.archive
    media_type = filename.suffix.lower().lstrip(".")
    # The immutable original is stored before any decoding or derived row.
    artifact, created = ingestion.archive_artifact(db, store, actor, data, media_type)
    try:
        decoded = endurance_core.decode_activity_bytes(data, media_type)
    except ValueError as exc:
        # Keep the archived original of a rejected upload.
        db.commit()
        raise HTTPException(422, "Cannot decode the activity file") from exc

    existing = ingestion.activity_for_artifact(db, artifact.id)
    if existing is not None:
        response.status_code = 200
        return serialize_activity(db, existing)

    job_id = worker_queue.enqueue(
        db,
        actor,
        artifact.id,
        dedupe_key=f"file:{artifact.id}",
        name=filename.stem or None,
    )
    job = worker_queue.claim_specific(db, f"inline-{uuid4().hex}", job_id)
    if job is None:
        existing = ingestion.activity_for_artifact(db, artifact.id)
        if existing is None:
            raise HTTPException(503, "Activity ingestion is already in progress")
        response.status_code = 200
        return serialize_activity(db, existing)
    activity_id = worker_queue.run_job(
        db, store, job,
        decoded=decoded if media_type == artifact.media_type else None,
        evaluate_achievements=not defer_achievements,
    )
    if activity_id is None:
        # Keep the archive and a retryable job row: a worker will finish this later.
        worker_queue.fail(db, job, "inline processing failed")
        db.commit()
        raise HTTPException(503, "Activity decoding failed; the intake job will retry")
    if not created:
        response.status_code = 200
    return serialize_activity(db, owned_activity(db, actor, activity_id))


class ArchiveReport(BaseModel):
    imported: int = 0
    existing: int = 0
    skipped: int = 0
    failed: list[str] = []


@router.post("/import-archive")
def import_archive(
    request: Request, actor: Actor, file: Annotated[UploadFile, File()],
) -> ArchiveReport:
    """Import the activity folder in a Strava data export; each valid member commits separately."""
    member_limit = request.app.state.settings.max_upload_bytes
    total_limit = 512 * 1024 * 1024
    if file.size is None or file.size > total_limit:
        raise HTTPException(413, "Archive exceeds the upload limit")
    try:
        archive = ZipFile(file.file)
    except (BadZipFile, OSError):
        raise HTTPException(422, "Invalid activity archive") from None
    report = ArchiveReport()
    processed_bytes = 0
    touched_ids: list[UUID] = []
    with archive:
        entries = archive.infolist()
        if len(entries) > 20000:
            raise HTTPException(413, "Too many archive entries")
        for entry in entries:
            member = PurePosixPath(entry.filename)
            if entry.is_dir():
                continue
            compressed = member.suffix.lower() == ".gz"
            original = member.with_suffix("") if compressed else member
            if (member.is_absolute() or ".." in member.parts or
                    member.parent.name.lower() != "activities" or
                    original.suffix.lower().lstrip(".") not in MEDIA_TYPES):
                report.skipped += 1
                continue
            if entry.file_size > member_limit or entry.flag_bits & 1:
                report.failed.append(member.name)
                continue
            if processed_bytes + entry.file_size > total_limit:
                raise HTTPException(413, "Unpacked activity data exceeds the limit")
            try:
                raw = archive.read(entry)
                processed_bytes += len(raw)
                if compressed:
                    limit = min(member_limit, total_limit - processed_bytes)
                    with gzip.GzipFile(fileobj=BytesIO(raw)) as stream:
                        raw = stream.read(limit + 1)
                    processed_bytes += len(raw)
                    if processed_bytes > total_limit:
                        raise HTTPException(413, "Unpacked activity data exceeds the limit")
                if not raw or len(raw) > member_limit:
                    report.failed.append(member.name)
                    continue
            except (BadZipFile, OSError, EOFError, zlib.error, NotImplementedError):
                report.failed.append(member.name)
                continue
            try:
                status = Response(status_code=201)
                with Session(request.app.state.engine) as db, db.begin():
                    activity = _intake(
                        request, status, actor, db, Path(original.name), raw,
                        defer_achievements=True,
                    )
                    touched_ids.append(activity.id)
                    for link in activity.source_links:
                        if link.source == "file" and link.attribution is None:
                            record = db.get(ActivitySourceLink, link.id)
                            if record is not None:
                                record.attribution = "Strava archive"
            except HTTPException as exc:
                if exc.status_code not in (422, 503):
                    raise
                report.failed.append(member.name)
                continue
            if status.status_code == 200 or activity.merged_into_id is not None:
                report.existing += 1
            else:
                report.imported += 1
    if touched_ids:
        with Session(request.app.state.engine) as db, db.begin():
            achievements_engine.evaluate_ingestion(db, actor, activity_ids=touched_ids)
    return report


@router.get("/summary/weekly")
def weekly_volume(
    actor: Actor,
    db: DB,
    start: date | None = None,
    end: date | None = None,
) -> WeeklyOut:
    if end is None:
        end = datetime.now(UTC).date() + timedelta(days=1)
    if start is None:
        monday = end - timedelta(days=end.weekday())
        start = monday - timedelta(weeks=3)
    if start >= end:
        raise HTTPException(422, "start must be before end")
    weeks = ingestion.weekly_volume(db, actor, start, end)
    return WeeklyOut(
        start=start,
        end=end,
        weeks=[
            WeekOut(
                week_start=week.week_start,
                activity_count=week.activity_count,
                duration_sec=week.duration_sec,
                distance_m=week.distance_m,
                by_sport=[
                    WeekSportOut(
                        sport=sport.sport,
                        activity_count=sport.activity_count,
                        duration_sec=sport.duration_sec,
                        distance_m=sport.distance_m,
                    )
                    for sport in week.by_sport
                ],
            )
            for week in weeks
        ],
    )


class HistoryFact(BaseModel):
    id: UUID
    day: date
    sport: str
    meters: float | None
    seconds: float | None
    share: bool


@router.get("/summary/history")
def read_history(actor: Actor, db: DB, timezone: str = "UTC") -> list[HistoryFact]:
    """Compact private diary for annual reviews and lifetime milestones."""
    try:
        zone = ZoneInfo(timezone)
    except (ZoneInfoNotFoundError, ValueError):
        raise HTTPException(422, "Invalid time zone") from None
    rows = db.execute(
        select(
            Activity.start_at, Activity.sport, Activity.distance_m, Activity.duration_sec,
            ingestion.eligible_for_groups(actor), Activity.id,
        )
        .where(
            Activity.owner_id == actor,
            Activity.merged_into_id.is_(None),
            Activity.exclude_from_analytics.is_(False),
            Activity.start_at <= func.now(),
        )
        .order_by(Activity.start_at, Activity.id)
    )
    return [
        HistoryFact(
            id=activity_id, day=start.astimezone(zone).date(), sport=sport, meters=meters,
            seconds=seconds, share=share,
        )
        for start, sport, meters, seconds, share, activity_id in rows
        if start is not None
    ]


@router.get("/summary/recorded-volume")
def read_recorded_volume(
    actor: Actor, db: DB, end: date, timezone: str = "UTC",
    days: Annotated[int, Query(ge=1, le=365)] = 84,
):
    try:
        return performance.recorded_volume(db, actor, end, ZoneInfo(timezone), days)
    except (OverflowError, ZoneInfoNotFoundError, ValueError):
        raise HTTPException(422, "Invalid period or time zone") from None


@router.get("/summary/power-peaks")
def read_power_peaks(
    actor: Actor,
    db: DB,
    days: Annotated[int, Query(ge=1, le=365)] = 90,
) -> dict[str, object]:
    """Peak mean power per standard and extended window, aggregated over included samples."""
    return power_peaks.power_peaks(db, actor, days)


@router.get("/summary/zones")
def read_weekly_zones(
    actor: Actor,
    db: DB,
    end: date | None = None,
    timezone: str = "UTC",
    days: Annotated[int, Query(ge=7, le=365)] = 84,
) -> dict[str, object]:
    """Weekly time in 7 cycling power zones and 5 HR zones over included activities."""
    anchor = end or datetime.now(UTC).date()
    try:
        return performance.weekly_zones(db, actor, anchor, ZoneInfo(timezone), days)
    except (OverflowError, ZoneInfoNotFoundError, ValueError):
        raise HTTPException(422, "Invalid period or time zone") from None


@router.get("/summary/ef-trend")
def read_ef_trend(
    actor: Actor,
    db: DB,
    end: date | None = None,
    days: Annotated[int, Query(ge=28, le=365)] = 84,
) -> dict[str, object]:
    """4-week vs 12-week Efficiency Factor trend, personal IQR band and verdict."""
    anchor = end or datetime.now(UTC).date()
    return performance.ef_trend(db, actor, anchor, days)


@router.get("/summary/ftp-estimate")
def read_ftp_estimate(
    actor: Actor,
    db: DB,
    end: date | None = None,
    days: Annotated[int, Query(ge=28, le=365)] = 84,
) -> dict[str, object]:
    """Current confirmed FTP/TTE, 12-week history and deterministic MMP-based estimate."""
    anchor = end or datetime.now(UTC).date()
    return performance.ftp_tte_summary(db, actor, anchor, days)


@router.get("")
def list_activities(
    actor: Actor,
    db: DB,
    limit: Annotated[int, Query(ge=1, le=500)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
) -> ActivityListOut:
    activities = db.scalars(
        select(Activity)
        .where(Activity.owner_id == actor, Activity.merged_into_id.is_(None))
        .order_by(Activity.start_at.desc().nulls_last(), Activity.created_at.desc())
        .limit(limit)
        .offset(offset)
    ).all()
    return ActivityListOut(items=[serialize_activity(db, activity) for activity in activities])


@router.get("/{activity_id}")
def get_activity(activity_id: UUID, actor: Actor, db: DB) -> ActivityOut:
    return serialize_activity(db, owned_activity(db, actor, activity_id))


@router.patch("/{activity_id}/context")
def update_activity_context(
    activity_id: UUID,
    body: ActivityContextIn,
    actor: Actor,
    db: DB,
) -> ActivityOut:
    activity = owned_activity(db, actor, activity_id)
    provided = body.model_fields_set
    if "tags" in provided:
        activity.tags = list(body.tags or [])
    if "rpe" in provided:
        activity.rpe = body.rpe
    if "interval_rpe" in provided:
        activity.interval_rpe = (
            None
            if body.interval_rpe is None
            else [item.model_dump(exclude_none=True) for item in body.interval_rpe]
        )
    db.flush()
    return serialize_activity(db, activity)


@router.post("/{activity_id}/unmerge")
def unmerge_activity(activity_id: UUID, actor: Actor, db: DB) -> UnmergeOut:
    try:
        restored = ingestion.unmerge(db, actor, activity_id)
    except ingestion.UnmergeConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    if restored is None:
        raise HTTPException(404, "Activity not found")
    ids = [activity_id, *restored]
    activities = [owned_activity(db, actor, one) for one in ids]
    return UnmergeOut(
        unmerged=restored,
        activities=[serialize_activity(db, activity) for activity in activities],
    )


@router.patch("/{activity_id}/analytics")
def update_activity_analytics(
    activity_id: UUID,
    body: ActivityAnalyticsIn,
    actor: Actor,
    db: DB,
) -> ActivityOut:
    """Toggle analytics exclusion or pin a threshold recalculation date for one activity."""
    activity = owned_activity(db, actor, activity_id)
    provided = body.model_fields_set
    if "exclude_from_analytics" in provided and body.exclude_from_analytics is not None:
        activity.exclude_from_analytics = body.exclude_from_analytics
    if "analytics_threshold_date" in provided:
        activity.analytics_threshold_date = body.analytics_threshold_date
    db.flush()
    return serialize_activity(db, activity)


@router.post("/{activity_id}/recalculate")
def recalculate_activity(
    activity_id: UUID,
    actor: Actor,
    db: DB,
    body: ActivityRecalculateIn | None = None,
) -> dict[str, object]:
    """Recalculate one activity against current or supplied thresholds without mutating history."""
    activity = owned_activity(db, actor, activity_id)
    if body is not None and body.reset:
        activity.analytics_threshold_date = None
    else:
        activity.analytics_threshold_date = (
            body.threshold_date if body and body.threshold_date else datetime.now(UTC).date()
        )
    db.flush()
    return performance.workout_metrics(db, activity)


@router.get("/{activity_id}/performance")
def activity_performance(activity_id: UUID, actor: Actor, db: DB) -> dict[str, object]:
    return performance.workout_metrics(db, owned_activity(db, actor, activity_id))
