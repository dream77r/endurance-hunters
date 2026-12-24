"""Mean-maximal power peaks across an athlete's measured 1 Hz samples.

The web app never receives raw streams; it receives only the six standard
peak windows so the Pro tab can draw a real MMP curve instead of a placeholder.
Samples are grouped per activity and rebuilt on a 1-second grid: a missing
second stays ``None`` and therefore breaks a candidate window, so a peak is
never averaged across a gap.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from uuid import UUID

import endurance_core
from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity, ActivitySample

WINDOWS_SEC = (5, 15, 60, 300, 1200, 3600)


def power_peaks(db: Session, owner_id: UUID, days: int = 90) -> dict[str, object]:
    """Best mean power per standard window over the athlete's recent activities."""
    cutoff = datetime.now(UTC) - timedelta(days=days)
    rows = db.execute(
        select(
            ActivitySample.activity_id,
            ActivitySample.sampled_at,
            ActivitySample.power_w,
        )
        .join(Activity, Activity.id == ActivitySample.activity_id)
        .where(
            Activity.owner_id == owner_id,
            Activity.merged_into_id.is_(None),
            ActivitySample.power_w.is_not(None),
            ActivitySample.sampled_at >= cutoff,
        )
        .order_by(ActivitySample.activity_id, ActivitySample.sampled_at)
    ).all()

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
    for channel in streams.values():
        metrics = endurance_core.compute_activity_metrics({"power_watts": channel}, {})
        for index, value in enumerate(metrics["mmp_watts"]):
            if value is None:
                continue
            previous = best[index]
            if previous is None or value > previous:
                best[index] = round(float(value), 1)

    return {
        "days": days,
        "windows_sec": list(WINDOWS_SEC),
        "power_watts": best,
        "activities": len(streams),
        "samples": len(rows),
    }
