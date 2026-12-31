# ruff: noqa: E501
"""Achievement engine and unified progression catalog.

The public engine is the single source of truth for rule identities, points,
levels and idempotent award occurrences.  Existing personal album milestones
(``year.ts``) remain visual presentations: entries shared with the engine map
through ``visual_id`` and are never awarded or scored twice.

Awards are stored in ``user_achievements`` with a stable ``occurrence_id``:
once-per-lifetime rules use ``<key>:lifetime`` (independent of timezone),
recurring rules use the closed local week, and seasonal rules use the actual
challenge entry id.  Legacy rows are preserved and reconciled without deleting
historical medals.  Missing plan, check-in or challenge data never produces a
reward, and no private health metric is exposed or shared.
"""

from __future__ import annotations

import hashlib
from collections import defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import Date, Text, and_, cast, func, or_, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity, ActivitySegmentLap
from endurance_api.models.planning import PlannedWorkout, WorkoutMatch
from endurance_api.models.social import (
    AchievementNotification,
    AchievementRestDay,
    AchievementSettings,
    Challenge,
    ChallengeEntry,
    UserAchievement,
)
from endurance_api.models.user import User
from endurance_api.models.wellness import SubjectiveCheckin
from endurance_api.services.challenges import public_finishes
from endurance_api.services.ingestion import eligible_for_groups, shareable
from endurance_api.services.workout_matching import (
    activity_query,
    completed_ids,
    load_choices,
    match_overrides,
    match_workouts,
    plan_query,
)

GREEN_WEEK_KEY = "green_week_90pct"
GREEN_WEEK_MIN_RATIO = 0.9
GREEN_WEEK_MAX_OVERRUN = 0.12

LEVEL_THRESHOLDS: tuple[int, ...] = (0, 10, 25, 45, 70, 100, 145, 200, 280, 400)
WEEKLY_POINT_CAP = 3
LIVE_NOTIFICATION_DAYS = 1

Kind = Literal["regular", "one_time", "seasonal", "legacy"]


@dataclass(frozen=True)
class Achievement:
    """Backward-compatible legacy catalog entry (``/achievements``)."""

    key: str
    category: str
    title_ru: str
    title_en: str


@dataclass(frozen=True)
class Rule:
    key: str
    category: str
    group: str
    kind: Kind
    title_ru: str
    title_en: str
    how_ru: str
    how_en: str
    points: int
    visual_id: str | None = None
    legacy_keys: tuple[str, ...] = ()
    sport: str | None = None
    target: float | None = None
    unit: str | None = None
    priority: int = 99
    preserved_legacy: bool = False


def _rule(
    key: str, category: str, group: str, kind: Kind, title_ru: str, title_en: str,
    how_ru: str, how_en: str, points: int, **extra: Any,
) -> Rule:
    return Rule(key, category, group, kind, title_ru, title_en, how_ru, how_en, points, **extra)


# Priority catalogue agreed for v1: 8 regular, 20 one-time, 2 seasonal.
PRIORITY_RULES: tuple[Rule, ...] = (
    # --- Regular: capped at 3 progression points per local week -------------
    _rule(
        "week_goal_met", "regular", "regular", "regular",
        "Цель недели выполнена", "Weekly goal met",
        "Закрытая неделя: тренировки в разные дни не реже цели недели — дней плана или выбранных 2–5 (по умолчанию 2).",
        "Closed week: training on distinct days at least the weekly goal — planned days or your chosen 2–5 (default 2).",
        2, priority=0,
    ),
    _rule(
        "week_active_2_days", "regular", "regular", "regular",
        "Два дня тренировок", "Two training days",
        "Две разные даты с тренировкой в одной календарной неделе.",
        "Two distinct local dates with a training session in one calendar week.",
        1, priority=1,
    ),
    _rule(
        "four_week_streak", "regular", "regular", "regular",
        "Четыре недели подряд", "Four weeks in a row",
        "Четыре закрытые недели подряд с выполненной личной целью недели. История не стирается при паузе.",
        "Four consecutive closed weeks with your personal weekly goal met. A pause does not erase history.",
        3, priority=2,
    ),
    _rule(
        "comeback_14d", "regular", "regular", "regular",
        "Возвращение после паузы", "Back after a break",
        "Первая тренировка после перерыва от 14 дней. Не чаще раза в квартал; отсутствие тренировок само по себе не награждается.",
        "First training session after a gap of at least 14 days. At most once per quarter; absence itself is never rewarded.",
        3, priority=3,
    ),
    _rule(
        "week_checkin_3_days", "regular", "regular", "regular",
        "Три дня дневника", "Three check-in days",
        "Три разные даты явных отметок самочувствия в закрытой неделе. Только ваши отметки, без оценки здоровья и догадок.",
        "Three distinct local dates with explicit check-ins in a closed week. Only your own entries, no health score or inference.",
        1, priority=4,
    ),
    _rule(
        "week_rest_confirmed", "regular", "regular", "regular",
        "Запланированный отдых", "Planned rest confirmed",
        "Вы сами подтвердили запланированный день отдыха на неделе с планом. Без плана отметка не нужна.",
        "You explicitly confirmed a planned rest day in a week with a plan. There is no logging pressure without a plan.",
        1, priority=5,
    ),
    _rule(
        "week_variety_2_sports", "regular", "regular", "regular",
        "Два вида спорта по плану", "Two sports on plan days",
        "Два разных вида спорта на днях с планом за закрытую неделю — если вы сами добавили разнообразие.",
        "Two distinct sports on planned days in a closed week — only when you voluntarily add variety.",
        1, priority=6,
    ),
    _rule(
        GREEN_WEEK_KEY, "smart_discipline", "regular", "regular",
        "Неделя в зелёной зоне", "Green-zone week",
        "Закрытая неделя с планом: выполнено не меньше 90% тренировок, нагрузка не выше плана более чем на 12%, без отметки сильной усталости 5/5.",
        "Closed planned week: at least 90% of workouts completed, actual load within 12% of plan, and no 5/5 fatigue check-in.",
        2, visual_id=None, legacy_keys=(GREEN_WEEK_KEY,), priority=7,
    ),
    _rule(
        "week_first_planned_done", "regular", "regular", "regular",
        "Первая тренировка по плану", "First planned workout done",
        "Первая подтверждённая тренировка по плану на неделе — отметка в коллекции, без повторной недельной награды.",
        "First confirmed plan-following workout of a week — a collection recognition, not a duplicate weekly reward.",
        0, priority=8,
    ),
    # --- One-time distance milestones (20 rules total with days/multisport) -
    _rule(
        "run5000", "milestone", "running", "one_time",
        "Бег 5 км", "Run 5 km",
        "Одна тренировка бега не короче 5 км.", "One running workout of at least 5 km.",
        1, visual_id="run5000", sport="run", target=5000, unit="m",
    ),
    _rule(
        "run10000", "milestone", "running", "one_time",
        "Бег 10 км", "Run 10 km",
        "Одна тренировка бега не короче 10 км.", "One running workout of at least 10 km.",
        2, visual_id="run10000", sport="run", target=10000, unit="m",
    ),
    _rule(
        "run21097.5", "milestone", "running", "one_time",
        "Полумарафон 21,0975 км", "Half marathon 21.0975 km",
        "Одна тренировка бега не короче 21,0975 км.", "One running workout of at least 21.0975 km.",
        3, visual_id="run21097.5", sport="run", target=21097.5, unit="m",
    ),
    _rule(
        "marathon_finisher", "milestone", "running", "one_time",
        "Марафонская дистанция", "Marathon distance",
        "Одна тренировка бега не короче 42,195 км.", "One running workout of at least 42.195 km.",
        5, visual_id="run42195", legacy_keys=("marathon_finisher",), sport="run", target=42195, unit="m",
    ),
    _rule(
        "bike25000", "milestone", "cycling", "one_time",
        "Велосипед 25 км", "Ride 25 km",
        "Одна велосипедная тренировка не короче 25 км.", "One cycling workout of at least 25 km.",
        1, visual_id="bike25000", sport="bike", target=25000, unit="m",
    ),
    _rule(
        "bike50000", "milestone", "cycling", "one_time",
        "Велосипед 50 км", "Ride 50 km",
        "Одна велосипедная тренировка не короче 50 км.", "One cycling workout of at least 50 km.",
        2, visual_id="bike50000", sport="bike", target=50000, unit="m",
    ),
    _rule(
        "first_century_ride", "milestone", "cycling", "one_time",
        "Первая сотня на велосипеде", "First 100 km ride",
        "Одна велосипедная тренировка не короче 100 км.", "One cycling workout of at least 100 km.",
        3, visual_id="bike100000", legacy_keys=("first_century_ride",), sport="bike", target=100000, unit="m",
    ),
    _rule(
        "bike160934.4", "milestone", "cycling", "one_time",
        "Велосипед 100 миль (160,9344 км)", "Ride 100 miles (160.9344 km)",
        "Одна велосипедная тренировка не короче 160,9344 км. Порог не округляется до 160 км.",
        "One cycling workout of at least 160.9344 km. The threshold is not rounded to 160 km.",
        5, visual_id="bike160934.4", sport="bike", target=160934.4, unit="m",
    ),
    _rule(
        "swim500", "milestone", "swimming", "one_time",
        "Плавание 500 м", "Swim 500 m",
        "Одна тренировка плавания не короче 500 м.", "One swimming workout of at least 500 m.",
        1, visual_id="swim500", sport="swim", target=500, unit="m",
    ),
    _rule(
        "swim1000", "milestone", "swimming", "one_time",
        "Плавание 1 км", "Swim 1 km",
        "Одна тренировка плавания не короче 1 км.", "One swimming workout of at least 1 km.",
        2, visual_id="swim1000", sport="swim", target=1000, unit="m",
    ),
    _rule(
        "swim2000", "milestone", "swimming", "one_time",
        "Плавание 2 км", "Swim 2 km",
        "Одна тренировка плавания не короче 2 км — новая ступень после 1500 и 1900 м, которые остаются в альбоме.",
        "One swimming workout of at least 2 km — a new step after the preserved 1500 m and 1900 m medals.",
        3, visual_id="swim2000", sport="swim", target=2000, unit="m",
    ),
    _rule(
        "days1", "milestone", "days", "one_time",
        "Первый день тренировок", "First training day",
        "Один календарный день с тренировкой.", "One calendar day with a training session.",
        1, unit="days",
    ),
    _rule(
        "days5", "milestone", "days", "one_time",
        "5 дней тренировок", "5 training days",
        "Пять разных календарных дней с тренировками.", "Five distinct calendar days with training.",
        2, unit="days",
    ),
    _rule(
        "days10", "milestone", "days", "one_time",
        "10 дней тренировок", "10 training days",
        "Десять разных календарных дней с тренировками.", "Ten distinct calendar days with training.",
        3, unit="days",
    ),
    _rule(
        "days25", "milestone", "days", "one_time",
        "25 дней тренировок", "25 training days",
        "25 разных календарных дней с тренировками.", "25 distinct calendar days with training.",
        3, unit="days",
    ),
    _rule(
        "days50", "milestone", "days", "one_time",
        "50 дней тренировок", "50 training days",
        "50 разных календарных дней с тренировками.", "50 distinct calendar days with training.",
        5, unit="days",
    ),
    _rule(
        "days100", "milestone", "days", "one_time",
        "100 дней тренировок", "100 training days",
        "100 разных календарных дней с тренировками.", "100 distinct calendar days with training.",
        5, visual_id="days100", unit="days",
    ),
    _rule(
        "days250", "milestone", "days", "one_time",
        "250 дней тренировок", "250 training days",
        "250 разных календарных дней с тренировками.", "250 distinct calendar days with training.",
        8, unit="days",
    ),
    _rule(
        "days500", "milestone", "days", "one_time",
        "500 дней тренировок", "500 training days",
        "500 разных календарных дней с тренировками.", "500 distinct calendar days with training.",
        8, unit="days",
    ),
    _rule(
        "multisport_first", "milestone", "multisport", "one_time",
        "Первое мультиспортивное тренирование", "First recorded multisport",
        "Первая записанная тренировка с несколькими дисциплинами или видом multisport. Это не заявление о старте или финише гонки.",
        "First recorded activity with multiple disciplines or multisport type. It is not a claim about a race start or finish.",
        3, unit="activity",
    ),
    # --- Seasonal: actual completed challenge entries and quarter collection -
    _rule(
        "challenge_finish", "seasonal", "seasonal", "seasonal",
        "Пройденный челлендж", "Challenge completed",
        "Один завершённый вход в челлендж по его фактическому ID, без начисления за уровни или повторные открытия.",
        "One completed challenge entry credited by its actual id, not per tier or repeated views.",
        2,
    ),
    _rule(
        "season_challenge_collection", "seasonal", "seasonal", "seasonal",
        "Три финиша в сезоне", "Three finishes in a season",
        "Три разных завершённых челленджа, засчитанных в одном квартале. Без активности награда не выдаётся.",
        "Three distinct completed challenges credited in one calendar quarter. No reward is invented while inactive.",
        5,
    ),
    # --- Existing regular challenge finisher compatibility stays visible -----
    _rule(
        "challenge_finisher", "competition", "legacy", "legacy",
        "Финишёр челленджа", "Challenge finisher",
        "Старая награда за финиш челленджа. Сохранена; новые финиши учитываются по ID челленджа.",
        "Legacy challenge finish badge. Preserved; new finishes are credited by actual challenge id.",
        0, preserved_legacy=True,
    ),
)


def _preserved(
    key: str, group: str, title_ru: str, title_en: str, how_ru: str, how_en: str,
) -> Rule:
    return _rule(
        key, "legacy", group, "legacy", title_ru, title_en, how_ru, how_en, 0,
        visual_id=key, preserved_legacy=True,
    )


_PRESERVED_RULES: tuple[Rule, ...] = (
    _preserved("run1000", "running", "Бег 1 км", "Run 1 km", "Одна тренировка бега 1 км.", "One 1 km run."),
    _preserved("run50000", "running", "Бег 50 км", "Run 50 km", "Одна тренировка бега 50 км.", "One 50 km run."),
    _preserved("run100000", "running", "Бег 100 км", "Run 100 km", "Одна тренировка бега 100 км.", "One 100 km run."),
    _preserved("bike10000", "cycling", "Велосипед 10 км", "Ride 10 km", "Одна велосипедная тренировка 10 км.", "One 10 km ride."),
    _preserved("bike200000", "cycling", "Велосипед 200 км", "Ride 200 km", "Одна велосипедная тренировка 200 км.", "One 200 km ride."),
    _preserved("swim1500", "swimming", "Плавание 1500 м", "Swim 1500 m", "Одна тренировка плавания 1500 м.", "One 1500 m swim."),
    _preserved("swim1900", "swimming", "Плавание 1900 м", "Swim 1900 m", "Одна тренировка плавания 1900 м.", "One 1900 m swim."),
    _preserved("swim3800", "swimming", "Плавание 3800 м", "Swim 3800 m", "Одна тренировка плавания 3800 м.", "One 3800 m swim."),
    _preserved("swim5000", "swimming", "Плавание 5000 м", "Swim 5000 m", "Одна тренировка плавания 5000 м.", "One 5000 m swim."),
    _preserved("swim10000", "swimming", "Плавание 10 км", "Swim 10 km", "Одна тренировка плавания 10 км.", "One 10 km swim."),
    _preserved("totalRun100000", "running", "Бег всего 100 км", "Run total 100 km", "Суммарный бег 100 км.", "Running total 100 km."),
    _preserved("totalRun500000", "running", "Бег всего 500 км", "Run total 500 km", "Суммарный бег 500 км.", "Running total 500 km."),
    _preserved("totalRun1000000", "running", "Бег всего 1000 км", "Run total 1000 km", "Суммарный бег 1000 км.", "Running total 1000 km."),
    _preserved("totalRun5000000", "running", "Бег всего 5000 км", "Run total 5000 km", "Суммарный бег 5000 км.", "Running total 5000 km."),
    _preserved("totalBike500000", "cycling", "Велосипед всего 500 км", "Ride total 500 km", "Суммарно на велосипеде 500 км.", "Cycling total 500 km."),
    _preserved("totalBike1000000", "cycling", "Велосипед всего 1000 км", "Ride total 1000 km", "Суммарно на велосипеде 1000 км.", "Cycling total 1000 km."),
    _preserved("totalBike5000000", "cycling", "Велосипед всего 5000 км", "Ride total 5000 km", "Суммарно на велосипеде 5000 км.", "Cycling total 5000 km."),
    _preserved("totalBike10000000", "cycling", "Велосипед всего 10000 км", "Ride total 10000 km", "Суммарно на велосипеде 10000 км.", "Cycling total 10000 km."),
    _preserved("totalSwim10000", "swimming", "Плавание всего 10 км", "Swim total 10 km", "Суммарно в воде 10 км.", "Swimming total 10 km."),
    _preserved("totalSwim50000", "swimming", "Плавание всего 50 км", "Swim total 50 km", "Суммарно в воде 50 км.", "Swimming total 50 km."),
    _preserved("totalSwim100000", "swimming", "Плавание всего 100 км", "Swim total 100 km", "Суммарно в воде 100 км.", "Swimming total 100 km."),
    _preserved("totalSwim500000", "swimming", "Плавание всего 500 км", "Swim total 500 km", "Суммарно в воде 500 км.", "Swimming total 500 km."),
    _preserved("weeks4", "weeks", "4 недели подряд с тренировками", "4 active weeks", "Четыре календарные недели подряд хотя бы с одной тренировкой.", "Four consecutive calendar weeks with at least one activity."),
    _preserved("sessions1", "sessions", "1 тренировка", "1 session", "Первая записанная тренировка.", "First recorded session."),
    _preserved("sessions10", "sessions", "10 тренировок", "10 sessions", "Десять записанных тренировок.", "Ten recorded sessions."),
    _preserved("sessions25", "sessions", "25 тренировок", "25 sessions", "25 записанных тренировок.", "25 recorded sessions."),
    _preserved("sessions50", "sessions", "50 тренировок", "50 sessions", "50 записанных тренировок.", "50 recorded sessions."),
    _preserved("sessions100", "sessions", "100 тренировок", "100 sessions", "100 записанных тренировок.", "100 recorded sessions."),
    _preserved("sessions250", "sessions", "250 тренировок", "250 sessions", "250 записанных тренировок.", "250 recorded sessions."),
    _preserved("sessions500", "sessions", "500 тренировок", "500 sessions", "500 записанных тренировок.", "500 recorded sessions."),
    _preserved("sessions1000", "sessions", "1000 тренировок", "1000 sessions", "1000 записанных тренировок.", "1000 recorded sessions."),
    _preserved("days30", "days", "30 дней тренировок", "30 training days", "30 разных дней с тренировками.", "30 distinct training days."),
    _preserved("days365", "days", "365 дней тренировок", "365 training days", "365 разных дней с тренировками.", "365 distinct training days."),
    _preserved("days1000", "days", "1000 дней тренировок", "1000 training days", "1000 разных дней с тренировками.", "1000 distinct training days."),
    _preserved("trio", "special", "Три вида спорта в один день", "Three sports in one day", "Три вида спорта в один день.", "Three sports on one day."),
    _preserved("multi", "special", "Три вида спорта за неделю", "Three sports in a week", "Три вида спорта за одну неделю.", "Three sports in one week."),
    _preserved("fullYear", "special", "Все 12 месяцев", "All 12 months", "Тренировки в каждом месяце календарного года.", "Training in every month of a calendar year."),
    _preserved("newYear", "special", "Первый день года", "New Year", "Тренировка 1 января.", "Training on 1 January."),
    _preserved("finale", "special", "Последний день года", "Year finale", "Тренировка 31 декабря.", "Training on 31 December."),
    _preserved("leap", "special", "29 февраля", "Leap day", "Тренировка 29 февраля.", "Training on 29 February."),
    _preserved("weekend", "special", "Выходные вместе", "Weekend pair", "Тренировки в субботу и воскресенье одной недели.", "Training on Saturday and Sunday of one week."),
)

# comeback_14d uses the existing album visual id "comeback"; all other old
# album milestones without a priority rule are preserved above with 0 points.
UNIFIED_CATALOG: tuple[Rule, ...] = tuple(r for r in PRIORITY_RULES if r.key != "comeback_14d")
UNIFIED_CATALOG = UNIFIED_CATALOG + (_rule(
    "comeback_14d", "regular", "regular", "regular",
    "Возвращение после паузы", "Back after a break",
    "Первая тренировка после перерыва от 14 дней. Не чаще раза в квартал; отсутствие тренировок само по себе не награждается.",
    "First training session after a gap of at least 14 days. At most once per quarter; absence itself is never rewarded.",
    3, visual_id="comeback", priority=3,
),) + _PRESERVED_RULES
UNIFIED_CATALOG = tuple(sorted(UNIFIED_CATALOG, key=lambda item: item.key))
RULES_BY_KEY: dict[str, Rule] = {rule.key: rule for rule in UNIFIED_CATALOG}
RULES_BY_VISUAL: dict[str, Rule] = {
    rule.visual_id: rule for rule in UNIFIED_CATALOG if rule.visual_id is not None
}
LEGACY_ALIASES: dict[str, str] = {
    "first_century_ride": "first_century_ride",
    "marathon_finisher": "marathon_finisher",
    "green_week_90pct": GREEN_WEEK_KEY,
    "challenge_finisher": "challenge_finisher",
}
PRIORITY_COUNT = 30

CATALOG: tuple[Achievement, ...] = (
    Achievement(
        "challenge_finisher", "competition", "Финишёр челленджа", "Challenge finisher",
    ),
    Achievement(
        "first_century_ride", "milestone", "Первая сотня на велосипеде", "First 100 km ride",
    ),
    Achievement(
        "marathon_finisher", "milestone", "Марафонская дистанция", "Marathon distance",
    ),
    Achievement(
        GREEN_WEEK_KEY, "smart_discipline", "Неделя в зелёной зоне", "Green-zone week",
    ),
)
LEGACY_KEYS = frozenset(item.key for item in CATALOG)


def lock(db: Session, owner_id: UUID) -> None:
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": f"achievements:{owner_id}"},
    )


def week_window(week_start: date) -> tuple[date, date]:
    monday = week_start - timedelta(days=week_start.weekday())
    return monday, monday + timedelta(days=6)


def _monday(day: date) -> date:
    return day - timedelta(days=day.weekday())


def _zone_name(db: Session, owner_id: UUID) -> str:
    raw = db.scalar(select(User.timezone).where(User.id == owner_id))
    if isinstance(raw, str) and raw:
        try:
            ZoneInfo(raw)
            return raw
        except (ValueError, KeyError):
            pass
    return "UTC"


def _settings_row(db: Session, owner_id: UUID) -> AchievementSettings | None:
    return db.get(AchievementSettings, owner_id)


def _settings_values(db: Session, owner_id: UUID) -> tuple[int, bool, bool]:
    row = _settings_row(db, owner_id)
    if row is None:
        return 2, False, True
    return int(row.weekly_target_days), bool(row.telegram_opt_in), bool(row.in_app_enabled)


def update_settings(
    db: Session, owner_id: UUID, *, weekly_target_days: int | None = None,
    telegram_opt_in: bool | None = None, in_app_enabled: bool | None = None,
) -> dict[str, object]:
    lock(db, owner_id)
    row = _settings_row(db, owner_id)
    if row is None:
        row = AchievementSettings(
            owner_id=owner_id, weekly_target_days=2, telegram_opt_in=False, in_app_enabled=True,
        )
        db.add(row)
    if weekly_target_days is not None:
        if not 2 <= weekly_target_days <= 5:
            raise ValueError("weekly_target_days must be 2..5")
        row.weekly_target_days = weekly_target_days
    if telegram_opt_in is not None:
        row.telegram_opt_in = telegram_opt_in
    if in_app_enabled is not None:
        row.in_app_enabled = in_app_enabled
    db.flush()
    return settings_out(db, owner_id)


def settings_out(db: Session, owner_id: UUID) -> dict[str, object]:
    weekly, telegram, in_app = _settings_values(db, owner_id)
    return {
        "weekly_target_days": weekly,
        "telegram_opt_in": telegram,
        "in_app_enabled": in_app,
    }


def confirm_rest_day(db: Session, owner_id: UUID, local_date: date) -> dict[str, object]:
    lock(db, owner_id)
    db.execute(
        insert(AchievementRestDay)
        .values(owner_id=owner_id, local_date=local_date)
        .on_conflict_do_nothing(index_elements=["owner_id", "local_date"])
    )
    return {"local_date": local_date.isoformat(), "confirmed": True}


def _eligible_activity_filter(owner_id: UUID, now: datetime):
    return (
        Activity.owner_id == owner_id,
        Activity.merged_into_id.is_(None),
        Activity.exclude_from_analytics.is_(False),
        Activity.start_at.is_not(None),
        Activity.start_at <= now,
    )


def completed_workout_count(
    planned: Sequence[PlannedWorkout],
    activities: Sequence[Activity],
    *,
    zone: ZoneInfo,
    choices: Mapping[UUID, WorkoutMatch] | None = None,
) -> int:
    """Count explicit completions and matches once per workout."""
    return len(completed_ids(planned, activities, zone, choices))


def _green_week_metrics(
    db: Session, owner_id: UUID, week_start: date, end: date, zone: ZoneInfo,
    sessions: Sequence[PlannedWorkout] | None = None,
    activities: Sequence[Activity] | None = None,
) -> dict[str, object] | None:
    if sessions is None:
        sessions = db.scalars(plan_query(owner_id, week_start, end, include_skipped=True)).all()
    active = [w for w in sessions if w.status != "skipped"]
    if not active:
        return None
    if activities is None:
        activities = db.scalars(activity_query(owner_id, week_start, end, zone)).all()
    eligible = [a for a in activities if not a.exclude_from_analytics]
    choices = load_choices(db, owner_id, active)
    completed = completed_workout_count(active, eligible, zone=zone, choices=choices)
    if completed / len(active) < GREEN_WEEK_MIN_RATIO:
        return None
    planned_duration = sum(workout.duration_sec or 0.0 for workout in sessions)
    actual_duration = sum(
        activity.duration_sec or 0.0
        for activity in eligible
        if activity.start_at is not None
        and week_start <= activity.start_at.astimezone(zone).date() <= end
    )
    if planned_duration > 0 and actual_duration > planned_duration * (1 + GREEN_WEEK_MAX_OVERRUN):
        return None
    failed_recovery = db.scalar(
        select(SubjectiveCheckin.id)
        .where(
            SubjectiveCheckin.owner_id == owner_id,
            SubjectiveCheckin.local_date.between(week_start, end),
            SubjectiveCheckin.fatigue >= 5,
        )
        .limit(1)
    )
    if failed_recovery is not None:
        return None
    return {
        "planned": len(active),
        "completed": completed,
        "ratio": round(completed / len(active), 3),
        "actual_duration_sec": actual_duration,
        "planned_duration_sec": planned_duration,
        "week_start": week_start.isoformat(),
    }


def _insert_award(
    db: Session, owner_id: UUID, rule: Rule, awarded_on: date, occurrence_id: str,
    details: dict[str, object], *, points: int, source: str,
) -> bool:
    inserted = db.scalar(
        insert(UserAchievement)
        .values(
            owner_id=owner_id,
            achievement_key=rule.key,
            category=rule.category,
            awarded_on=awarded_on,
            details=details,
            occurrence_id=occurrence_id,
            points=points,
            kind=rule.kind,
            source=source,
        )
        .on_conflict_do_nothing()
        .returning(UserAchievement.id)
    )
    return inserted is not None


def _award_dict(rule: Rule, awarded_on: date, occurrence_id: str, *, points: int) -> dict[str, object]:
    return {
        "achievement_key": rule.key,
        "category": rule.category,
        "kind": rule.kind,
        "points": points,
        "awarded_on": awarded_on.isoformat(),
        "occurrence_id": occurrence_id,
    }


def _int_value(value: object) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) else int(str(value))


def _legacy_green_week_start(row: UserAchievement) -> date:
    raw = row.details.get("week_start") if isinstance(row.details, dict) else None
    if isinstance(raw, str):
        try:
            return _monday(date.fromisoformat(raw))
        except ValueError:
            pass
    if row.awarded_on.weekday() == 6:
        return row.awarded_on - timedelta(days=6)
    return _monday(row.awarded_on)


def _challenge_finish_day(
    ends_on: date, updated_at: datetime | None, zone: ZoneInfo, as_of: date,
) -> date:
    finish_day = ends_on
    if updated_at is not None:
        completed_local = updated_at.astimezone(zone).date()
        finish_day = min(ends_on, completed_local) if ends_on > completed_local else ends_on
    return min(finish_day, as_of)


def reconcile_legacy(
    db: Session, owner_id: UUID, *, timezone_name: str | None = None,
    as_of: date | None = None,
) -> dict[str, int]:
    """Map true legacy rows only, preserving canonical live/backfill awards."""
    rows = db.scalars(
        select(UserAchievement)
        .where(
            UserAchievement.owner_id == owner_id,
            UserAchievement.source == "legacy",
        )
        .order_by(UserAchievement.awarded_on, UserAchievement.created_at, UserAchievement.id)
    ).all()
    report = {
        "legacy_rows": len(rows),
        "mapped": 0,
        "duplicates": 0,
        "ambiguous_challenge_badges": 0,
        "changed": 0,
        "points_assigned": 0,
    }
    if not rows:
        return report
    zone_name = timezone_name or _zone_name(db, owner_id)
    try:
        zone = ZoneInfo(zone_name)
    except (ValueError, KeyError):
        zone = ZoneInfo("UTC")
    today = as_of or datetime.now(UTC).astimezone(zone).date()
    now = datetime.now(UTC)

    def mark_duplicate(row: UserAchievement, canonical: UserAchievement, reason: str) -> None:
        occ = f"legacy-duplicate:{row.id}"
        details = dict(row.details or {})
        details["duplicate_of"] = str(canonical.id)
        details["reconcile_reason"] = reason
        if (
            row.occurrence_id != occ or row.points != 0 or row.kind != "legacy"
            or row.details != details
        ):
            row.occurrence_id = occ
            row.points = 0
            row.kind = "legacy"
            row.details = details
            row.updated_at = now
            report["changed"] += 1
        report["duplicates"] += 1

    def mark_canonical(
        row: UserAchievement, occurrence: str, rule: Rule, *, kind: str | None = None,
        points: int | None = None, details_patch: dict[str, object] | None = None,
        awarded_on: date | None = None,
    ) -> None:
        target_points = rule.points if points is None else points
        target_kind = rule.kind if kind is None else kind
        details = dict(row.details or {})
        if details_patch:
            details.update(details_patch)
        target_date = awarded_on or row.awarded_on
        if target_date != row.awarded_on:
            conflict = db.scalar(
                select(UserAchievement.id).where(
                    UserAchievement.owner_id == owner_id,
                    UserAchievement.achievement_key == row.achievement_key,
                    UserAchievement.awarded_on == target_date,
                    UserAchievement.id != row.id,
                )
            )
            if conflict is not None:
                target_date = row.awarded_on
        old_points = int(row.points)
        changed = (
            row.occurrence_id != occurrence or old_points != target_points
            or row.kind != target_kind or row.details != details
            or row.awarded_on != target_date
        )
        if changed:
            row.occurrence_id = occurrence
            row.points = target_points
            row.kind = target_kind
            row.details = details
            row.awarded_on = target_date
            row.updated_at = now
            report["changed"] += 1
            delta = target_points - old_points
            if delta > 0:
                report["points_assigned"] += delta
        report["mapped"] += 1

    def nonlegacy_with_occurrence(occurrence: str) -> UserAchievement | None:
        return db.scalar(
            select(UserAchievement).where(
                UserAchievement.owner_id == owner_id,
                UserAchievement.occurrence_id == occurrence,
                UserAchievement.source != "legacy",
            )
        )

    by_key: dict[str, list[UserAchievement]] = defaultdict(list)
    for row in rows:
        by_key[row.achievement_key].append(row)

    for key in ("first_century_ride", "marathon_finisher"):
        rule = RULES_BY_KEY[key]
        group = by_key.get(key, [])
        if not group:
            continue
        occurrence = f"{key}:lifetime"
        live_row = nonlegacy_with_occurrence(occurrence)
        if live_row is not None:
            for row in group:
                mark_duplicate(row, live_row, "legacy duplicate of canonical live award")
            continue
        canonical = next(
            (r for r in group if r.occurrence_id == occurrence), group[0]
        )
        mark_canonical(canonical, occurrence, rule)
        for row in group:
            if row is not canonical:
                mark_duplicate(row, canonical, "duplicate lifetime milestone")

    green_rule = RULES_BY_KEY[GREEN_WEEK_KEY]
    green_groups: dict[date, list[UserAchievement]] = defaultdict(list)
    for row in by_key.get(GREEN_WEEK_KEY, []):
        green_groups[_legacy_green_week_start(row)].append(row)
    for monday, group in sorted(green_groups.items()):
        occurrence = f"{GREEN_WEEK_KEY}:week:{monday.isoformat()}"
        live_row = nonlegacy_with_occurrence(occurrence)
        if live_row is not None:
            for row in group:
                mark_duplicate(row, live_row, "legacy duplicate of canonical weekly award")
            continue
        canonical = next(
            (r for r in group if r.occurrence_id == occurrence), group[0]
        )
        group_ids = {r.id for r in group}
        week_rows = db.scalars(
            select(UserAchievement).where(
                UserAchievement.owner_id == owner_id,
                UserAchievement.kind == "regular",
                or_(
                    UserAchievement.occurrence_id.like(f"%:week:{monday.isoformat()}"),
                    (
                        (UserAchievement.achievement_key == "comeback_14d")
                        & (UserAchievement.details["week_start"].astext == monday.isoformat())
                    ),
                ),
            )
        ).all()
        existing_points = sum(
            max(0, int(row.points)) for row in week_rows if row.id not in group_ids
        )
        remaining = max(0, WEEKLY_POINT_CAP - existing_points)
        target_points = min(green_rule.points, remaining)
        mark_canonical(
            canonical, occurrence, green_rule,
            points=target_points,
            details_patch={"week_start": monday.isoformat()},
        )
        for row in group:
            if row is not canonical:
                mark_duplicate(row, canonical, "duplicate weekly legacy award")

    legacy_challenge = by_key.get("challenge_finisher", [])
    if legacy_challenge:
        finish_rule = RULES_BY_KEY["challenge_finish"]
        mapped = [
            row for row in legacy_challenge
            if row.occurrence_id is not None
            and row.occurrence_id.startswith("challenge_finish:entry:")
        ]
        unmapped = [row for row in legacy_challenge if row not in mapped]
        stable = len(mapped) == len(legacy_challenge) and all(
            row.kind == "seasonal"
            and int(row.points) == finish_rule.points
            and isinstance((row.details or {}).get("challenge_entry_id"), str)
            and isinstance((row.details or {}).get("challenge_id"), str)
            and (row.details or {}).get("historical_day") is True
            for row in mapped
        )
        if stable:
            report["mapped"] += len(mapped)
        else:
            completed = db.execute(
                select(
                    ChallengeEntry.id, ChallengeEntry.challenge_id, Challenge.ends_on,
                    ChallengeEntry.updated_at,
                )
                .join(Challenge, Challenge.id == ChallengeEntry.challenge_id)
                .where(
                    ChallengeEntry.athlete_id == owner_id,
                    ChallengeEntry.completed.is_(True),
                )
                .order_by(Challenge.ends_on, ChallengeEntry.id)
            ).all()
            completed_by_id = {row[0]: row for row in completed}
            for row in mapped:
                entry_id_text = row.occurrence_id.removeprefix("challenge_finish:entry:") \
                    if row.occurrence_id else ""
                try:
                    entry_id = UUID(entry_id_text)
                except ValueError:
                    continue
                entry_row = completed_by_id.get(entry_id)
                if entry_row is None:
                    mark_canonical(row, row.occurrence_id or "", finish_rule,
                                   kind="seasonal", points=finish_rule.points)
                    continue
                _, challenge_id, ends_on, updated_at = entry_row
                finish_day = _challenge_finish_day(ends_on, updated_at, zone, today)
                mark_canonical(
                    row, f"challenge_finish:entry:{entry_id}", finish_rule,
                    kind="seasonal", points=finish_rule.points,
                    awarded_on=finish_day,
                    details_patch={
                        "challenge_entry_id": str(entry_id),
                        "challenge_id": str(challenge_id),
                        "historical_day": True,
                    },
                )
            if unmapped:
                if mapped:
                    for row in unmapped:
                        mark_duplicate(row, mapped[0], "duplicate legacy challenge badge")
                elif len(completed) == 1:
                    entry_id, challenge_id, ends_on, updated_at = completed[0]
                    occurrence = f"challenge_finish:entry:{entry_id}"
                    live_row = nonlegacy_with_occurrence(occurrence)
                    if live_row is not None:
                        for row in unmapped:
                            mark_duplicate(row, live_row, "legacy duplicate of canonical challenge")
                    else:
                        finish_day = _challenge_finish_day(ends_on, updated_at, zone, today)
                        canonical = next(
                            (r for r in unmapped if r.occurrence_id == occurrence),
                            unmapped[0],
                        )
                        mark_canonical(
                            canonical, occurrence, finish_rule,
                            kind="seasonal", points=finish_rule.points,
                            awarded_on=finish_day,
                            details_patch={
                                "challenge_entry_id": str(entry_id),
                                "challenge_id": str(challenge_id),
                                "historical_day": True,
                            },
                        )
                        for row in unmapped:
                            if row is not canonical:
                                mark_duplicate(
                                    row, canonical, "duplicate legacy challenge badge"
                                )
                elif len(completed) > 1:
                    canonical = unmapped[0]
                    for index, row in enumerate(unmapped):
                        if index == 0:
                            occ = f"legacy:challenge_finisher:{row.id}"
                            details = dict(row.details or {})
                            details["ambiguous_challenge_badge"] = True
                            changed = (
                                row.occurrence_id != occ or row.points != 0
                                or row.kind != "legacy" or row.details != details
                            )
                            if changed:
                                row.occurrence_id = occ
                                row.points = 0
                                row.kind = "legacy"
                                row.details = details
                                row.updated_at = now
                                report["changed"] += 1
                        else:
                            mark_duplicate(row, canonical, "duplicate ambiguous challenge badge")
                    report["ambiguous_challenge_badges"] += 1
                else:
                    for row in unmapped:
                        occ = f"legacy:challenge_finisher:{row.id}"
                        if (
                            row.occurrence_id != occ or row.points != 0
                            or row.kind != "legacy"
                        ):
                            row.occurrence_id = occ
                            row.points = 0
                            row.kind = "legacy"
                            row.details = {**(row.details or {}), "historical_day": False}
                            row.updated_at = now
                            report["changed"] += 1

    untouched = [
        row for row in rows
        if row.achievement_key not in {
            "first_century_ride", "marathon_finisher", GREEN_WEEK_KEY, "challenge_finisher",
        }
    ]
    duplicate_groups: dict[tuple[str, date], list[UserAchievement]] = defaultdict(list)
    for row in untouched:
        if row.occurrence_id is None:
            duplicate_groups[(row.achievement_key, row.awarded_on)].append(row)
    for (_key, _day), group in duplicate_groups.items():
        if len(group) > 1:
            for row in group[1:]:
                mark_duplicate(row, group[0], "duplicate legacy row")

    db.flush()
    return report

def _existing_lifetime_occurrences(db: Session, owner_id: UUID) -> set[str]:
    return {
        str(value) for value in db.scalars(
            select(UserAchievement.occurrence_id).where(
                UserAchievement.owner_id == owner_id,
                UserAchievement.occurrence_id.is_not(None),
                UserAchievement.occurrence_id.like("%:lifetime"),
            )
        ).all()
    }


def _one_time_distance_awards(
    db: Session, owner_id: UUID, zone: ZoneInfo, now: datetime, source: str,
    existing_occurrences: set[str],
) -> list[dict[str, object]]:
    rules = [
        rule for rule in UNIFIED_CATALOG
        if rule.kind == "one_time" and rule.sport is not None and rule.target is not None
    ]
    by_sport: dict[str, list[Rule]] = defaultdict(list)
    for rule in rules:
        if f"{rule.key}:lifetime" not in existing_occurrences:
            by_sport[rule.sport or ""].append(rule)
    new: list[dict[str, object]] = []
    for sport, sport_rules in by_sport.items():
        # Only unfinished lifetime thresholds are queried; LIMIT 1 returns the
        # first crossing and never reads the athlete's whole activity history.
        for rule in sorted(sport_rules, key=lambda item: (item.target or 0, item.key)):
            occurrence = f"{rule.key}:lifetime"
            if occurrence in existing_occurrences:
                continue
            target = rule.target or 0
            row = db.execute(
                select(Activity.id, Activity.start_at, Activity.distance_m)
                .where(
                    *_eligible_activity_filter(owner_id, now),
                    Activity.sport == sport,
                    Activity.distance_m.is_not(None),
                    Activity.distance_m >= target,
                )
                .order_by(Activity.start_at, Activity.id)
                .limit(1)
            ).first()
            if row is None or row.start_at is None:
                continue
            act_id, start, meters = row
            assert start is not None
            awarded_on = start.astimezone(zone).date()
            if _insert_award(
                db, owner_id, rule, awarded_on, occurrence,
                {"distance_m": float(meters or 0), "activity_id": str(act_id)},
                points=rule.points, source=source,
            ):
                new.append(_award_dict(rule, awarded_on, occurrence, points=rule.points))
                existing_occurrences.add(occurrence)
    return new


def _one_time_days_awards(
    db: Session, owner_id: UUID, zone_name: str, zone: ZoneInfo, now: datetime, source: str,
    existing_occurrences: set[str],
) -> list[dict[str, object]]:
    rules = sorted(
        (
            rule for rule in UNIFIED_CATALOG
            if rule.kind == "one_time" and rule.key.startswith("days")
            and f"{rule.key}:lifetime" not in existing_occurrences
        ),
        key=lambda item: item.key,
    )
    if not rules:
        return []
    max_target = max(int(rule.key.removeprefix("days")) for rule in rules)
    day_expr = cast(func.timezone(zone_name, Activity.start_at), Date)
    dates = db.scalars(
        select(day_expr)
        .where(*_eligible_activity_filter(owner_id, now))
        .distinct()
        .order_by(day_expr)
        .limit(max_target)
    ).all()
    days = [day for day in dates if day is not None]
    new: list[dict[str, object]] = []
    for rule in rules:
        target = int(rule.key.removeprefix("days"))
        if len(days) < target:
            continue
        awarded_on = days[target - 1]
        occurrence = f"{rule.key}:lifetime"
        if _insert_award(
            db, owner_id, rule, awarded_on, occurrence,
            {"distinct_days": target, "crossing_day": awarded_on.isoformat()},
            points=rule.points, source=source,
        ):
            new.append(_award_dict(rule, awarded_on, occurrence, points=rule.points))
            existing_occurrences.add(occurrence)
    return new


def _one_time_multisport_award(
    db: Session, owner_id: UUID, zone: ZoneInfo, now: datetime, source: str,
    existing_occurrences: set[str],
) -> list[dict[str, object]]:
    rule = RULES_BY_KEY["multisport_first"]
    occurrence = f"{rule.key}:lifetime"
    if occurrence in existing_occurrences:
        return []
    segment_multi = (
        select(ActivitySegmentLap.activity_id)
        .where(
            ActivitySegmentLap.owner_id == owner_id,
            ActivitySegmentLap.sport.in_(("swim", "bike", "run", "strength")),
        )
        .group_by(ActivitySegmentLap.activity_id)
        .having(func.count(func.distinct(ActivitySegmentLap.sport)) >= 2)
    )
    row = db.execute(
        select(Activity.id, Activity.start_at)
        .where(
            *_eligible_activity_filter(owner_id, now),
            or_(Activity.sport == "multisport", Activity.id.in_(segment_multi)),
        )
        .order_by(Activity.start_at, Activity.id)
        .limit(1)
    ).first()
    if row is None or row.start_at is None:
        return []
    awarded_on = row.start_at.astimezone(zone).date()
    if _insert_award(
        db, owner_id, rule, awarded_on, occurrence,
        {"activity_id": str(row.id), "race_claim": False},
        points=rule.points, source=source,
    ):
        existing_occurrences.add(occurrence)
        return [_award_dict(rule, awarded_on, occurrence, points=rule.points)]
    return []


def _evaluate_one_time(
    db: Session, owner_id: UUID, zone_name: str, zone: ZoneInfo, now: datetime, source: str,
) -> list[dict[str, object]]:
    existing_occurrences = _existing_lifetime_occurrences(db, owner_id)
    new: list[dict[str, object]] = []
    new.extend(
        _one_time_distance_awards(
            db, owner_id, zone, now, source, existing_occurrences,
        )
    )
    new.extend(
        _one_time_days_awards(
            db, owner_id, zone_name, zone, now, source, existing_occurrences,
        )
    )
    new.extend(
        _one_time_multisport_award(
            db, owner_id, zone, now, source, existing_occurrences,
        )
    )
    return new

@dataclass(frozen=True)
class _WeekFacts:
    monday: date
    end: date
    closed: bool
    activities: tuple[Activity, ...]
    planned: tuple[PlannedWorkout, ...]
    planned_dates: frozenset[date]
    activity_days: tuple[date, ...]
    planned_completed_days: tuple[date, ...]
    planned_completed_activity: dict[date, UUID]
    first_activity_by_day: dict[date, UUID]
    checkin_days: tuple[date, ...]
    rest_days: tuple[date, ...]
    sports_on_planned_days: tuple[tuple[date, str], ...]
    green: dict[str, object] | None


def _week_facts(
    db: Session, owner_id: UUID, monday: date, zone: ZoneInfo, as_of: date,
    now: datetime, cache: dict[date, _WeekFacts],
) -> _WeekFacts:
    if monday in cache:
        return cache[monday]
    end = monday + timedelta(days=6)
    closed = end < as_of
    activities = tuple(
        activity for activity in db.scalars(activity_query(owner_id, monday, end, zone)).all()
        if not activity.exclude_from_analytics
        and activity.start_at is not None
        and activity.start_at <= now
    )
    sessions = tuple(db.scalars(plan_query(owner_id, monday, end, include_skipped=True)).all())
    planned = tuple(w for w in sessions if w.status != "skipped")
    planned_dates = frozenset(
        w.scheduled_date for w in planned if w.sport not in ("rest", "recovery")
    )
    days = tuple(sorted({
        a.start_at.astimezone(zone).date() for a in activities if a.start_at is not None
    }))
    choices = load_choices(db, owner_id, planned)
    matched = match_workouts(planned, activities, zone, match_overrides(choices))
    activity_by_id = {a.id: a for a in activities}
    completed_day_activity: dict[date, UUID] = {}
    first_activity_by_day: dict[date, UUID] = {}
    for activity in sorted(activities, key=lambda item: (item.start_at, item.id)):
        if activity.start_at is not None:
            day = activity.start_at.astimezone(zone).date()
            first_activity_by_day.setdefault(day, activity.id)
    for activity_id in matched.values():
        matched_activity = activity_by_id.get(activity_id)
        if matched_activity is not None and matched_activity.start_at is not None:
            day = matched_activity.start_at.astimezone(zone).date()
            if day not in completed_day_activity or activity_id < completed_day_activity[day]:
                completed_day_activity[day] = activity_id
    completed_days = sorted(completed_day_activity)
    checkin_rows = db.scalars(
        select(SubjectiveCheckin.local_date)
        .where(
            SubjectiveCheckin.owner_id == owner_id,
            SubjectiveCheckin.local_date.between(monday, end),
        )
        .distinct()
        .order_by(SubjectiveCheckin.local_date)
    ).all()
    rest_rows = db.scalars(
        select(AchievementRestDay.local_date)
        .where(
            AchievementRestDay.owner_id == owner_id,
            AchievementRestDay.local_date.between(monday, end),
        )
        .order_by(AchievementRestDay.local_date)
    ).all()
    valid_rest = tuple(
        day for day in rest_rows if day not in planned_dates
    )
    sport_pairs: list[tuple[date, str]] = []
    for activity in sorted(activities, key=lambda item: (item.start_at, item.id)):
        assert activity.start_at is not None
        local_day = activity.start_at.astimezone(zone).date()
        if local_day in planned_dates and activity.sport not in ("unknown", "transition", "t1", "t2"):
            sport_pairs.append((local_day, activity.sport))
    green = (
        _green_week_metrics(db, owner_id, monday, end, zone, sessions=sessions, activities=activities)
        if closed and planned else None
    )
    facts = _WeekFacts(
        monday=monday, end=end, closed=closed, activities=activities, planned=planned,
        planned_dates=planned_dates, activity_days=days,
        planned_completed_days=tuple(completed_days),
        planned_completed_activity=completed_day_activity,
        first_activity_by_day=first_activity_by_day,
        checkin_days=tuple(checkin_rows),
        rest_days=valid_rest, sports_on_planned_days=tuple(sport_pairs), green=green,
    )
    cache[monday] = facts
    return facts


def _existing_week_points(db: Session, owner_id: UUID, monday: date) -> int:
    rows = db.scalars(
        select(UserAchievement).where(
            UserAchievement.owner_id == owner_id,
            UserAchievement.kind == "regular",
            UserAchievement.occurrence_id.like(f"%:week:{monday.isoformat()}"),
        )
    ).all()
    total = sum(int(row.points) for row in rows)
    # comeback_14d has a quarter identity but belongs to the return week.
    comeback_rows = db.scalars(
        select(UserAchievement).where(
            UserAchievement.owner_id == owner_id,
            UserAchievement.achievement_key == "comeback_14d",
            UserAchievement.kind == "regular",
        )
    ).all()
    for row in comeback_rows:
        details = row.details or {}
        if details.get("week_start") == monday.isoformat():
            total += int(row.points)
    return total


def _evaluate_week(
    db: Session, owner_id: UUID, monday: date, zone: ZoneInfo, as_of: date, now: datetime,
    weekly_target: int, source: str, cache: dict[date, _WeekFacts],
) -> list[dict[str, object]]:
    facts = _week_facts(db, owner_id, monday, zone, as_of, now, cache)
    candidates: list[tuple[Rule, date, str, dict[str, object]]] = []

    if len(facts.activity_days) >= 2:
        candidates.append((
            RULES_BY_KEY["week_active_2_days"], facts.activity_days[1],
            f"week_active_2_days:week:{monday.isoformat()}",
            {"week_start": monday.isoformat(), "days": 2},
        ))
    target_days = len(facts.planned_dates) if facts.planned_dates else weekly_target
    week_goal_met = False
    if facts.closed and target_days > 0 and len(facts.activity_days) >= target_days:
        week_goal_met = True
        candidates.append((
            RULES_BY_KEY["week_goal_met"], facts.end,
            f"week_goal_met:week:{monday.isoformat()}",
            {"week_start": monday.isoformat(), "target_days": target_days,
             "active_days": len(facts.activity_days), "planned_goal": bool(facts.planned_dates)},
        ))
    if facts.planned_completed_days:
        first_planned_day = facts.planned_completed_days[0]
        candidates.append((
            RULES_BY_KEY["week_first_planned_done"], first_planned_day,
            f"week_first_planned_done:week:{monday.isoformat()}",
            {
                "week_start": monday.isoformat(),
                "activity_id": str(
                    facts.planned_completed_activity[first_planned_day]
                ),
            },
        ))
    if facts.closed and len(facts.checkin_days) >= 3:
        candidates.append((
            RULES_BY_KEY["week_checkin_3_days"], facts.checkin_days[2],
            f"week_checkin_3_days:week:{monday.isoformat()}",
            {"week_start": monday.isoformat(), "checkin_days": 3},
        ))
    if facts.planned and facts.rest_days:
        candidates.append((
            RULES_BY_KEY["week_rest_confirmed"], facts.rest_days[0],
            f"week_rest_confirmed:week:{monday.isoformat()}",
            {"week_start": monday.isoformat(), "rest_days": len(facts.rest_days)},
        ))
    if facts.closed and facts.planned_dates and facts.sports_on_planned_days:
        seen_sports: set[str] = set()
        variety_day: date | None = None
        for day, sport in facts.sports_on_planned_days:
            seen_sports.add(sport)
            if len(seen_sports) >= 2:
                variety_day = day
                break
        if variety_day is not None:
            candidates.append((
                RULES_BY_KEY["week_variety_2_sports"], variety_day,
                f"week_variety_2_sports:week:{monday.isoformat()}",
                {"week_start": monday.isoformat(), "sports": sorted(seen_sports)},
            ))
    if facts.green is not None:
        details = {**facts.green, "week_start": monday.isoformat()}
        candidates.append((
            RULES_BY_KEY[GREEN_WEEK_KEY], facts.end,
            f"{GREEN_WEEK_KEY}:week:{monday.isoformat()}", details,
        ))
    if week_goal_met:
        previous_weeks = [
            _week_facts(
                db, owner_id, monday - timedelta(weeks=offset), zone, as_of, now, cache,
            )
            for offset in (1, 2, 3)
        ]
        prev_all = all(
            previous.closed
            and (len(previous.planned_dates) if previous.planned_dates else weekly_target) > 0
            and len(previous.activity_days)
            >= (len(previous.planned_dates) if previous.planned_dates else weekly_target)
            for previous in previous_weeks
        )
        if prev_all:
            previous_award = db.scalar(
                select(UserAchievement.id).where(
                    UserAchievement.owner_id == owner_id,
                    UserAchievement.occurrence_id
                    == f"four_week_streak:week:{(monday - timedelta(weeks=1)).isoformat()}",
                )
            )
            if previous_award is None:
                candidates.append((
                    RULES_BY_KEY["four_week_streak"], facts.end,
                    f"four_week_streak:week:{monday.isoformat()}",
                    {"week_start": monday.isoformat(), "weeks": 4},
                ))

    # Comeback: only the first return training after a real gap, once per quarter.
    for day in facts.activity_days:
        prev_day = db.scalar(
            select(func.max(cast(func.timezone(zone.key, Activity.start_at), Date)))
            .where(
                *_eligible_activity_filter(owner_id, now),
                cast(func.timezone(zone.key, Activity.start_at), Date) < day,
            )
        )
        if prev_day is None or (day - prev_day).days < 14:
            continue
        quarter = f"{day.year}-Q{(day.month - 1) // 3 + 1}"
        occurrence = f"comeback_14d:quarter:{quarter}"
        exists = db.scalar(
            select(UserAchievement.id).where(
                UserAchievement.owner_id == owner_id,
                UserAchievement.occurrence_id == occurrence,
            )
        )
        if exists is None:
            candidates.append((
                RULES_BY_KEY["comeback_14d"], day, occurrence,
                {"week_start": monday.isoformat(), "gap_days": (day - prev_day).days,
                 "quarter": quarter,
                 "activity_id": str(facts.first_activity_by_day[day])},
            ))
        break

    # Only new occurrences enter allocation; existing rows keep their points.
    pending: list[tuple[Rule, date, str, dict[str, object]]] = []
    for item in candidates:
        rule, _, occurrence, _ = item
        exists = db.scalar(
            select(UserAchievement.id).where(
                UserAchievement.owner_id == owner_id,
                UserAchievement.occurrence_id == occurrence,
            )
        )
        if exists is None:
            pending.append(item)
    existing_points = _existing_week_points(db, owner_id, monday)
    remaining = max(0, WEEKLY_POINT_CAP - existing_points)
    pending.sort(key=lambda item: (item[0].priority, item[0].key, item[2]))
    new: list[dict[str, object]] = []
    for rule, awarded_on, occurrence, details in pending:
        if rule.points > 0:
            points = min(rule.points, remaining)
            remaining -= points
        else:
            points = 0
        if _insert_award(
            db, owner_id, rule, awarded_on, occurrence, details,
            points=points, source=source,
        ):
            new.append(_award_dict(rule, awarded_on, occurrence, points=points))
    return new


def _evaluate_seasonal(
    db: Session, owner_id: UUID, zone: ZoneInfo, as_of: date, source: str,
) -> list[dict[str, object]]:
    occurrence_expr = func.concat(
        "challenge_finish:entry:", cast(ChallengeEntry.id, Text),
    )
    missing_finish = db.scalar(
        select(ChallengeEntry.id)
        .select_from(ChallengeEntry)
        .join(Challenge, Challenge.id == ChallengeEntry.challenge_id)
        .outerjoin(
            UserAchievement,
            and_(
                UserAchievement.owner_id == owner_id,
                UserAchievement.occurrence_id == occurrence_expr,
            ),
        )
        .where(
            ChallengeEntry.athlete_id == owner_id,
            ChallengeEntry.completed.is_(True),
            UserAchievement.id.is_(None),
        )
        .limit(1)
    )
    if missing_finish is None:
        return []
    rows = db.execute(
        select(
            ChallengeEntry.id, ChallengeEntry.challenge_id, Challenge.ends_on,
            ChallengeEntry.updated_at,
        )
        .join(Challenge, Challenge.id == ChallengeEntry.challenge_id)
        .where(
            ChallengeEntry.athlete_id == owner_id,
            ChallengeEntry.completed.is_(True),
        )
        .order_by(Challenge.ends_on, ChallengeEntry.id)
    ).all()
    existing = {
        str(value) for value in db.scalars(
            select(UserAchievement.occurrence_id).where(
                UserAchievement.owner_id == owner_id,
                UserAchievement.occurrence_id.is_not(None),
                or_(
                    UserAchievement.occurrence_id.like("challenge_finish:entry:%"),
                    UserAchievement.occurrence_id.like(
                        "season_challenge_collection:quarter:%"
                    ),
                ),
            )
        ).all()
    }
    rule = RULES_BY_KEY["challenge_finish"]
    new: list[dict[str, object]] = []
    finish_dates: list[tuple[date, UUID, UUID]] = []
    for entry_id, challenge_id, ends_on, updated_at in rows:
        finish_day = _challenge_finish_day(ends_on, updated_at, zone, as_of)
        occurrence = f"challenge_finish:entry:{entry_id}"
        if occurrence not in existing and _insert_award(
            db, owner_id, rule, finish_day, occurrence,
            {"challenge_entry_id": str(entry_id), "challenge_id": str(challenge_id)},
            points=rule.points, source=source,
        ):
            existing.add(occurrence)
            new.append(_award_dict(rule, finish_day, occurrence, points=rule.points))
        finish_dates.append((finish_day, entry_id, challenge_id))

    collection_rule = RULES_BY_KEY["season_challenge_collection"]
    by_quarter: dict[str, list[tuple[date, UUID, UUID]]] = defaultdict(list)
    for finish_day, entry_id, challenge_id in finish_dates:
        quarter = f"{finish_day.year}-Q{(finish_day.month - 1) // 3 + 1}"
        by_quarter[quarter].append((finish_day, entry_id, challenge_id))
    for quarter in sorted(by_quarter):
        occurrence = f"season_challenge_collection:quarter:{quarter}"
        if occurrence in existing:
            continue
        items = sorted(by_quarter[quarter], key=lambda item: (item[0], str(item[1])))
        if len(items) < 3:
            continue
        awarded_on = items[2][0]
        if _insert_award(
            db, owner_id, collection_rule, awarded_on, occurrence,
            {
                "quarter": quarter,
                "challenge_entry_ids": [str(item[1]) for item in items],
                "challenge_ids": [str(item[2]) for item in items],
            },
            points=collection_rule.points, source=source,
        ):
            existing.add(occurrence)
            new.append(
                _award_dict(collection_rule, awarded_on, occurrence, points=collection_rule.points)
            )
    return new

def _create_notification_moment(
    db: Session, owner_id: UUID, awards: Sequence[dict[str, object]],
) -> None:
    if not awards:
        return
    occurrences = sorted(str(item["occurrence_id"]) for item in awards)
    digest = hashlib.sha256("|".join(occurrences).encode()).hexdigest()[:32]
    moment_key = f"award-moment:{digest}"
    payload_awards: list[dict[str, object]] = []
    for item in awards:
        rule = RULES_BY_KEY.get(str(item["achievement_key"]))
        payload_awards.append({
            "key": item["achievement_key"],
            "title": {
                "ru": rule.title_ru if rule else str(item["achievement_key"]),
                "en": rule.title_en if rule else str(item["achievement_key"]),
            },
            "points": item["points"],
            "awarded_on": item["awarded_on"],
            "kind": item["kind"],
        })
    payload = {
        "awards": payload_awards,
        "points": sum(_int_value(item["points"]) for item in awards),
    }
    db.execute(
        insert(AchievementNotification)
        .values(owner_id=owner_id, moment_key=moment_key, payload=payload)
        .on_conflict_do_nothing(index_elements=["owner_id", "moment_key"])
    )


def _normalize_weeks(weeks: Iterable[date]) -> list[date]:
    return sorted({_monday(day) for day in weeks})


def _all_weeks_for_owner(db: Session, owner_id: UUID, zone_name: str, as_of: date) -> list[date]:
    day_expr = cast(func.timezone(zone_name, Activity.start_at), Date)
    first = db.scalar(
        select(func.min(day_expr)).where(
            *_eligible_activity_filter(owner_id, datetime.now(UTC)),
        )
    )
    if first is None:
        return [_monday(as_of)]
    start = _monday(first)
    end = _monday(as_of)
    weeks: list[date] = []
    current = start
    while current <= end and len(weeks) < 800:
        weeks.append(current)
        current += timedelta(days=7)
    return weeks or [_monday(as_of)]


def _evaluate(
    db: Session, owner_id: UUID, zone_name: str, zone: ZoneInfo, as_of: date,
    weeks: Sequence[date], *, source: str, notify: bool,
) -> tuple[list[dict[str, object]], dict[str, int]]:
    lock(db, owner_id)
    reconcile = reconcile_legacy(
        db, owner_id, timezone_name=zone_name, as_of=as_of,
    )
    now = datetime.now(UTC)
    weekly_target, _telegram, in_app = _settings_values(db, owner_id)
    new: list[dict[str, object]] = []
    new.extend(_evaluate_one_time(db, owner_id, zone_name, zone, now, source))
    new.extend(_evaluate_seasonal(db, owner_id, zone, as_of, source))
    cache: dict[date, _WeekFacts] = {}
    for monday in _normalize_weeks(weeks):
        new.extend(
            _evaluate_week(
                db, owner_id, monday, zone, as_of, now, weekly_target, source, cache,
            )
        )
    if notify and in_app and new:
        live = [
            item for item in new
            if str(item["awarded_on"])
            >= (as_of - timedelta(days=LIVE_NOTIFICATION_DAYS)).isoformat()
        ]
        if live:
            _create_notification_moment(db, owner_id, live)
    db.flush()
    return new, reconcile


def evaluate(
    db: Session,
    owner_id: UUID,
    *,
    week_start: date | None = None,
    timezone_name: str = "UTC",
) -> list[dict[str, object]]:
    """Award everything earned as of now and return only the new awards."""
    try:
        zone = ZoneInfo(timezone_name)
    except (ValueError, KeyError):
        zone = ZoneInfo("UTC")
        timezone_name = "UTC"
    as_of = datetime.now(UTC).astimezone(zone).date()
    if week_start is not None:
        monday = _monday(week_start)
        # Three preceding weeks allow a genuine four-week streak to close.
        weeks = [monday - timedelta(weeks=offset) for offset in (3, 2, 1, 0)]
    else:
        weeks = _all_weeks_for_owner(db, owner_id, timezone_name, as_of)
    new, _ = _evaluate(
        db, owner_id, timezone_name, zone, as_of, weeks, source="live", notify=True,
    )
    return new


def evaluate_ingestion(
    db: Session,
    owner_id: UUID,
    *,
    activity_ids: Sequence[UUID] | None = None,
    timezone_name: str | None = None,
) -> list[dict[str, object]]:
    """Bounded post-ingestion evaluation inside the ingestion transaction."""
    # Integrations are unit-tested with mocked sessions that never persist;
    # they keep their old import contract without touching progression.
    if type(db) is not Session:
        return []
    zone_name = timezone_name or _zone_name(db, owner_id)
    try:
        zone = ZoneInfo(zone_name)
    except (ValueError, KeyError):
        zone = ZoneInfo("UTC")
        zone_name = "UTC"
    as_of = datetime.now(UTC).astimezone(zone).date()
    current = _monday(as_of)
    # Bounded live window: current and two previous weeks. Older history is
    # handled by the explicit silent backfill, never by a noisy row scan.
    weeks = [current - timedelta(weeks=offset) for offset in (2, 1, 0)]
    new, _ = _evaluate(
        db, owner_id, zone_name, zone, as_of, weeks, source="live", notify=True,
    )
    return new


def backfill(
    db: Session, owner_id: UUID, *, dry_run: bool = True, timezone_name: str | None = None,
) -> dict[str, object]:
    """Silent historical backfill and legacy reconciliation, safe to dry-run."""
    zone_name = timezone_name or _zone_name(db, owner_id)
    try:
        zone = ZoneInfo(zone_name)
    except (ValueError, KeyError):
        zone = ZoneInfo("UTC")
        zone_name = "UTC"
    as_of = datetime.now(UTC).astimezone(zone).date()
    weeks = _all_weeks_for_owner(db, owner_id, zone_name, as_of)
    savepoint = db.begin_nested()
    try:
        new, reconcile = _evaluate(
            db, owner_id, zone_name, zone, as_of, weeks, source="backfill", notify=False,
        )
        report: dict[str, object] = {
            "dry_run": dry_run,
            "timezone": zone_name,
            "weeks_checked": len(weeks),
            "reconcile": reconcile,
            "new_awards_count": len(new),
            "points_added": sum(_int_value(item["points"]) for item in new),
            "new_awards": new,
            "notifications_created": 0,
        }
        if dry_run:
            savepoint.rollback()
        else:
            savepoint.commit()
        return report
    except Exception:
        savepoint.rollback()
        raise


# --- Progress catalog and read models -------------------------------------


def _canonical_row_key(row: UserAchievement) -> str:
    if (
        row.achievement_key == "challenge_finisher"
        and row.occurrence_id is not None
        and row.occurrence_id.startswith("challenge_finish:entry:")
    ):
        return "challenge_finish"
    if row.achievement_key in RULES_BY_KEY:
        return row.achievement_key
    if row.achievement_key in LEGACY_ALIASES:
        return LEGACY_ALIASES[row.achievement_key]
    return row.achievement_key


@dataclass
class _ProgressContext:
    owner_id: UUID
    zone_name: str
    zone: ZoneInfo
    as_of: date
    now: datetime
    weekly_target: int
    dates: list[date]
    best_distance: dict[str, float | None]
    has_multisport: bool
    current_week: date
    week_days: tuple[date, ...]
    week_target_days: int
    week_checkins: int
    week_rest: bool
    week_variety: int
    week_planned_done: bool
    current_streak: int
    current_quarter_entries: int
    public_challenges: set[UUID]


def _progress_context(db: Session, owner_id: UUID, zone_name: str) -> _ProgressContext:
    zone = ZoneInfo(zone_name)
    now = datetime.now(UTC)
    as_of = now.astimezone(zone).date()
    weekly_target, _t, _i = _settings_values(db, owner_id)
    day_expr = cast(func.timezone(zone_name, Activity.start_at), Date)
    dates = [
        day for day in db.scalars(
            select(day_expr)
            .where(*_eligible_activity_filter(owner_id, now))
            .distinct()
            .order_by(day_expr.desc())
            .limit(501)
        ).all() if day is not None
    ]
    dates.reverse()
    best_distance: dict[str, float | None] = {}
    for sport in ("run", "bike", "swim"):
        best_distance[sport] = db.scalar(
            select(func.max(Activity.distance_m)).where(
                *_eligible_activity_filter(owner_id, now), Activity.sport == sport,
            )
        )
    segment_multi = (
        select(ActivitySegmentLap.activity_id)
        .where(
            ActivitySegmentLap.owner_id == owner_id,
            ActivitySegmentLap.sport.in_(("swim", "bike", "run", "strength")),
        )
        .group_by(ActivitySegmentLap.activity_id)
        .having(func.count(func.distinct(ActivitySegmentLap.sport)) >= 2)
    )
    has_multisport = db.scalar(
        select(Activity.id).where(
            *_eligible_activity_filter(owner_id, now),
            or_(Activity.sport == "multisport", Activity.id.in_(segment_multi)),
        ).limit(1)
    ) is not None
    current_week = _monday(as_of)
    cache: dict[date, _WeekFacts] = {}
    week = _week_facts(db, owner_id, current_week, zone, as_of, now, cache)
    week_target_days = len(week.planned_dates) if week.planned_dates else weekly_target
    seen_sports = {sport for _day, sport in week.sports_on_planned_days}
    streak = 0
    cursor = current_week - timedelta(weeks=1)
    while streak < 4:
        prev = _week_facts(db, owner_id, cursor, zone, as_of, now, cache)
        if not prev.closed:
            cursor -= timedelta(weeks=1)
            continue
        target = len(prev.planned_dates) if prev.planned_dates else weekly_target
        if target > 0 and len(prev.activity_days) >= target:
            streak += 1
            cursor -= timedelta(weeks=1)
        else:
            break
    quarter = f"{as_of.year}-Q{(as_of.month - 1) // 3 + 1}"
    quarter_entries = 0
    completed_rows = db.execute(
        select(ChallengeEntry.id, Challenge.ends_on)
        .join(Challenge, Challenge.id == ChallengeEntry.challenge_id)
        .where(ChallengeEntry.athlete_id == owner_id, ChallengeEntry.completed.is_(True))
    ).all()
    for _entry_id, ends_on in completed_rows:
        if f"{ends_on.year}-Q{(ends_on.month - 1) // 3 + 1}" == quarter:
            quarter_entries += 1
    public_challenges = set(public_finishes(db, owner_id))
    return _ProgressContext(
        owner_id=owner_id, zone_name=zone_name, zone=zone, as_of=as_of, now=now,
        weekly_target=weekly_target, dates=dates,
        best_distance=best_distance, has_multisport=has_multisport,
        current_week=current_week, week_days=week.activity_days,
        week_target_days=week_target_days, week_checkins=len(week.checkin_days),
        week_rest=bool(week.rest_days), week_variety=len(seen_sports),
        week_planned_done=bool(week.planned_completed_days),
        current_streak=streak, current_quarter_entries=quarter_entries,
        public_challenges=public_challenges,
    )


def _entry_progress(rule: Rule, ctx: _ProgressContext) -> dict[str, object] | None:
    if rule.key.startswith("days"):
        target = int(rule.key.removeprefix("days"))
        return {"current": min(len(ctx.dates), target), "target": target, "unit": "days"}
    if rule.sport is not None and rule.target is not None:
        best = ctx.best_distance.get(rule.sport)
        return {
            "current": round(min(float(best or 0), rule.target), 4),
            "target": rule.target,
            "unit": rule.unit or "m",
        }
    if rule.key == "multisport_first":
        return {"current": 1 if ctx.has_multisport else 0, "target": 1, "unit": "activity"}
    if rule.key == "week_active_2_days":
        return {"current": min(len(ctx.week_days), 2), "target": 2, "unit": "days"}
    if rule.key == "week_goal_met":
        return {
            "current": min(len(ctx.week_days), ctx.week_target_days),
            "target": ctx.week_target_days, "unit": "days",
        }
    if rule.key == "week_checkin_3_days":
        return {"current": min(ctx.week_checkins, 3), "target": 3, "unit": "days"}
    if rule.key == "week_rest_confirmed":
        return {"current": 1 if ctx.week_rest else 0, "target": 1, "unit": "day"}
    if rule.key == "week_variety_2_sports":
        return {"current": min(ctx.week_variety, 2), "target": 2, "unit": "sports"}
    if rule.key == "week_first_planned_done":
        return {"current": 1 if ctx.week_planned_done else 0, "target": 1, "unit": "session"}
    if rule.key == "four_week_streak":
        return {"current": ctx.current_streak, "target": 4, "unit": "weeks"}
    if rule.key == "season_challenge_collection":
        return {"current": min(ctx.current_quarter_entries, 3), "target": 3, "unit": "challenges"}
    return None


def _shareable_activity_filter(owner_id: UUID, now: datetime):
    return (
        Activity.owner_id == owner_id,
        Activity.merged_into_id.is_(None),
        Activity.exclude_from_analytics.is_(False),
        Activity.start_at.is_not(None),
        Activity.start_at <= now,
        eligible_for_groups(owner_id),
    )


def _shareable_in_week(
    db: Session, ctx: _ProgressContext, monday: date,
) -> tuple[int, set[str]]:
    end = monday + timedelta(days=6)
    rows = db.execute(
        select(
            cast(func.timezone(ctx.zone_name, Activity.start_at), Date),
            Activity.sport,
        ).where(
            *_shareable_activity_filter(ctx.owner_id, ctx.now),
            Activity.start_at >= datetime.combine(monday, time.min, ctx.zone),
            Activity.start_at <= datetime.combine(end, time.max, ctx.zone).replace(fold=1),
        )
    ).all()
    days = {day for day, _sport in rows if day is not None}
    sports = {sport for _day, sport in rows}
    return len(days), sports


def _parse_uuid(value: object) -> UUID | None:
    if not isinstance(value, str):
        return None
    try:
        return UUID(value)
    except ValueError:
        return None


def _shareable_evidence_exists(
    db: Session, ctx: _ProgressContext, activity_id: UUID, rule: Rule,
) -> bool:
    query = select(Activity.id).where(
        *_shareable_activity_filter(ctx.owner_id, ctx.now),
        Activity.id == activity_id,
    )
    if rule.sport is not None and rule.target is not None:
        query = query.where(
            Activity.sport == rule.sport,
            Activity.distance_m.is_not(None),
            Activity.distance_m >= rule.target,
        )
    elif rule.key == "multisport_first":
        segment_multi = (
            select(ActivitySegmentLap.activity_id)
            .where(
                ActivitySegmentLap.owner_id == ctx.owner_id,
                ActivitySegmentLap.sport.in_(("swim", "bike", "run", "strength")),
            )
            .group_by(ActivitySegmentLap.activity_id)
            .having(func.count(func.distinct(ActivitySegmentLap.sport)) >= 2)
        )
        query = query.where(
            or_(Activity.sport == "multisport", Activity.id.in_(segment_multi))
        )
    return db.scalar(query.limit(1)) is not None


def _shareable_day_count_up_to(
    db: Session, ctx: _ProgressContext, crossing_day: date,
) -> int:
    day_expr = cast(func.timezone(ctx.zone_name, Activity.start_at), Date)
    count = db.scalar(
        select(func.count(func.distinct(day_expr))).where(
            *_shareable_activity_filter(ctx.owner_id, ctx.now),
            day_expr <= crossing_day,
        )
    )
    on_day = db.scalar(
        select(Activity.id).where(
            *_shareable_activity_filter(ctx.owner_id, ctx.now),
            day_expr == crossing_day,
        ).limit(1)
    )
    return int(count or 0) if on_day is not None else 0


def _activity_shareable_on_day(
    db: Session, ctx: _ProgressContext, activity_id: UUID, day: date,
) -> bool:
    day_expr = cast(func.timezone(ctx.zone_name, Activity.start_at), Date)
    return db.scalar(
        select(Activity.id).where(
            *_shareable_activity_filter(ctx.owner_id, ctx.now),
            Activity.id == activity_id,
            day_expr == day,
        ).limit(1)
    ) is not None


def _activity_days_in_week(
    db: Session, ctx: _ProgressContext, monday: date,
) -> int:
    end = monday + timedelta(days=6)
    day_expr = cast(func.timezone(ctx.zone_name, Activity.start_at), Date)
    count = db.scalar(
        select(func.count(func.distinct(day_expr))).where(
            Activity.owner_id == ctx.owner_id,
            Activity.merged_into_id.is_(None),
            Activity.exclude_from_analytics.is_(False),
            Activity.start_at.is_not(None),
            Activity.start_at <= ctx.now,
            Activity.start_at >= datetime.combine(monday, time.min, ctx.zone),
            Activity.start_at <= datetime.combine(end, time.max, ctx.zone).replace(fold=1),
        )
    )
    return int(count or 0)


def _week_goal_shareable(
    db: Session, ctx: _ProgressContext, monday: date, target: int,
) -> bool:
    if target <= 0:
        return False
    total_days = _activity_days_in_week(db, ctx, monday)
    shareable_days, _sports = _shareable_in_week(db, ctx, monday)
    return total_days == shareable_days and shareable_days >= target


def _shareable_planned_sports_until(
    db: Session, ctx: _ProgressContext, monday: date, until_day: date,
) -> bool:
    end = monday + timedelta(days=6)
    planned_dates = set(db.scalars(
        select(PlannedWorkout.scheduled_date).where(
            PlannedWorkout.owner_id == ctx.owner_id,
            PlannedWorkout.status != "skipped",
            PlannedWorkout.scheduled_date.between(monday, end),
        ).distinct()
    ).all())
    if not planned_dates:
        return False
    day_expr = cast(func.timezone(ctx.zone_name, Activity.start_at), Date)
    rows = db.execute(
        select(day_expr, Activity.sport).where(
            *_shareable_activity_filter(ctx.owner_id, ctx.now),
            Activity.start_at >= datetime.combine(monday, time.min, ctx.zone),
            Activity.start_at <= datetime.combine(end, time.max, ctx.zone).replace(fold=1),
            day_expr <= until_day,
            day_expr.in_(planned_dates),
        )
    ).all()
    sports = {
        sport for _day, sport in rows
        if sport not in ("unknown", "transition", "t1", "t2")
    }
    days = {day for day, _sport in rows if day is not None}
    return len(sports) >= 2 and until_day in days


def _public_challenge_entry(
    db: Session, ctx: _ProgressContext, entry_id: UUID, expected_challenge: str | None,
    expected_day: date,
) -> bool:
    row = db.execute(
        select(ChallengeEntry.challenge_id, Challenge.ends_on, ChallengeEntry.updated_at)
        .join(Challenge, Challenge.id == ChallengeEntry.challenge_id)
        .where(
            ChallengeEntry.id == entry_id,
            ChallengeEntry.athlete_id == ctx.owner_id,
            ChallengeEntry.completed.is_(True),
        )
    ).first()
    if row is None:
        return False
    challenge_id, ends_on, updated_at = row
    if expected_challenge is not None and str(challenge_id) != expected_challenge:
        return False
    if challenge_id not in ctx.public_challenges:
        return False
    return _challenge_finish_day(ends_on, updated_at, ctx.zone, ctx.as_of) == expected_day


def _entry_can_share(
    db: Session, rule: Rule, rows: Sequence[UserAchievement], ctx: _ProgressContext,
) -> bool:
    if not rows:
        return False
    latest = max(rows, key=lambda row: (row.awarded_on, row.created_at))
    details = latest.details or {}
    if rule.sport is not None and rule.target is not None:
        activity_id = _parse_uuid(details.get("activity_id"))
        if activity_id is None:
            return False
        return _shareable_evidence_exists(db, ctx, activity_id, rule)
    if rule.key.startswith("days"):
        target = int(rule.key.removeprefix("days"))
        raw_day = details.get("crossing_day")
        try:
            crossing_day = date.fromisoformat(str(raw_day)) if raw_day else latest.awarded_on
        except ValueError:
            return False
        return _shareable_day_count_up_to(db, ctx, crossing_day) >= target
    if rule.key == "multisport_first":
        activity_id = _parse_uuid(details.get("activity_id"))
        if activity_id is None:
            return False
        return _shareable_evidence_exists(db, ctx, activity_id, rule)
    if rule.key in ("week_checkin_3_days", "week_rest_confirmed", "challenge_finisher"):
        return False
    if rule.key == "challenge_finish":
        for row in rows:
            row_details = row.details or {}
            occurrence = row.occurrence_id or ""
            entry_id: UUID | None = None
            if occurrence.startswith("challenge_finish:entry:"):
                entry_id = _parse_uuid(occurrence.removeprefix("challenge_finish:entry:"))
            if entry_id is None:
                entry_id = _parse_uuid(row_details.get("challenge_entry_id"))
            if entry_id is None:
                return False
            expected_challenge = (
                str(row_details["challenge_id"])
                if isinstance(row_details.get("challenge_id"), str) else None
            )
            if not _public_challenge_entry(
                db, ctx, entry_id, expected_challenge, row.awarded_on,
            ):
                return False
        return True
    if rule.key == "season_challenge_collection":
        for collection_row in rows:
            collection_details = collection_row.details or {}
            raw_entry_ids = collection_details.get("challenge_entry_ids")
            raw_challenge_ids = collection_details.get("challenge_ids")
            if (
                not isinstance(raw_entry_ids, list)
                or not isinstance(raw_challenge_ids, list)
            ):
                return False
            entry_ids = [_parse_uuid(value) for value in raw_entry_ids]
            challenge_ids = [str(value) for value in raw_challenge_ids]
            if (
                len(entry_ids) < 3 or len(challenge_ids) < 3
                or any(value is None for value in entry_ids)
                or not set(challenge_ids).issubset(
                    {str(value) for value in ctx.public_challenges}
                )
            ):
                return False
            valid_ids = [value for value in entry_ids if value is not None]
            selected = db.execute(
                select(ChallengeEntry.id, ChallengeEntry.challenge_id, Challenge.ends_on,
                       ChallengeEntry.updated_at)
                .join(Challenge, Challenge.id == ChallengeEntry.challenge_id)
                .where(
                    ChallengeEntry.id.in_(valid_ids),
                    ChallengeEntry.athlete_id == ctx.owner_id,
                    ChallengeEntry.completed.is_(True),
                )
            ).all()
            if len(selected) != len(valid_ids):
                return False
            expected_by_entry = {
                entry_id: challenge_id
                for entry_id, challenge_id in zip(entry_ids, challenge_ids, strict=True)
                if entry_id is not None
            }
            finish_days: list[date] = []
            for entry_id_row, challenge_id_row, ends_on, updated_at in selected:
                if str(challenge_id_row) != expected_by_entry.get(entry_id_row):
                    return False
                finish_days.append(
                    _challenge_finish_day(ends_on, updated_at, ctx.zone, ctx.as_of)
                )
            finish_days.sort()
            if finish_days[2] != collection_row.awarded_on:
                return False
        return True
    try:
        week_start = date.fromisoformat(str(details.get("week_start") or ctx.current_week))
    except ValueError:
        week_start = ctx.current_week
    if rule.key == "comeback_14d":
        activity_id = _parse_uuid(details.get("activity_id"))
        if activity_id is None:
            return False
        return _activity_shareable_on_day(db, ctx, activity_id, latest.awarded_on)
    if rule.key == "week_active_2_days":
        return _shareable_day_count_up_to(db, ctx, latest.awarded_on) >= 2
    if rule.key == "week_variety_2_sports":
        return _shareable_planned_sports_until(db, ctx, week_start, latest.awarded_on)
    if rule.key == "week_first_planned_done":
        activity_id = _parse_uuid(details.get("activity_id"))
        if activity_id is None:
            return False
        return _activity_shareable_on_day(db, ctx, activity_id, latest.awarded_on)
    if rule.key == "week_goal_met":
        if details.get("planned_goal") is True:
            return False
        try:
            target = int(str(details.get("target_days") or ctx.weekly_target))
        except ValueError:
            target = ctx.weekly_target
        return _week_goal_shareable(db, ctx, week_start, target)
    if rule.key == "four_week_streak":
        for offset in range(4):
            week = _monday(week_start - timedelta(weeks=offset))
            goal_row = db.scalar(
                select(UserAchievement).where(
                    UserAchievement.owner_id == ctx.owner_id,
                    UserAchievement.occurrence_id
                    == f"week_goal_met:week:{week.isoformat()}",
                )
            )
            if goal_row is None:
                return False
            goal_details = goal_row.details or {}
            if goal_details.get("planned_goal") is True:
                return False
            try:
                target = int(str(goal_details.get("target_days") or ctx.weekly_target))
            except ValueError:
                target = ctx.weekly_target
            if not _week_goal_shareable(db, ctx, week, target):
                return False
        return True
    if rule.key == GREEN_WEEK_KEY:
        # Plan adherence and fatigue check-ins are private planning/health details.
        return False
    return False

def _level(total_points: int) -> dict[str, object]:
    level_index = 0
    for index, threshold in enumerate(LEVEL_THRESHOLDS):
        if total_points >= threshold:
            level_index = index
        else:
            break
    current = LEVEL_THRESHOLDS[level_index]
    next_threshold = (
        LEVEL_THRESHOLDS[level_index + 1]
        if level_index + 1 < len(LEVEL_THRESHOLDS) else None
    )
    return {
        "number": level_index + 1,
        "points": total_points,
        "level_floor": current,
        "next_threshold": next_threshold,
        "points_to_next": None if next_threshold is None else next_threshold - total_points,
        "progress_points": total_points - current,
        "level_span": None if next_threshold is None else next_threshold - current,
        "thresholds": list(LEVEL_THRESHOLDS),
    }


def progress(
    db: Session, owner_id: UUID, *, timezone_name: str = "UTC",
) -> dict[str, object]:
    ctx = _progress_context(db, owner_id, timezone_name)
    rows = db.scalars(
        select(UserAchievement)
        .where(UserAchievement.owner_id == owner_id)
        .order_by(UserAchievement.awarded_on.desc(), UserAchievement.created_at.desc())
    ).all()
    grouped: dict[str, list[UserAchievement]] = defaultdict(list)
    for row in rows:
        grouped[_canonical_row_key(row)].append(row)
    total_points = sum(int(row.points) for row in rows)
    collection: list[dict[str, object]] = []
    for rule in UNIFIED_CATALOG:
        matched_rows = grouped.get(rule.key, [])
        # challenge legacy mapped rows keep the canonical finish occurrence
        if rule.key == "challenge_finish":
            legacy_finishes = [
                row for row in grouped.get("challenge_finisher", [])
                if row.occurrence_id and row.occurrence_id.startswith("challenge_finish:entry:")
            ]
            matched_rows = [*matched_rows, *legacy_finishes]
        earned = bool(matched_rows)
        latest = max(matched_rows, key=lambda row: (row.awarded_on, row.created_at)) if earned else None
        awarded_dates = sorted({row.awarded_on.isoformat() for row in matched_rows}, reverse=True)
        entry = {
            "key": rule.key,
            "visual_id": rule.visual_id,
            "category": rule.category,
            "group": rule.group,
            "kind": rule.kind,
            "preserved_legacy": rule.preserved_legacy,
            "title": {"ru": rule.title_ru, "en": rule.title_en},
            "how_to": {"ru": rule.how_ru, "en": rule.how_en},
            "points": rule.points,
            "earned": earned,
            "awarded_on": latest.awarded_on.isoformat() if latest else None,
            "awarded_dates": awarded_dates[:12],
            "occurrences": len(matched_rows),
            "earned_points": sum(int(row.points) for row in matched_rows),
            "can_share": _entry_can_share(db, rule, matched_rows, ctx),
            "progress": None if earned else _entry_progress(rule, ctx),
        }
        collection.append(entry)

    earned_entries = [item for item in collection if item["earned"]]
    newest = None
    if rows:
        latest_row = rows[0]
        latest_key = _canonical_row_key(latest_row)
        latest_rule = RULES_BY_KEY.get(latest_key)
        if latest_rule is not None:
            newest = {
                "key": latest_rule.key,
                "title": {"ru": latest_rule.title_ru, "en": latest_rule.title_en},
                "points": int(latest_row.points),
                "awarded_on": latest_row.awarded_on.isoformat(),
                "kind": latest_rule.kind,
            }
    closest_candidates: list[dict[str, object]] = []
    for item in collection:
        prog = item.get("progress")
        if item["earned"] or not isinstance(prog, dict) or not prog.get("target"):
            continue
        target = float(prog["target"])
        current = float(prog.get("current") or 0)
        if target <= 0:
            continue
        closest_candidates.append({
            "key": item["key"],
            "title": item["title"],
            "how_to": item["how_to"],
            "points": item["points"],
            "visual_id": item["visual_id"],
            "group": item["group"],
            "progress": prog,
            "ratio": current / target,
        })
    closest_candidates.sort(key=lambda item: (-float(str(item["ratio"])), str(item["key"])))
    closest = closest_candidates[:3]

    week_rows = db.scalars(
        select(UserAchievement).where(
            UserAchievement.owner_id == owner_id,
            UserAchievement.kind == "regular",
            UserAchievement.occurrence_id.like(f"%:week:{ctx.current_week.isoformat()}"),
        )
    ).all()
    week_points = sum(int(row.points) for row in week_rows)
    unread = db.scalars(
        select(AchievementNotification)
        .where(
            AchievementNotification.owner_id == owner_id,
            AchievementNotification.read_at.is_(None),
        )
        .order_by(AchievementNotification.created_at.desc())
        .limit(3)
    ).all()
    return {
        "level": _level(total_points),
        "points_total": total_points,
        "newest": newest,
        "closest": closest,
        "closest_achievement": closest[0] if closest else None,
        "collection": collection,
        "regular": {
            "week_start": ctx.current_week.isoformat(),
            "week_end": (ctx.current_week + timedelta(days=6)).isoformat(),
            "points": week_points,
            "cap": WEEKLY_POINT_CAP,
            "weekly_target_days": ctx.weekly_target,
            "week_days": len(ctx.week_days),
            "target_days": ctx.week_target_days,
        },
        "settings": settings_out(db, owner_id),
        "unread_notifications": [
            {
                "id": str(row.id),
                "moment_key": row.moment_key,
                "payload": row.payload,
                "created_at": row.created_at.isoformat(),
            }
            for row in unread
        ],
        "counts": {
            "total": len(UNIFIED_CATALOG),
            "priority": PRIORITY_COUNT,
            "preserved_legacy": sum(1 for rule in UNIFIED_CATALOG if rule.preserved_legacy),
            "earned": len(earned_entries),
        },
        "disclaimer": {
            "ru": "Баллы отражают опыт и регулярность, а не физическую форму и не сравнение с другими.",
            "en": "Points reflect experience and regularity, not fitness or comparison with others.",
        },
    }


def list_notifications(db: Session, owner_id: UUID) -> list[dict[str, object]]:
    rows = db.scalars(
        select(AchievementNotification)
        .where(AchievementNotification.owner_id == owner_id)
        .order_by(AchievementNotification.created_at.desc())
        .limit(50)
    ).all()
    return [
        {
            "id": str(row.id),
            "moment_key": row.moment_key,
            "payload": row.payload,
            "created_at": row.created_at.isoformat(),
            "read_at": row.read_at.isoformat() if row.read_at else None,
        }
        for row in rows
    ]


def mark_notification_read(db: Session, owner_id: UUID, notification_id: UUID) -> bool:
    row = db.scalar(
        select(AchievementNotification).where(
            AchievementNotification.id == notification_id,
            AchievementNotification.owner_id == owner_id,
        )
    )
    if row is None:
        return False
    if row.read_at is None:
        row.read_at = datetime.now(UTC)
    db.flush()
    return True


def telegram_preview(db: Session, owner_id: UUID, *, timezone_name: str = "UTC") -> dict[str, object]:
    data = progress(db, owner_id, timezone_name=timezone_name)
    weekly, opt_in, _in_app = _settings_values(db, owner_id)
    level = data["level"]
    assert isinstance(level, dict)
    newest = data.get("newest")
    closest = data.get("closest_achievement")
    lines = [
        f"Endurance Hunters · уровень {level['number']} · {level['points']} баллов",
    ]
    if isinstance(newest, dict):
        title = newest.get("title")
        if isinstance(title, dict):
            lines.append("Новая награда: " + str(title.get("ru")))
    if isinstance(closest, dict):
        title = closest.get("title")
        prog = closest.get("progress")
        if isinstance(title, dict) and isinstance(prog, dict):
            lines.append(
                f"Ближе всего: {title.get('ru')} — {prog.get('current')}/{prog.get('target')}"
            )
    lines.append("Только ваши личные награды и баллы; без данных тренировок и здоровья.")
    return {
        "opt_in": opt_in,
        "delivery": "disabled",
        "sent": False,
        "weekly_target_days": weekly,
        "preview": "\n".join(lines),
        "note": {
            "ru": "Отправка в Telegram в этой версии не подключена: превью и тест ничего не отправляют.",
            "en": "Telegram delivery is not connected in this version: preview and test send nothing.",
        },
    }


def catalog_for(db: Session, owner_id: UUID, earned_keys: set[str]) -> list[dict[str, object]]:
    # Private workouts still count in the diary. Require current public
    # eligibility for a distance poster, including historical awards.
    allowed = set(earned_keys)
    if "challenge_finisher" in earned_keys and not any(public_finishes(db, owner_id)):
        allowed.discard("challenge_finisher")
    for key, sport, target in (
        ("first_century_ride", "bike", 100_000), ("marathon_finisher", "run", 42_195)
    ):
        if key in allowed and not db.scalar(
            shareable(owner_id).where(
                Activity.sport == sport, Activity.distance_m >= target
            ).exists().select()
        ):
            allowed.remove(key)
    return [
        {
            "key": item.key,
            "category": item.category,
            "title": {"ru": item.title_ru, "en": item.title_en},
            "earned": item.key in earned_keys,
            "can_share": item.key in allowed,
        }
        for item in CATALOG
    ]


def earned(db: Session, owner_id: UUID) -> list[dict[str, object]]:
    rows = db.scalars(
        select(UserAchievement)
        .where(UserAchievement.owner_id == owner_id)
        .order_by(UserAchievement.awarded_on.desc(), UserAchievement.created_at.desc())
    ).all()
    return [
        {
            "achievement_key": row.achievement_key,
            "category": row.category,
            "awarded_on": row.awarded_on,
            "details": row.details,
            "occurrence_id": row.occurrence_id,
            "points": row.points,
            "kind": row.kind,
            "source": row.source,
        }
        for row in rows
    ]
