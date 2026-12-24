"""Verified coach showcase: platform-computed metrics behind explicit consent.

The metric value is never accepted from the client.  It is recomputed from the
athlete's rows on every read, so a case is either honest or absent.  Rows hang
off ``coach_athlete_links`` with ``ON DELETE CASCADE``: revoking a coach removes
their showcase cases in the same transaction, and ``consent_showcase = false``
hides a case without deleting history.
"""

from __future__ import annotations

import re
from datetime import UTC, date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import func, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity
from endurance_api.models.coaching import CoachAthleteLink
from endurance_api.models.social import ChallengeEntry, CoachShowcaseEntry
from endurance_api.models.user import User
from endurance_api.services.workout_matching import (
    activity_query,
    completed_ids,
    load_choices,
    plan_query,
)

METRIC_LABELS = ("plan_adherence_pct", "challenge_completions", "training_hours_12w")
WINDOW_DAYS = 84
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")


def _anonymize_headline(headline: str, email: str | None, alias: str) -> str:
    redacted = _EMAIL_RE.sub(alias, headline)
    if email:
        redacted = re.sub(re.escape(email), alias, redacted, flags=re.IGNORECASE)
    return redacted


def lock(db: Session, athlete_id: UUID) -> None:
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"showcase:{athlete_id}"},
    )


def require_link(db: Session, athlete_id: UUID, coach_id: UUID) -> None:
    """Take a read lock on the grant so a concurrent revoke cannot slip through."""
    linked = db.scalar(
        select(CoachAthleteLink.id)
        .where(
            CoachAthleteLink.athlete_id == athlete_id,
            CoachAthleteLink.coach_id == coach_id,
        )
        .with_for_update(read=True)
    )
    if linked is None:
        raise PermissionError("coach link revoked")


def _metric(db: Session, athlete_id: UUID, label: str, today: date) -> tuple[float, str]:
    if label == "plan_adherence_pct":
        start = today - timedelta(days=WINDOW_DAYS)
        planned = db.scalars(plan_query(athlete_id, start, today)).all()
        if not planned:
            return 0.0, "percent"
        zone = ZoneInfo("UTC")
        activities = db.scalars(activity_query(athlete_id, start, today, zone)).all()
        choices = load_choices(db, athlete_id, planned)
        done = len(completed_ids(planned, activities, zone, choices))
        return round(done / len(planned) * 100, 1), "percent"
    if label == "challenge_completions":
        completed = db.scalar(
            select(func.count())
            .select_from(ChallengeEntry)
            .where(
                ChallengeEntry.athlete_id == athlete_id,
                ChallengeEntry.completed.is_(True),
            )
        ) or 0
        return float(completed), "count"
    since = datetime.now(UTC) - timedelta(days=WINDOW_DAYS)
    seconds = db.scalar(
        select(func.coalesce(func.sum(Activity.duration_sec), 0.0)).where(
            Activity.owner_id == athlete_id,
            Activity.merged_into_id.is_(None),
            Activity.start_at >= since,
        )
    ) or 0.0
    return round(float(seconds) / 3600, 1), "hours"


def upsert_entry(
    db: Session,
    athlete_id: UUID,
    coach_id: UUID,
    *,
    headline: str,
    metric_label: str,
    anonymized: bool,
    consent_showcase: bool,
) -> CoachShowcaseEntry:
    lock(db, athlete_id)
    require_link(db, athlete_id, coach_id)
    values = {
        "headline": headline,
        "anonymized": anonymized,
        "consent_showcase": consent_showcase,
        "updated_at": datetime.now(UTC),
    }
    db.execute(
        insert(CoachShowcaseEntry)
        .values(
            athlete_id=athlete_id,
            coach_id=coach_id,
            metric_label=metric_label,
            **values,
        )
        .on_conflict_do_update(
            index_elements=["athlete_id", "coach_id", "metric_label"],
            set_=values,
        )
    )
    db.flush()
    entry = db.scalar(
        select(CoachShowcaseEntry).where(
            CoachShowcaseEntry.athlete_id == athlete_id,
            CoachShowcaseEntry.coach_id == coach_id,
            CoachShowcaseEntry.metric_label == metric_label,
        )
    )
    assert entry is not None
    return entry


def showcase(db: Session, coach_id: UUID) -> list[dict[str, object]] | None:
    if db.get(User, coach_id) is None:
        return None
    today = datetime.now(UTC).date()
    rows = db.execute(
        select(CoachShowcaseEntry, User.email)
        .join(
            CoachAthleteLink,
            (CoachAthleteLink.athlete_id == CoachShowcaseEntry.athlete_id)
            & (CoachAthleteLink.coach_id == CoachShowcaseEntry.coach_id),
        )
        .join(User, User.id == CoachShowcaseEntry.athlete_id)
        .where(
            CoachShowcaseEntry.coach_id == coach_id,
            CoachShowcaseEntry.consent_showcase.is_(True),
        )
        .order_by(CoachShowcaseEntry.headline, CoachShowcaseEntry.metric_label)
    ).all()
    cases: list[dict[str, object]] = []
    for entry, email in rows:
        value, unit = _metric(db, entry.athlete_id, entry.metric_label, today)
        athlete_alias = f"athlete-{str(entry.athlete_id)[:8]}"
        headline = (
            _anonymize_headline(entry.headline, email, athlete_alias)
            if entry.anonymized
            else entry.headline
        )
        cases.append(
            {
                "headline": headline,
                "metric_label": entry.metric_label,
                "metric_value": value,
                "unit": unit,
                "anonymized": entry.anonymized,
                "athlete": athlete_alias if entry.anonymized else email,
                "verified": True,
            }
        )
    return cases
