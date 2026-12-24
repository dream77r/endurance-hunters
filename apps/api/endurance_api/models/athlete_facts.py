"""Private athlete profile facts shared with the owner's own AI coach."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import Boolean, CheckConstraint, FetchedValue, ForeignKey, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from endurance_api.core.db import Base

FACT_CATEGORIES = (
    "health",
    "schedule",
    "life",
    "training",
    "communication",
    "other",
)


class AthleteFact(Base):
    """One durable fact the athlete wants their AI coach to remember."""

    __tablename__ = "athlete_facts"
    __table_args__ = (
        CheckConstraint(
            "category IN ('health', 'schedule', 'life', 'training', 'communication', 'other')",
            name="athlete_facts_category_check",
        ),
        CheckConstraint(
            "char_length(content) BETWEEN 1 AND 500",
            name="athlete_facts_content_check",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    category: Mapped[str] = mapped_column(Text)
    content: Mapped[str] = mapped_column(Text)
    active: Mapped[bool] = mapped_column(
        Boolean, default=True, server_default=text("true")
    )
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
    updated_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
