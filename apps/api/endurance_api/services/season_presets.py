"""Curated, guardrail-compliant season plan presets (RU/EN).

Pure deterministic generators: given a preset slug, start date and locale,
returns structured workouts with valid Workout DSL and gentle week-to-week load
progression (<=10% growth, deload every 4th week, taper in final week(s)).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Literal

from endurance_api.services import workout_dsl
from endurance_api.services.methodology_catalog import (
    Experience,
    Goal,
    IntensityDistribution,
    Locale,
    LocalizedText,
    SeasonStructure,
    WorkoutFocus,
)

PresetSport = Literal["running", "triathlon"]


@dataclass(frozen=True)
class PresetWorkoutSpec:
    scheduled_date: date
    sport: workout_dsl.Sport
    name: str
    workout_dsl: str


@dataclass(frozen=True)
class SeasonPreset:
    slug: str
    sport: PresetSport
    weeks: int
    sessions_per_week: int
    experience: Experience
    goal: Goal
    season_structure: SeasonStructure
    intensity_distribution: IntensityDistribution
    workout_focus: WorkoutFocus
    title: LocalizedText
    summary: LocalizedText


SEASON_PRESETS: tuple[SeasonPreset, ...] = (
    SeasonPreset(
        slug="run_10k_8w",
        sport="running",
        weeks=8,
        sessions_per_week=4,
        experience="beginner_lt_1y",
        goal="speed",
        season_structure="linear",
        intensity_distribution="polarized_80_20",
        workout_focus="speed",
        title=LocalizedText("10 км · 8 недель", "10 km · 8 weeks"),
        summary=LocalizedText(
            "4 пробежки в неделю: аэробная база, одна качественная работа, "
            "длительная и подводка на 8-й неделе.",
            "4 runs per week: aerobic base, one quality session, "
            "a weekend long run, and a week-8 taper.",
        ),
    ),
    SeasonPreset(
        slug="run_hm_12w",
        sport="running",
        weeks=12,
        sessions_per_week=4,
        experience="beginner_lt_1y",
        goal="endurance",
        season_structure="linear",
        intensity_distribution="polarized_80_20",
        workout_focus="endurance",
        title=LocalizedText("Полумарафон 21,1 км · 12 недель", "Half Marathon 21.1 km · 12 weeks"),
        summary=LocalizedText(
            "4 пробежки в неделю с плавным ростом длительной, разгрузкой "
            "каждую 4-ю неделю и подводкой.",
            "4 runs per week with gradual long-run build, every-4th-week "
            "deload, and a race-week taper.",
        ),
    ),
    SeasonPreset(
        slug="run_marathon_16w",
        sport="running",
        weeks=16,
        sessions_per_week=4,
        experience="amateur_1_3y",
        goal="endurance",
        season_structure="pyramid",
        intensity_distribution="pyramidal",
        workout_focus="endurance",
        title=LocalizedText("Марафон 42,2 км · 16 недель", "Marathon 42.2 km · 16 weeks"),
        summary=LocalizedText(
            "16 недель по 4 пробежки: база, темповые отрезки, длительные "
            "до 2,5 ч и двухнедельная подводка.",
            "16 weeks at 4 runs/week: base, steady tempo work, long runs "
            "up to 2.5 h, and a 2-week taper.",
        ),
    ),
    SeasonPreset(
        slug="tri_703_16w",
        sport="triathlon",
        weeks=16,
        sessions_per_week=7,
        experience="amateur_1_3y",
        goal="endurance",
        season_structure="pyramid",
        intensity_distribution="pyramidal",
        workout_focus="endurance",
        title=LocalizedText("Half Ironman 70.3 · 16 недель", "Half Ironman 70.3 · 16 weeks"),
        summary=LocalizedText(
            "7 занятий в неделю (2 плавания, 2 велосипеда, 3 бега с субботним бриком вел+бег), "
            "разгрузка раз в 4 недели и подводка.",
            "7 sessions per week (2 swims, 2 rides, 3 runs including a Saturday bike+run brick), "
            "4th-week recovery, and a 2-week taper.",
        ),
    ),
    SeasonPreset(
        slug="run_marathon_adv_16w",
        sport="running",
        weeks=16,
        sessions_per_week=6,
        experience="experienced_5y_plus",
        goal="endurance",
        season_structure="pyramid",
        intensity_distribution="polarized_80_20",
        workout_focus="endurance",
        title=LocalizedText(
            "Марафон 42,2 км · продвинутый (16 нед)",
            "Marathon 42.2 km · advanced (16w)",
        ),
        summary=LocalizedText(
            "6 пробежек в неделю для опытных: пороговые блоки, многоблочные длительные "
            "до 2,5 ч с ускорениями и прогрессивным финишем, разгрузка и подводка.",
            "6 runs per week for experienced runners: threshold blocks, multi-block long runs "
            "up to 2.5 h with pickups and fast finishes, deloads, and taper.",
        ),
    ),
    SeasonPreset(
        slug="tri_im_1406_16w",
        sport="triathlon",
        weeks=16,
        sessions_per_week=10,
        experience="experienced_5y_plus",
        goal="endurance",
        season_structure="block",
        intensity_distribution="pyramidal",
        workout_focus="endurance",
        title=LocalizedText(
            "Ironman 140.6 · 16 недель (опытный)",
            "Ironman 140.6 · 16 weeks (experienced)",
        ),
        summary=LocalizedText(
            "10 занятий в неделю (3 плавания, 3 вела, 4 бега с субботним бриком), "
            "сдвоенные дни, многоблочный вел до 3,5+ ч, разгрузка и подводка.",
            "10 sessions per week (3 swims, 3 rides, 4 runs incl. Saturday brick), "
            "double days, multi-block rides up to 3.5h+, recovery weeks, and taper.",
        ),
    ),
)

_BY_SLUG: dict[str, SeasonPreset] = {p.slug: p for p in SEASON_PRESETS}


def get_preset(slug: str) -> SeasonPreset | None:
    return _BY_SLUG.get(slug)


def preset_catalog(locale: Locale = "ru") -> list[dict[str, object]]:
    return [
        {
            "slug": p.slug,
            "sport": p.sport,
            "weeks": p.weeks,
            "sessions_per_week": p.sessions_per_week,
            "experience": p.experience,
            "goal": p.goal,
            "season_structure": p.season_structure,
            "intensity_distribution": p.intensity_distribution,
            "workout_focus": p.workout_focus,
            "title": p.title.for_locale(locale),
            "summary": p.summary.for_locale(locale),
        }
        for p in SEASON_PRESETS
    ]


def _week_scale(week_idx: int, total_weeks: int) -> float:
    """Smooth weekly volume multiplier: <=8% step up, deload on week 4/8/12, taper at end."""
    if week_idx == total_weeks - 1:
        return 0.65
    if total_weeks >= 12 and week_idx == total_weeks - 2:
        return 0.80
    # 4th-week recovery (0-indexed: 3, 7, 11)
    if (week_idx + 1) % 4 == 0:
        return 0.82
    block = week_idx // 4
    pos_in_block = week_idx % 4  # 0, 1, 2
    # Gentle step inside each 3-week build, capped for realistic amateur volume
    return min(1.36, 1.0 + block * 0.08 + pos_in_block * 0.05)


def _round5(minutes: float, minimum: int = 20) -> int:
    return max(minimum, int(round(minutes / 5.0) * 5))


def build_preset_workouts(
    preset: SeasonPreset, start_date: date, locale: Locale = "ru"
) -> list[PresetWorkoutSpec]:
    """Generate structured, guardrail-safe workouts across every week of the preset."""
    ru = locale == "ru"
    items: list[PresetWorkoutSpec] = []

    for w in range(preset.weeks):
        week_start = start_date + timedelta(days=w * 7)
        scale = _week_scale(w, preset.weeks)
        is_taper = w >= preset.weeks - (2 if preset.weeks >= 12 else 1)
        is_deload = (w + 1) % 4 == 0 and not is_taper

        if preset.slug == "run_marathon_adv_16w":
            easy_m = _round5(45 * scale, 30)
            med_m = _round5(65 * scale, 40)
            rec_m = _round5(35 * scale, 25)
            long_m = _round5(115 * scale, 60)

            # Mon (day 0): Easy aerobic run
            items.append(
                PresetWorkoutSpec(
                    scheduled_date=week_start + timedelta(days=0),
                    sport="running",
                    name="Лёгкий бег" if ru else "Easy aerobic run",
                    workout_dsl=f"{easy_m}m Z2",
                )
            )
            # Tue (day 1): Threshold intervals / light tempo on deload & taper
            if is_deload or is_taper:
                q_name = "Спокойный темповый бег" if ru else "Controlled tempo run"
                q_dsl = f"10m Z2\n{_round5(easy_m * 0.55, 15)}m Z3\n10m Z1"
            else:
                rep_m = 6 if w < 6 else 8
                q_name = (
                    f"Пороговые блоки 4×{rep_m}′"
                    if ru
                    else f"Threshold blocks 4×{rep_m}′"
                )
                q_dsl = f"12m Z2\n4x ({rep_m}m Z4 / 2m Z1)\n10m Z1"
            items.append(
                PresetWorkoutSpec(
                    scheduled_date=week_start + timedelta(days=1),
                    sport="running",
                    name=q_name,
                    workout_dsl=q_dsl,
                )
            )
            # Wed (day 2): Medium-long aerobic run
            items.append(
                PresetWorkoutSpec(
                    scheduled_date=week_start + timedelta(days=2),
                    sport="running",
                    name="Средне-длительный бег" if ru else "Medium-long aerobic run",
                    workout_dsl=f"{med_m}m Z2",
                )
            )
            # Thu (day 3): Easy run + strides
            base_part = max(20, easy_m - 10)
            items.append(
                PresetWorkoutSpec(
                    scheduled_date=week_start + timedelta(days=3),
                    sport="running",
                    name="Лёгкий бег + ускорения 6×20″" if ru else "Easy run + 6×20″ strides",
                    workout_dsl=f"{base_part}m Z2\n6x (20s Z5 / 60s Z1)\n2m Z1",
                )
            )
            # Fri (day 4): Recovery jog
            items.append(
                PresetWorkoutSpec(
                    scheduled_date=week_start + timedelta(days=4),
                    sport="running",
                    name="Восстановительная пробежка" if ru else "Recovery jog",
                    workout_dsl=f"{rec_m}m Z1",
                )
            )
            # Sun (day 6): Multi-block long run with pickups & progressive finish
            if is_deload or is_taper:
                long_name = "Длительный аэробный бег" if ru else "Long aerobic run"
                long_dsl = f"10m Z1\n{max(35, long_m - 15)}m Z2\n5m Z1"
            else:
                z2_mid = max(35, long_m - 52)
                long_name = (
                    "Длительный бег: ускорения + финиш Z3"
                    if ru
                    else "Long run: pickups + Z3 finish"
                )
                long_dsl = f"15m Z2\n8x (20s Z5 / 70s Z1)\n{z2_mid}m Z2\n20m Z3\n5m Z1"
            items.append(
                PresetWorkoutSpec(
                    scheduled_date=week_start + timedelta(days=6),
                    sport="running",
                    name=long_name,
                    workout_dsl=long_dsl,
                )
            )
        elif preset.sport == "running":
            base_easy = (
                35 if preset.slug == "run_10k_8w" else (40 if preset.slug == "run_hm_12w" else 45)
            )
            base_long = (
                55 if preset.slug == "run_10k_8w" else (70 if preset.slug == "run_hm_12w" else 90)
            )
            easy_m = _round5(base_easy * scale, 25)
            mid_m = _round5((base_easy + 5) * scale, 25)
            long_m = _round5(base_long * scale, 35)

            # Tue (day 1): Easy aerobic run
            items.append(
                PresetWorkoutSpec(
                    scheduled_date=week_start + timedelta(days=1),
                    sport="running",
                    name="Лёгкий бег" if ru else "Easy aerobic run",
                    workout_dsl=f"{easy_m}m Z2",
                )
            )
            # Thu (day 3): Quality / tempo (lighter on deload/taper)
            if is_deload or is_taper:
                q_name = "Спокойный бег + ускорения" if ru else "Easy run + light strides"
                q_dsl = f"{_round5(easy_m * 0.9, 25)}m Z2"
            elif preset.slug == "run_10k_8w":
                reps = 3 if w < 3 else 4
                q_name = "Интервалы в темпе 10 км" if ru else "10K threshold intervals"
                q_dsl = f"10m Z1\n{reps}x (5m Z4 / 2m Z1)\n10m Z1"
            else:
                tempo_m = _round5(20 * min(scale, 1.25), 15)
                q_name = "Темповый бег" if ru else "Steady tempo run"
                q_dsl = f"10m Z1\n{tempo_m}m Z3\n10m Z1"
            items.append(
                PresetWorkoutSpec(
                    scheduled_date=week_start + timedelta(days=3),
                    sport="running",
                    name=q_name,
                    workout_dsl=q_dsl,
                )
            )
            # Sat (day 5): Easy recovery / shakeout
            items.append(
                PresetWorkoutSpec(
                    scheduled_date=week_start + timedelta(days=5),
                    sport="running",
                    name="Восстановительный бег" if ru else "Recovery run",
                    workout_dsl=f"{_round5(mid_m * 0.85, 25)}m Z1",
                )
            )
            # Sun (day 6): Long run
            items.append(
                PresetWorkoutSpec(
                    scheduled_date=week_start + timedelta(days=6),
                    sport="running",
                    name="Длительный бег" if ru else "Long aerobic run",
                    workout_dsl=f"{long_m}m Z2",
                )
            )
        elif preset.slug == "tri_im_1406_16w":
            # Ironman 140.6 (experienced): 10 sessions/wk (3 swims, 3 bikes, 4 runs incl. Sat brick)
            swim_long = _round5(45 * scale, 30)
            swim_mid = _round5(45 * scale, 30)
            swim_easy = _round5(40 * scale, 25)
            bike_q = _round5(75 * scale, 45)
            bike_mid = _round5(60 * scale, 35)
            bike_long = _round5(165 * scale, 90)
            run_easy = _round5(40 * scale, 25)
            run_q = _round5(60 * scale, 35)
            brick_run = _round5(30 * scale, 20)
            run_long = _round5(105 * scale, 55)

            if is_deload or is_taper:
                swim_long_name = "Плавание: спокойная база" if ru else "Swim: easy aerobic"
                swim_long_dsl = f"10m Z1\n{max(15, swim_long - 15)}m Z2\n5m Z1"
                bike_q_name = "Вел: спокойная база Z2" if ru else "Bike: easy Z2"
                bike_q_dsl = f"5m Z1\n{max(35, bike_q - 10)}m Z2\n5m Z1"
                run_q_name = "Бег: спокойная база" if ru else "Run: easy aerobic"
                run_q_dsl = f"10m Z1\n{max(20, run_q - 15)}m Z2\n5m Z1"
                bike_long_name = (
                    "Брик · спокойный вел Z2" if ru else "Brick · steady Z2 bike"
                )
                bike_long_dsl = f"10m Z1\n{max(70, bike_long - 20)}m Z2\n10m Z1"
                brick_run_dsl = f"{brick_run}m Z2"
                run_long_dsl = f"10m Z1\n{max(40, run_long - 15)}m Z2\n5m Z1"
            else:
                swim_long_name = "Плавание: LT1 + скорость" if ru else "Swim: LT1 + speed"
                swim_main = max(15, swim_long - 25)
                swim_long_dsl = f"10m Z1\n5x (1m Z5 / 1m Z1)\n{swim_main}m Z2\n5m Z1"
                bike_q_name = "Вел: многоблочный темп" if ru else "Bike: multi-block tempo"
                bike_blk = _round5((bike_q - 35) / 3.0, 10)
                bike_q_dsl = f"5m Z1\n10m Z2\n3x ({bike_blk}m Z3 / 5m Z2)\n5m Z1"
                run_q_name = "Бег: пороговые блоки" if ru else "Run: threshold blocks"
                run_rep = 6 if w < 6 else 8
                run_base = max(10, run_q - 18 - 4 * (run_rep + 2))
                run_q_dsl = f"{10 + run_base}m Z2\n4x ({run_rep}m Z4 / 2m Z1)\n8m Z1"
                bike_long_name = (
                    "Брик · длинный вел: ускорения + LT1"
                    if ru
                    else "Brick · long bike: on's + LT1"
                )
                long_blk = _round5((bike_long - 55) / 3.0, 25)
                bike_long_dsl = (
                    f"5m Z1\n10m Z2\n10x (20s Z5 / 40s Z1)\n5m Z2\n"
                    f"3x ({long_blk}m Z2 / 5m Z1)\n10m Z2\n5m Z1"
                )
                brick_run_dsl = f"15m Z2\n{max(10, brick_run - 15)}m Z3"
                run_long_dsl = f"10m Z1\n{max(35, run_long - 35)}m Z2\n20m Z3\n5m Z1"

            items.extend(
                [
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=0),
                        sport="swimming",
                        name=swim_long_name,
                        workout_dsl=swim_long_dsl,
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=1),
                        sport="cycling",
                        name=bike_q_name,
                        workout_dsl=bike_q_dsl,
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=1),
                        sport="running",
                        name="Бег: лёгкая база" if ru else "Run: easy aerobic",
                        workout_dsl=f"{run_easy}m Z2",
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=2),
                        sport="swimming",
                        name="Плавание: объём CSS" if ru else "Swim: CSS endurance",
                        workout_dsl=f"{swim_mid}m Z2",
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=3),
                        sport="running",
                        name=run_q_name,
                        workout_dsl=run_q_dsl,
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=3),
                        sport="cycling",
                        name="Вел: ровная база Z2" if ru else "Bike: steady Z2",
                        workout_dsl=f"{bike_mid}m Z2",
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=4),
                        sport="swimming",
                        name="Плавание: техника и ритм" if ru else "Swim: rhythm & technique",
                        workout_dsl=f"{swim_easy}m Z2",
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=5),
                        sport="cycling",
                        name=bike_long_name,
                        workout_dsl=bike_long_dsl,
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=5),
                        sport="running",
                        name="Брик · бег с велосипеда" if ru else "Brick · run off the bike",
                        workout_dsl=brick_run_dsl,
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=6),
                        sport="running",
                        name="Длительный бег LT1" if ru else "Long LT1 run",
                        workout_dsl=run_long_dsl,
                    ),
                ]
            )
        else:
            # Half Ironman 70.3: 2 swims, 2 bikes, 3 runs (7 sessions/week, incl. Sat brick)
            swim_m = _round5(35 * scale, 25)
            bike_mid = _round5(55 * scale, 35)
            bike_long = _round5(95 * scale, 50)
            run_mid = _round5(40 * scale, 25)
            brick_run_m = _round5(20 * scale, 15)
            run_long = _round5(60 * scale, 35)

            items.extend(
                [
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=0),
                        sport="swimming",
                        name="Плавание: база и техника" if ru else "Swim: aerobic & technique",
                        workout_dsl=f"{swim_m}m Z2",
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=1),
                        sport="cycling",
                        name="Велосипед: темп / база" if ru else "Bike: steady endurance",
                        workout_dsl=(
                            "5m Z1\n5m Z2\n2x (15m Z3 / 5m Z2)\n10m Z1"
                            if not (is_deload or is_taper)
                            else f"{bike_mid}m Z2"
                        ),
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=2),
                        sport="running",
                        name="Бег: аэробная база" if ru else "Run: aerobic base",
                        workout_dsl=f"{run_mid}m Z2",
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=3),
                        sport="swimming",
                        name="Плавание: отрезки CSS" if ru else "Swim: CSS cruise intervals",
                        workout_dsl=f"{_round5(swim_m * 0.95, 25)}m Z2",
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=5),
                        sport="cycling",
                        name="Брик · длительный велозаезд" if ru else "Brick · long endurance ride",
                        workout_dsl=f"{bike_long}m Z2",
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=5),
                        sport="running",
                        name="Брик · бег с велосипеда" if ru else "Brick · run off the bike",
                        workout_dsl=(
                            f"10m Z2\n{max(10, brick_run_m - 10)}m Z3"
                            if not (is_deload or is_taper) and brick_run_m >= 20
                            else f"{brick_run_m}m Z2"
                        ),
                    ),
                    PresetWorkoutSpec(
                        scheduled_date=week_start + timedelta(days=6),
                        sport="running",
                        name="Длительный бег" if ru else "Long aerobic run",
                        workout_dsl=f"{run_long}m Z2",
                    ),
                ]
            )

    return items
