"""Mean-maximal power peaks across an athlete's measured 1 Hz samples.

The web app never receives raw streams; it receives only peak windows so the
Pro tab can draw a real MMP curve instead of a placeholder. Samples are grouped
per activity and rebuilt on a 1-second grid: a missing second stays ``None``
and therefore breaks a candidate window, so a peak is never averaged across a
gap. Activities marked ``exclude_from_analytics`` are skipped.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from uuid import UUID

import endurance_core
from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity, ActivitySample
from endurance_api.services import planning

WINDOWS_SEC = (5, 15, 60, 300, 1200, 3600)
EXTENDED_WINDOWS_SEC = (1, 5, 15, 30, 60, 120, 300, 480, 600, 1200, 2400, 3600, 5400)


def power_peaks(
    db: Session,
    owner_id: UUID,
    days: int = 90,
    *,
    anchor_date: date | None = None,
) -> dict[str, object]:
    """Best mean power per standard and extended window over recent included activities."""
    now = datetime.now(UTC)
    if anchor_date is None:
        cutoff = now - timedelta(days=days)
        upper: datetime | None = None
        weight_date = now.date()
    else:
        cutoff = datetime.combine(
            anchor_date - timedelta(days=days - 1), datetime.min.time(), tzinfo=UTC
        )
        upper = datetime.combine(
            anchor_date + timedelta(days=1), datetime.min.time(), tzinfo=UTC
        )
        weight_date = anchor_date

    query = (
        select(
            ActivitySample.activity_id,
            ActivitySample.sampled_at,
            ActivitySample.power_w,
        )
        .join(Activity, Activity.id == ActivitySample.activity_id)
        .where(
            Activity.owner_id == owner_id,
            Activity.merged_into_id.is_(None),
            Activity.exclude_from_analytics.is_(False),
            ActivitySample.power_w.is_not(None),
            ActivitySample.sampled_at >= cutoff,
        )
        .order_by(ActivitySample.activity_id, ActivitySample.sampled_at)
    )
    if upper is not None:
        query = query.where(ActivitySample.sampled_at < upper)

    rows = db.execute(query).all()

    streams: dict[UUID, list[float | None]] = {}
    origins: dict[UUID, datetime] = {}
    for activity_id, sampled_at, power in rows:
        origin = origins.setdefault(activity_id, sampled_at)
        offset = int((sampled_at - origin).total_seconds())
        if offset < 0 or power is None:
            continue
        channel = streams.setdefault(activity_id, [])
        if offset >= len(channel):
            channel.extend([None] * (offset + 1 - len(channel)))
        channel[offset] = float(power)

    best: list[float | None] = [None] * len(WINDOWS_SEC)
    extended_best: list[float | None] = [None] * len(EXTENDED_WINDOWS_SEC)
    peak_activity_ids: list[str | None] = [None] * len(EXTENDED_WINDOWS_SEC)

    for activity_id, channel in streams.items():
        metrics = endurance_core.compute_activity_metrics({"power_watts": channel}, {})
        for index, value in enumerate(metrics["mmp_watts"]):
            if value is None:
                continue
            previous = best[index]
            if previous is None or value > previous:
                best[index] = round(float(value), 1)
        for index, value in enumerate(metrics["mmp_extended_watts"]):
            if value is None:
                continue
            previous = extended_best[index]
            if previous is None or value > previous:
                extended_best[index] = round(float(value), 1)
                peak_activity_ids[index] = str(activity_id)

    dated = planning.thresholds_on(db, owner_id, weight_date)
    return {
        "days": days,
        "windows_sec": list(WINDOWS_SEC),
        "power_watts": best,
        "extended_windows_sec": list(EXTENDED_WINDOWS_SEC),
        "extended_power_watts": extended_best,
        "peak_activity_ids": peak_activity_ids,
        "weight_kg": dated.weight_kg,
        "activities": len(streams),
        "samples": len(rows),
    }
