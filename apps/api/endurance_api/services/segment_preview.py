"""Build a consent snapshot locally. Absolute times and off-course samples stay here."""

import hashlib
import json
import math
from dataclasses import dataclass
from datetime import UTC, date, datetime
from uuid import UUID

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity, ActivitySample
from endurance_api.models.social import PrivacyZone
from endurance_api.services import segment_match as gps
from endurance_api.services.challenges import CHALLENGE_SPORTS
from endurance_api.services.community_records import MAX_TRACK, Course


@dataclass
class Preview:
    day: date
    fingerprint: str
    elapsed_ms: int
    digest: str
    track: list[gps.Sample]
    start: datetime
    end: datetime

    def choice(self, row: Activity) -> dict:
        return {"id": row.id, "start_at": row.start_at, "day": self.day,
                "fingerprint": self.fingerprint, "elapsed_ms": self.elapsed_ms,
                "digest": self.digest, "point_count": len(self.track)}


def protected(track: list[gps.Sample], zone: PrivacyZone) -> bool:
    # No valid sample gap exceeds 60 m. Add the full gap to cover a crossing
    # between fixes, even if neither endpoint is inside the disk.
    radius = zone.radius_m + 60
    lat0 = math.radians(zone.lat)
    for lat, lon, _ in track:
        phi = math.radians(lat)
        a = (math.sin((phi - lat0) / 2)**2
             + math.cos(phi) * math.cos(lat0) * math.sin(math.radians(lon - zone.lon) / 2)**2)
        if 2 * 6371000 * math.asin(math.sqrt(min(a, 1))) <= radius:
            return True
    return False


def preview(db: Session, profile: UUID, row: Activity, course: Course,
            bounds: tuple[datetime, datetime] | None = None) -> Preview | None:
    if not row.start_at or row.sport != CHALLENGE_SPORTS[course.sport]:
        return None
    query = select(
        ActivitySample.lat, ActivitySample.lon, ActivitySample.sampled_at
    ).where(
        ActivitySample.activity_id == row.id, ActivitySample.lat.is_not(None),
        ActivitySample.lon.is_not(None), ActivitySample.sampled_at <= func.now(),
    )
    if bounds:
        query = query.where(ActivitySample.sampled_at.between(*bounds))
    records = db.execute(query.order_by(ActivitySample.sampled_at).limit(100001)).all()
    if not records or len(records) > 100000:
        return None
    base = records[0].sampled_at
    samples = [(p.lat, p.lon, round((p.sampled_at-base).total_seconds()*1000)) for p in records]
    try:
        result = gps.match(course.route, samples, course.sport)
    except ValueError:
        return None
    if result.end - result.start + 1 > MAX_TRACK:
        return None
    origin = samples[result.start][2]
    track = [(lat, lon, t-origin) for lat, lon, t in samples[result.start:result.end+1]]
    zones = db.scalars(select(PrivacyZone).where(PrivacyZone.owner_id == row.owner_id))
    if any(protected(track, zone) for zone in zones):
        return None
    start = records[result.start].sampled_at.astimezone(UTC)
    end = records[result.end].sampled_at.astimezone(UTC)
    key = f"eh-segment-v1/{profile}/{course.id}/{row.start_at.astimezone(UTC).isoformat()}"
    fingerprint = hashlib.sha256(key.encode()).hexdigest()
    consent = [profile.hex, row.id.hex, course.model_dump(mode="json"), fingerprint,
               start.isoformat(), track]
    digest = hashlib.sha256(json.dumps(consent, sort_keys=True).encode()).hexdigest()
    return Preview(start.date(), fingerprint, result.elapsed_ms, digest, track, start, end)
