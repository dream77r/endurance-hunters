"""PostgreSQL queue with ``FOR UPDATE SKIP LOCKED``. Redis is not required.

Workers claim one job at a time; the row lock and the status update happen in the
same statement, so concurrent workers never receive the same job. A crashed
worker's job becomes claimable again after the lease expires. Processing is
idempotent because the artifact-to-activity link is unique.
"""

from __future__ import annotations

import json
import logging
import threading
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import endurance_core
from sqlalchemy import text
from sqlalchemy.engine import Engine, RowMapping
from sqlalchemy.orm import Session

from endurance_api.models.activity import RawArtifact
from endurance_api.services import achievements_engine, ingestion
from endurance_api.services.storage import ArchiveStore

POLL_SECONDS = 2.0
LEASE_SECONDS = 300


@dataclass(frozen=True)
class ClaimedJob:
    id: UUID
    owner_id: UUID
    kind: str
    payload: dict[str, Any]
    attempts: int
    max_attempts: int
    dedupe_key: str
    worker_id: str = ""


def enqueue(
    db: Session,
    owner_id: UUID,
    artifact_id: UUID,
    *,
    dedupe_key: str,
    name: str | None = None,
    max_attempts: int = 5,
) -> UUID:
    db.execute(
        text("""
        INSERT INTO ingestion_jobs (owner_id, kind, dedupe_key, payload, max_attempts)
        VALUES (:owner, 'ingest_file', :key, CAST(:payload AS jsonb), :attempts)
        ON CONFLICT (dedupe_key) DO NOTHING
    """),
        {
            "owner": owner_id,
            "key": dedupe_key,
            "payload": _json({"artifact_id": str(artifact_id), "name": name}),
            "attempts": max_attempts,
        },
    )
    return db.execute(
        text("SELECT id FROM ingestion_jobs WHERE dedupe_key = :key"), {"key": dedupe_key}
    ).scalar_one()


def claim_specific(db: Session, worker_id: str, job_id: UUID) -> ClaimedJob | None:
    """Claim a job for an explicit upload without waiting for worker backoff."""
    row = db.execute(
        text("""
        UPDATE ingestion_jobs AS job
        SET status = 'running', attempts = job.attempts + 1,
            locked_at = clock_timestamp(), locked_by = :worker, updated_at = clock_timestamp()
        WHERE job.id = :id AND job.status IN ('pending', 'failed')
        RETURNING job.id, job.owner_id, job.kind, job.payload, job.attempts,
                  job.max_attempts, job.dedupe_key, job.locked_by
    """),
        {"worker": worker_id, "id": job_id},
    ).mappings().first()
    return None if row is None else _claimed(row)


def claim(db: Session, worker_id: str, lease_seconds: int = LEASE_SECONDS) -> ClaimedJob | None:
    row = db.execute(
        text("""
        WITH candidate AS (
            SELECT id FROM ingestion_jobs
            WHERE (status = 'pending' AND available_at <= clock_timestamp())
               OR (status = 'running'
                   AND locked_at < clock_timestamp() - make_interval(secs => :lease))
            ORDER BY available_at, created_at
            FOR UPDATE SKIP LOCKED
            LIMIT 1
        )
        UPDATE ingestion_jobs AS job
        SET status = 'running', attempts = job.attempts + 1,
            locked_at = clock_timestamp(), locked_by = :worker, updated_at = clock_timestamp()
        FROM candidate
        WHERE job.id = candidate.id
        RETURNING job.id, job.owner_id, job.kind, job.payload, job.attempts,
                  job.max_attempts, job.dedupe_key, job.locked_by
    """),
        {"worker": worker_id, "lease": lease_seconds},
    ).mappings().first()
    return None if row is None else _claimed(row)


def _claimed(row: RowMapping) -> ClaimedJob:
    return ClaimedJob(
        id=row["id"],
        owner_id=row["owner_id"],
        kind=row["kind"],
        payload=dict(row["payload"]),
        attempts=row["attempts"],
        max_attempts=row["max_attempts"],
        dedupe_key=row["dedupe_key"],
        worker_id=row["locked_by"],
    )


def complete(db: Session, job: ClaimedJob, activity_id: UUID) -> bool:
    """Mark the job done only if ``job`` still owns the current claim."""
    updated = db.execute(
        text("""
        UPDATE ingestion_jobs
        SET status = 'done', result_activity_id = :activity, last_error = NULL,
            locked_at = NULL, locked_by = NULL, updated_at = clock_timestamp()
        WHERE id = :id AND status = 'running'
          AND locked_by = :worker AND attempts = :attempts
        RETURNING id
    """),
        {
            "id": job.id,
            "activity": activity_id,
            "worker": job.worker_id,
            "attempts": job.attempts,
        },
    ).scalar()
    return updated is not None


def fail(db: Session, job: ClaimedJob, error: str) -> bool:
    """Return the job to the queue only while ``job`` still holds the claim.

    A worker whose lease expired must not reopen a job another worker finished.
    """
    updated = db.execute(
        text("""
        UPDATE ingestion_jobs
        SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
            available_at = clock_timestamp()
                + make_interval(secs => LEAST(attempts, 60) * 10),
            last_error = :error, result_activity_id = NULL,
            locked_at = NULL, locked_by = NULL, updated_at = clock_timestamp()
        WHERE id = :id AND status = 'running'
          AND locked_by = :worker AND attempts = :attempts
        RETURNING id
    """),
        {
            "id": job.id,
            "error": error[:2000],
            "worker": job.worker_id,
            "attempts": job.attempts,
        },
    ).scalar()
    return updated is not None


def process_artifact(
    db: Session, store: ArchiveStore, owner_id: UUID, artifact_id: UUID, name: str | None,
    *, decoded: endurance_core.ParsedActivity | None = None,
) -> UUID:
    artifact = db.get(RawArtifact, artifact_id)
    if artifact is None or artifact.owner_id != owner_id:
        raise ValueError("artifact not found for this owner")
    activity, _ = ingestion.ingest_artifact(db, store, artifact, name, decoded=decoded)
    return activity.id


def run_job(
    db: Session, store: ArchiveStore, job: ClaimedJob,
    *, decoded: endurance_core.ParsedActivity | None = None,
    evaluate_achievements: bool = True,
) -> UUID | None:
    """Process one claimed job inside a savepoint; failures stay retryable."""
    if job.kind != "ingest_file":
        raise ValueError(f"unknown job kind {job.kind!r}")
    try:
        with db.begin_nested():
            activity_id = process_artifact(
                db,
                store,
                job.owner_id,
                UUID(str(job.payload["artifact_id"])),
                job.payload.get("name"),
                decoded=decoded,
            )
            if evaluate_achievements:
                achievements_engine.evaluate_ingestion(
                    db, job.owner_id, activity_ids=[activity_id]
                )
            complete(db, job, activity_id)
        return activity_id
    except Exception as exc:  # recorded for retry; the caller sees None
        fail(db, job, f"{type(exc).__name__}: {exc}")
        return None


def drain(
    engine: Engine, store: ArchiveStore, worker_id: str, *, max_jobs: int | None = None,
    stop: threading.Event | None = None,
) -> int:
    """Process claimable jobs until the queue is empty or ``max_jobs`` is reached."""
    processed = 0
    while max_jobs is None or processed < max_jobs:
        if stop is not None and stop.is_set():
            break
        with Session(engine) as db, db.begin():
            job = claim(db, worker_id)
            if job is None:
                break
            if run_job(db, store, job) is not None:
                processed += 1
    return processed


def serve(engine: Engine, store: ArchiveStore, stop: threading.Event) -> None:
    """Finish the current transaction before the API disposes its shared engine."""
    worker_id = f"api-{uuid4().hex}"
    while not stop.is_set():
        try:
            drain(engine, store, worker_id, stop=stop)
        except Exception:
            logging.getLogger(__name__).error("Ingestion queue unavailable, will retry")
        stop.wait(POLL_SECONDS)


def _json(value: dict[str, Any]) -> str:
    return json.dumps(value)
