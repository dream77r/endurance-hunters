"""Persistent gateway records. Raw credentials have no mapped field."""

from datetime import datetime
from typing import Any
from uuid import UUID

from sqlalchemy import (
    DateTime,
    FetchedValue,
    ForeignKey,
    ForeignKeyConstraint,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import ARRAY, JSONB
from sqlalchemy.orm import Mapped, mapped_column

from endurance_api.core.db import Base


class GatewayRecord:
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=FetchedValue()
    )


class ApiToken(GatewayRecord, Base):
    __tablename__ = "api_tokens"
    __table_args__ = (UniqueConstraint("id", "owner_id"),)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    subject_athlete_id: Mapped[UUID | None] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE")
    )
    name: Mapped[str]
    token_prefix: Mapped[str]
    token_hash: Mapped[bytes] = mapped_column(unique=True)
    scopes: Mapped[list[str]] = mapped_column(ARRAY(Text))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class OAuthClient(GatewayRecord, Base):
    __tablename__ = "oauth_clients"
    name: Mapped[str]
    redirect_uris: Mapped[list[str]] = mapped_column(ARRAY(Text))


class AuthorizationCode(GatewayRecord, Base):
    __tablename__ = "oauth_authorization_codes"
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    client_id: Mapped[UUID] = mapped_column(ForeignKey("oauth_clients.id", ondelete="CASCADE"))
    code_hash: Mapped[bytes] = mapped_column(unique=True)
    code_challenge: Mapped[str]
    code_challenge_method: Mapped[str]
    scopes: Mapped[list[str]] = mapped_column(ARRAY(Text))
    redirect_uri: Mapped[str]
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PlanProposal(GatewayRecord, Base):
    __tablename__ = "ai_plan_proposals"
    __table_args__ = (
        ForeignKeyConstraint(
            ["plan_id", "owner_id"],
            ["macro_cycles.id", "macro_cycles.owner_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["token_id"],
            ["api_tokens.id"],
            ondelete="SET NULL (token_id)",
        ),
        ForeignKeyConstraint(
            ["applied_snapshot_id", "plan_id", "owner_id"],
            [
                "plan_revision_snapshots.id",
                "plan_revision_snapshots.plan_id",
                "plan_revision_snapshots.owner_id",
            ],
            ondelete="SET NULL (applied_snapshot_id)",
        ),
    )
    owner_id: Mapped[UUID]
    plan_id: Mapped[UUID]
    token_id: Mapped[UUID | None]
    applied_snapshot_id: Mapped[UUID | None]
    operation: Mapped[str]
    summary: Mapped[str]
    status: Mapped[str]
    diff_payload: Mapped[dict[str, Any]] = mapped_column(JSONB)
    guardrail_warnings: Mapped[list[str]] = mapped_column(JSONB)
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
