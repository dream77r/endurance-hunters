"""Persistent planning data: cycles, blocks, workouts, thresholds and snapshots."""

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import (
    Date,
    Double,
    FetchedValue,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from endurance_api.core.db import Base


class MacroCycle(Base):
    """One athlete's season plan; the three periodization axes stay independent."""

    __tablename__ = "macro_cycles"
    __table_args__ = (UniqueConstraint("id", "owner_id"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    name: Mapped[str] = mapped_column(Text)
    goal: Mapped[str] = mapped_column(Text)
    experience: Mapped[str] = mapped_column(Text)
    season_structure: Mapped[str] = mapped_column(Text)
    intensity_distribution: Mapped[str] = mapped_column(Text)
    workout_focus: Mapped[str] = mapped_column(Text)
    start_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date] = mapped_column(Date)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
    updated_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class MesoBlock(Base):
    """A training block inside a macro cycle."""

    __tablename__ = "meso_blocks"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        UniqueConstraint("plan_id", "position"),
        ForeignKeyConstraint(
            ["plan_id", "owner_id"], ["macro_cycles.id", "macro_cycles.owner_id"],
            ondelete="CASCADE",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    plan_id: Mapped[UUID] = mapped_column()
    position: Mapped[int] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(Text)
    focus: Mapped[str] = mapped_column(Text)
    start_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date] = mapped_column(Date)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class PlannedWorkout(Base):
    """A scheduled workout with DSL, resolved totals and primary targets."""

    __tablename__ = "planned_workouts"
    __table_args__ = (
        UniqueConstraint("owner_id", "intervals_event_ref", name="workouts_intervals_ref"),
        UniqueConstraint("id", "owner_id"),
        ForeignKeyConstraint(
            ["plan_id", "owner_id"], ["macro_cycles.id", "macro_cycles.owner_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["meso_block_id", "owner_id"], ["meso_blocks.id", "meso_blocks.owner_id"],
            ondelete="SET NULL (meso_block_id)",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    plan_id: Mapped[UUID] = mapped_column()
    meso_block_id: Mapped[UUID | None] = mapped_column()
    scheduled_date: Mapped[date] = mapped_column(Date)
    sport: Mapped[str] = mapped_column(Text)
    name: Mapped[str] = mapped_column(Text)
    intervals_event_ref: Mapped[str | None] = mapped_column(Text)
    workout_dsl: Mapped[str] = mapped_column(Text)
    duration_sec: Mapped[float | None] = mapped_column(Double)
    distance_m: Mapped[float | None] = mapped_column(Double)
    target_power_watts: Mapped[float | None] = mapped_column(Double)
    target_pace_sec_km: Mapped[float | None] = mapped_column(Double)
    target_hr_bpm: Mapped[float | None] = mapped_column(Double)
    status: Mapped[str] = mapped_column(Text, server_default=FetchedValue())
    load_override_reason: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
    updated_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class ThresholdVersion(Base):
    """A dated threshold value.  New rows never rewrite the past by themselves."""

    __tablename__ = "threshold_versions"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        UniqueConstraint("owner_id", "metric", "effective_from"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    metric: Mapped[str] = mapped_column(Text)
    value: Mapped[float] = mapped_column(Double)
    effective_from: Mapped[date] = mapped_column(Date)
    source: Mapped[str | None] = mapped_column(Text)
    basis: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class PlanRevisionSnapshot(Base):
    """Full pre-mutation state of a plan, used by atomic undo."""

    __tablename__ = "plan_revision_snapshots"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        UniqueConstraint("id", "plan_id", "owner_id", name="snapshot_plan_owner"),
        ForeignKeyConstraint(
            ["plan_id", "owner_id"], ["macro_cycles.id", "macro_cycles.owner_id"],
            ondelete="CASCADE",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    plan_id: Mapped[UUID] = mapped_column()
    operation: Mapped[str] = mapped_column(Text)
    payload: Mapped[dict[str, object]] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class WorkoutMatch(Base):
    """Keep the revision even after restoring automatic matching."""

    __tablename__ = "workout_matches"
    __table_args__ = (
        ForeignKeyConstraint(["workout_id", "owner_id"],
                             ["planned_workouts.id", "planned_workouts.owner_id"],
                             ondelete="CASCADE"),
        ForeignKeyConstraint(["activity_id", "owner_id"],
                             ["activities.id", "activities.owner_id"], ondelete="CASCADE"),
    )
    workout_id: Mapped[UUID] = mapped_column(primary_key=True)
    owner_id: Mapped[UUID]
    activity_id: Mapped[UUID | None] = mapped_column(unique=True)
    revision: Mapped[UUID]
    mode: Mapped[str]
    timezone: Mapped[str]
