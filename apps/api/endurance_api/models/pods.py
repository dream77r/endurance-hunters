"""Training Pods: small invite-only accountability groups (2-6 athletes).

By schema, pods store no health metrics, GPS tracks, or raw performance numbers.
Members see only whether each partner completed their own daily plan (including
planned rest days) and optional short support notes.
"""

from __future__ import annotations

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    Date,
    FetchedValue,
    ForeignKey,
    SmallInteger,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from endurance_api.core.db import Base


class TrainingPod(Base):
    __tablename__ = "training_pods"
    __table_args__ = (CheckConstraint("max_members BETWEEN 2 AND 6"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    invite_code: Mapped[str] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text)
    goal_label: Mapped[str] = mapped_column(Text)
    target_race_date: Mapped[date | None] = mapped_column(Date)
    timezone: Mapped[str] = mapped_column(Text)
    max_members: Mapped[int] = mapped_column(SmallInteger, default=6)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class TrainingPodMember(Base):
    __tablename__ = "training_pod_members"
    __table_args__ = (UniqueConstraint("pod_id", "member_id"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    pod_id: Mapped[UUID] = mapped_column(ForeignKey("training_pods.id", ondelete="CASCADE"))
    member_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    display_name: Mapped[str] = mapped_column(Text)
    role: Mapped[str] = mapped_column(Text, default="member")
    joined_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class TrainingPodNote(Base):
    __tablename__ = "training_pod_notes"
    __table_args__ = (CheckConstraint("char_length(body) BETWEEN 1 AND 280"),)

    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    pod_id: Mapped[UUID] = mapped_column(ForeignKey("training_pods.id", ondelete="CASCADE"))
    author_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    local_date: Mapped[date] = mapped_column(Date)
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
