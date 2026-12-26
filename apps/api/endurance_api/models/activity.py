"""Activity intake model: originals, activities, stages and source provenance."""

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    Boolean,
    Date,
    DateTime,
    Double,
    FetchedValue,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    LargeBinary,
    SmallInteger,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from endurance_api.core.db import Base


class RawArtifact(Base):
    """Immutable original upload. Rows are append-only (enforced by a trigger)."""

    __tablename__ = "raw_artifacts"
    __table_args__ = (UniqueConstraint("id", "owner_id"), UniqueConstraint("owner_id", "sha256"))
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    sha256: Mapped[bytes] = mapped_column(LargeBinary)
    media_type: Mapped[str] = mapped_column(Text)
    byte_size: Mapped[int] = mapped_column(BigInteger)
    compression: Mapped[str] = mapped_column(Text)
    storage_backend: Mapped[str] = mapped_column(Text)
    storage_key: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class Activity(Base):
    __tablename__ = "activities"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        ForeignKeyConstraint(
            ["merged_into_id", "owner_id"],
            ["activities.id", "activities.owner_id"],
            ondelete="SET NULL (merged_into_id)",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    merged_into_id: Mapped[UUID | None] = mapped_column()
    merge_suppressed: Mapped[bool] = mapped_column(Boolean, server_default=FetchedValue())
    sport: Mapped[str] = mapped_column(Text)
    name: Mapped[str | None] = mapped_column(Text)
    start_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duration_sec: Mapped[float | None] = mapped_column(Double)
    moving_time_sec: Mapped[float | None] = mapped_column(Double)
    distance_m: Mapped[float | None] = mapped_column(Double)
    garmin_metrics: Mapped[dict[str, float] | None] = mapped_column(JSONB(none_as_null=True))
    relative_stream: Mapped[dict[str, object] | None] = mapped_column(JSONB)
    tags: Mapped[list[str]] = mapped_column(JSONB)
    rpe: Mapped[int | None] = mapped_column(SmallInteger)
    interval_rpe: Mapped[list[dict[str, object]] | None] = mapped_column(JSONB)
    auto_share_blocked: Mapped[bool] = mapped_column(Boolean, server_default=FetchedValue())
    exclude_from_analytics: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default=FetchedValue()
    )
    analytics_threshold_date: Mapped[date | None] = mapped_column(Date)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class ActivitySegmentLap(Base):
    """A multi-sport stage (Swim, T1, Bike, T2, Run) of one parent activity."""

    __tablename__ = "activity_segment_laps"
    __table_args__ = (
        UniqueConstraint("activity_id", "position"),
        ForeignKeyConstraint(
            ["activity_id", "owner_id"], ["activities.id", "activities.owner_id"],
            ondelete="CASCADE",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    activity_id: Mapped[UUID] = mapped_column()
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    position: Mapped[int] = mapped_column(Integer)
    sport: Mapped[str] = mapped_column(Text)
    start_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duration_sec: Mapped[float | None] = mapped_column(Double)
    distance_m: Mapped[float | None] = mapped_column(Double)


class ActivitySourceLink(Base):
    """Where an activity came from. ``private`` forbids automatic publishing."""

    __tablename__ = "activity_source_links"
    __table_args__ = (
        ForeignKeyConstraint(
            ["activity_id", "owner_id"], ["activities.id", "activities.owner_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["artifact_id", "owner_id"], ["raw_artifacts.id", "raw_artifacts.owner_id"],
            ondelete="SET NULL (artifact_id)",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    activity_id: Mapped[UUID] = mapped_column()
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    artifact_id: Mapped[UUID | None] = mapped_column()
    source: Mapped[str] = mapped_column(Text)
    format: Mapped[str | None] = mapped_column(Text)
    external_id: Mapped[str | None] = mapped_column(Text)
    provider_athlete: Mapped[str | None] = mapped_column(Text)
    attribution: Mapped[str | None] = mapped_column(Text)
    private: Mapped[bool] = mapped_column(Boolean)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class ActivitySample(Base):
    """One-second samples on the existing TimescaleDB hypertable."""

    __tablename__ = "activity_samples"
    activity_id: Mapped[UUID] = mapped_column(primary_key=True)
    sampled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), primary_key=True)
    power_w: Mapped[float | None] = mapped_column(Double)
    heart_rate_bpm: Mapped[float | None] = mapped_column(Double)
    speed_mps: Mapped[float | None] = mapped_column(Double)
    altitude_m: Mapped[float | None] = mapped_column(Double)
    lat: Mapped[float | None] = mapped_column(Double)
    lon: Mapped[float | None] = mapped_column(Double)
