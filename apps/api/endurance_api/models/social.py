"""Social storage: privacy zones, public cards, clubs, challenges and surveys.

A public card never points at raw samples.  It stores only the clipped track and
only the fields listed here; sleep, HRV, resting heart rate, daily stress and
morning check-ins are absent by schema, not by omission in a serializer.
"""

from datetime import date, datetime
from uuid import UUID

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Date,
    DateTime,
    Double,
    FetchedValue,
    ForeignKey,
    ForeignKeyConstraint,
    Integer,
    SmallInteger,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from endurance_api.core.db import Base


class PrivacyZone(Base):
    """A home/work disk removed from every published track."""

    __tablename__ = "privacy_zones"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        CheckConstraint("radius_m > 0"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    label: Mapped[str] = mapped_column(Text)
    lat: Mapped[float] = mapped_column(Double)
    lon: Mapped[float] = mapped_column(Double)
    radius_m: Mapped[float] = mapped_column(Double)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class Club(Base):
    """A group with one IANA timezone; challenge dates are local to it."""

    __tablename__ = "clubs"
    __table_args__ = (UniqueConstraint("id", "owner_id"),)
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    slug: Mapped[str] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text)
    timezone: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class ClubMembership(Base):
    __tablename__ = "club_memberships"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        UniqueConstraint("club_id", "member_id"),
        ForeignKeyConstraint(
            ["club_id", "owner_id"], ["clubs.id", "clubs.owner_id"],
            ondelete="CASCADE",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column()
    club_id: Mapped[UUID] = mapped_column()
    member_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    role: Mapped[str] = mapped_column(Text, server_default=FetchedValue())
    joined_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class Challenge(Base):
    """One scoring mode, optionally with a reward for finishers."""

    __tablename__ = "challenges"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        ForeignKeyConstraint(
            ["club_id", "owner_id"], ["clubs.id", "clubs.owner_id"],
            ondelete="CASCADE",
        ),
        CheckConstraint("ends_on >= starts_on"),
        CheckConstraint(
            "mode NOT IN ('mono_sport_distance','mono_sport_elevation') OR sport_filter IS NOT NULL"
        ),
        CheckConstraint(
            "reward_type <> 'promo_code' OR reward_code_template IS NOT NULL"
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    club_id: Mapped[UUID | None] = mapped_column()
    pilot_key: Mapped[str | None] = mapped_column(Text)
    scope: Mapped[str] = mapped_column(Text)
    scoring: Mapped[str] = mapped_column(Text)
    timezone: Mapped[str] = mapped_column(Text)
    daily_target: Mapped[float | None] = mapped_column(Double)
    slug: Mapped[str] = mapped_column(Text, unique=True)
    name: Mapped[str] = mapped_column(Text)
    description: Mapped[str | None] = mapped_column(Text)
    mode: Mapped[str] = mapped_column(Text)
    sport_filter: Mapped[str | None] = mapped_column(Text)
    indoor_allowed: Mapped[bool] = mapped_column(Boolean, server_default=FetchedValue())
    target_value: Mapped[float] = mapped_column(Double)
    require_device_file: Mapped[bool] = mapped_column(Boolean, server_default=FetchedValue())
    reward_type: Mapped[str | None] = mapped_column(Text)
    reward_code_template: Mapped[str | None] = mapped_column(Text)
    draw_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    starts_on: Mapped[date] = mapped_column(Date)
    ends_on: Mapped[date] = mapped_column(Date)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class ChallengeLevel(Base):
    """Optional days threshold for an ``active_days`` challenge."""

    __tablename__ = "challenge_levels"
    __table_args__ = (
        ForeignKeyConstraint(
            ["challenge_id", "owner_id"], ["challenges.id", "challenges.owner_id"],
            ondelete="CASCADE",
        ),
    )
    challenge_id: Mapped[UUID] = mapped_column(primary_key=True)
    days: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[UUID] = mapped_column()


class ChallengeAward(Base):
    """A digital level earned once per athlete and challenge.

    The primary key is the idempotency guard: retries and recomputes can only
    insert the same award once.
    """

    __tablename__ = "challenge_awards"
    __table_args__ = (
        ForeignKeyConstraint(
            ["challenge_id", "athlete_id"],
            ["challenge_entries.challenge_id", "challenge_entries.athlete_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["challenge_id", "days"], ["challenge_levels.challenge_id", "challenge_levels.days"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["challenge_id", "owner_id"], ["challenges.id", "challenges.owner_id"],
            ondelete="CASCADE",
        ),
    )
    challenge_id: Mapped[UUID] = mapped_column(primary_key=True)
    athlete_id: Mapped[UUID] = mapped_column(primary_key=True)
    days: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[UUID] = mapped_column()
    awarded_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class PublicActivityCard(Base):
    """The shareable card of one activity: clipped track and no diary fields."""

    __tablename__ = "public_activity_cards"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        UniqueConstraint("activity_id", "owner_id"),
        ForeignKeyConstraint(
            ["activity_id", "owner_id"], ["activities.id", "activities.owner_id"],
            ondelete="CASCADE",
        ),
        ForeignKeyConstraint(
            ["club_id", "owner_id"],
            ["club_memberships.club_id", "club_memberships.member_id"],
            ondelete="SET NULL (club_id)",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column()
    activity_id: Mapped[UUID] = mapped_column()
    club_id: Mapped[UUID | None] = mapped_column()
    caption: Mapped[str | None] = mapped_column(Text)
    clipped_track: Mapped[list[dict[str, object]]] = mapped_column(JSONB)
    published_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class ChallengeEntry(Base):
    __tablename__ = "challenge_entries"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        UniqueConstraint("challenge_id", "athlete_id"),
        ForeignKeyConstraint(
            ["challenge_id", "owner_id"], ["challenges.id", "challenges.owner_id"],
            ondelete="CASCADE",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column()
    challenge_id: Mapped[UUID] = mapped_column()
    athlete_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    nickname: Mapped[str | None] = mapped_column(String(32))
    sponsor_consent: Mapped[bool] = mapped_column(Boolean, server_default=FetchedValue())
    progress_value: Mapped[float] = mapped_column(Double, server_default=FetchedValue())
    completed: Mapped[bool] = mapped_column(Boolean, server_default=FetchedValue())
    unlocked_promo_code: Mapped[str | None] = mapped_column(Text)
    unlocked_certificate_id: Mapped[UUID | None] = mapped_column()
    joined_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
    updated_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class ChallengeMark(Base):
    __tablename__ = "challenge_marks"
    __table_args__ = (
        ForeignKeyConstraint(
            ["challenge_id", "athlete_id"],
            ["challenge_entries.challenge_id", "challenge_entries.athlete_id"],
            ondelete="CASCADE",
        ),
    )
    challenge_id: Mapped[UUID] = mapped_column(primary_key=True)
    athlete_id: Mapped[UUID] = mapped_column(primary_key=True)
    day: Mapped[date] = mapped_column(Date, primary_key=True)
    value: Mapped[float] = mapped_column(Double)


class UserAchievement(Base):
    __tablename__ = "user_achievements"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        UniqueConstraint("owner_id", "achievement_key", "awarded_on"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    achievement_key: Mapped[str] = mapped_column(Text)
    category: Mapped[str] = mapped_column(Text)
    awarded_on: Mapped[date] = mapped_column(Date)
    details: Mapped[dict[str, object]] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
    occurrence_id: Mapped[str | None] = mapped_column(Text)
    points: Mapped[int] = mapped_column(Integer, server_default=FetchedValue(), default=0)
    kind: Mapped[str] = mapped_column(Text, server_default=FetchedValue(), default="legacy")
    source: Mapped[str] = mapped_column(Text, server_default=FetchedValue(), default="legacy")
    updated_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class AchievementSettings(Base):
    """Athlete-controlled progression preferences. No data is inferred."""

    __tablename__ = "achievement_settings"
    __table_args__ = (CheckConstraint("weekly_target_days BETWEEN 2 AND 5"),)
    owner_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    weekly_target_days: Mapped[int] = mapped_column(SmallInteger, server_default=FetchedValue())
    telegram_opt_in: Mapped[bool] = mapped_column(Boolean, server_default=FetchedValue())
    in_app_enabled: Mapped[bool] = mapped_column(Boolean, server_default=FetchedValue())
    updated_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class AchievementRestDay(Base):
    """An explicit rest day confirmation; only counted for weeks with a plan."""

    __tablename__ = "achievement_rest_days"
    owner_id: Mapped[UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    local_date: Mapped[date] = mapped_column(Date, primary_key=True)
    confirmed_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class AchievementNotification(Base):
    """One grouped in-app moment for genuine live awards."""

    __tablename__ = "achievement_notifications"
    __table_args__ = (
        UniqueConstraint("owner_id", "moment_key"),
        UniqueConstraint("id", "owner_id"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    moment_key: Mapped[str] = mapped_column(Text)
    payload: Mapped[dict[str, object]] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PostWorkoutSurvey(Base):
    """Nolio-style micro-survey: one row per activity of its owner."""

    __tablename__ = "post_workout_surveys"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        UniqueConstraint("activity_id", "owner_id"),
        ForeignKeyConstraint(
            ["activity_id", "owner_id"], ["activities.id", "activities.owner_id"],
            ondelete="CASCADE",
        ),
        CheckConstraint("rpe BETWEEN 1 AND 10"),
        CheckConstraint("feel BETWEEN 1 AND 5"),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column()
    activity_id: Mapped[UUID] = mapped_column()
    rpe: Mapped[int] = mapped_column(SmallInteger)
    feel: Mapped[int] = mapped_column(SmallInteger)
    pain_flag: Mapped[bool] = mapped_column(Boolean, server_default=FetchedValue())
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
    updated_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class WorkoutFeedbackMessage(Base):
    """Coach-athlete thread attached to one activity."""

    __tablename__ = "workout_feedback_messages"
    __table_args__ = (
        UniqueConstraint("id", "owner_id"),
        ForeignKeyConstraint(
            ["activity_id", "owner_id"], ["activities.id", "activities.owner_id"],
            ondelete="CASCADE",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    owner_id: Mapped[UUID] = mapped_column()
    activity_id: Mapped[UUID] = mapped_column()
    sender_id: Mapped[UUID] = mapped_column(ForeignKey("users.id"))
    body: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())


class CoachShowcaseEntry(Base):
    """A verified progress metric an athlete agrees to show on a coach page."""

    __tablename__ = "coach_showcase_entries"
    __table_args__ = (
        UniqueConstraint("id", "athlete_id"),
        UniqueConstraint("athlete_id", "coach_id", "metric_label"),
        ForeignKeyConstraint(
            ["athlete_id", "coach_id"],
            ["coach_athlete_links.athlete_id", "coach_athlete_links.coach_id"],
            ondelete="CASCADE",
        ),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, server_default=FetchedValue())
    athlete_id: Mapped[UUID] = mapped_column()
    coach_id: Mapped[UUID] = mapped_column()
    headline: Mapped[str] = mapped_column(Text)
    metric_label: Mapped[str] = mapped_column(Text)
    anonymized: Mapped[bool] = mapped_column(Boolean, server_default=FetchedValue())
    consent_showcase: Mapped[bool] = mapped_column(Boolean, server_default=FetchedValue())
    created_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
    updated_at: Mapped[datetime] = mapped_column(server_default=FetchedValue())
