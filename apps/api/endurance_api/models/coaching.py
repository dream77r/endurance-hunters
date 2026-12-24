from uuid import UUID

from sqlalchemy import FetchedValue, ForeignKey, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from endurance_api.core.db import Base


class CoachAthleteLink(Base):
    __tablename__ = "coach_athlete_links"
    __table_args__ = (UniqueConstraint("athlete_id", "coach_id"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    athlete_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    coach_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    role: Mapped[str]
    can_read_health: Mapped[bool]
