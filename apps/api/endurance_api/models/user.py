from uuid import UUID

from sqlalchemy import FetchedValue
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from endurance_api.core.db import Base


class User(Base):
    __tablename__ = "users"
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    email: Mapped[str | None] = mapped_column(unique=True)
    password_hash: Mapped[str | None]
    telegram_subject: Mapped[str | None] = mapped_column(unique=True)
    display_name: Mapped[str | None]
    telegram_username: Mapped[str | None]
    timezone: Mapped[str | None]
    target_preferences: Mapped[dict[str, str]] = mapped_column(
        JSONB, server_default=FetchedValue(), default=dict
    )
