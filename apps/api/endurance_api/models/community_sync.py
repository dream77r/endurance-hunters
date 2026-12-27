"""Per-athlete connections and minimal, destination-bound consent records."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import DateTime
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from endurance_api.core.db import Base


class Connection(Base):
    __tablename__ = "community_links"

    owner_id: Mapped[UUID] = mapped_column(primary_key=True)
    server: Mapped[str] = mapped_column(primary_key=True)
    secret: Mapped[bytes]
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    profile_id: Mapped[UUID | None]
    alias: Mapped[str | None]
    rules: Mapped[dict[str, dict[str, str]]] = mapped_column(JSONB, default=dict)
    courses: Mapped[dict[str, dict]] = mapped_column(JSONB, default=dict)
    efforts: Mapped[dict[str, list[str]]] = mapped_column(JSONB, default=dict)


class Delivery(Base):
    __tablename__ = "community_outbox"

    owner_id: Mapped[UUID] = mapped_column(primary_key=True)
    server: Mapped[str] = mapped_column(primary_key=True)
    profile_id: Mapped[UUID] = mapped_column(primary_key=True)
    challenge_id: Mapped[UUID] = mapped_column(primary_key=True)
    fingerprint: Mapped[str] = mapped_column(primary_key=True)
    kind: Mapped[str] = mapped_column(primary_key=True, default="distance")
    segment: Mapped[dict | None] = mapped_column(JSONB(none_as_null=True))
    proof: Mapped[bytes | None]
    activity_id: Mapped[UUID | None]
    timezone: Mapped[str | None]
    approved_digest: Mapped[str | None]
    status: Mapped[str]
    check_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
