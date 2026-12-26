"""Curated bilingual workout template catalog backed by canonical Workout DSL.

Templates live in code alongside ``methodology_catalog`` so they work offline,
need no database migrations or seed drift, and are verified as a unit against
the DSL parser, Garmin Connect exporter, and Rust FIT encoder.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal, TypedDict

from endurance_api.services import workout_dsl

Locale = Literal["ru", "en"]
Experience = Literal["beginner_lt_1y", "amateur_1_3y", "experienced_5y_plus"]
TemplateCategory = Literal[
    "recovery", "endurance", "tempo", "threshold", "vo2", "sprint", "test"
]


class WorkoutTemplatePayload(TypedDict):
    slug: str
    sport: workout_dsl.Sport
    category: TemplateCategory
    min_level: Experience
    title: str
    summary: str
    dsl: str
    duration_sec: int | None
    distance_m: float | None
    science_ids: list[str]
    threshold_hint: list[str]


@dataclass(frozen=True)
class LocalizedText:
    ru: str
    en: str

    def for_locale(self, locale: Locale) -> str:
        return self.ru if locale == "ru" else self.en


@dataclass(frozen=True)
class WorkoutTemplate:
    slug: str
    sport: workout_dsl.Sport
    category: TemplateCategory
    min_level: Experience
    title: LocalizedText
    summary: LocalizedText
    dsl: str
    science_ids: tuple[str, ...] = ()
    threshold_hint: tuple[str, ...] = ()


WORKOUT_TEMPLATES: tuple[WorkoutTemplate, ...] = (
    # --- Running (18) --------------------------------------------------------
    WorkoutTemplate(
        slug="easy_run",
        sport="running",
        category="endurance",
        min_level="beginner_lt_1y",
        title=LocalizedText("Лёгкий бег", "Easy run"),
        summary=LocalizedText(
            "Спокойная аэробная пробежка в разговорном темпе для базы и восстановления.",
            "Calm aerobic run at conversational effort to build base and recover.",
        ),
        dsl="30m Z2",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="recovery_jog",
        sport="running",
        category="recovery",
        min_level="beginner_lt_1y",
        title=LocalizedText("Восстановительная пробежка", "Recovery jog"),
        summary=LocalizedText(
            "Очень лёгкий бег на низком пульсе на следующий день после тяжёлой работы.",
            "Very easy low-effort jog the day after a hard session.",
        ),
        dsl="25m Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="run_return_easy",
        sport="running",
        category="recovery",
        min_level="beginner_lt_1y",
        title=LocalizedText("Возвращение после перерыва", "Return-to-run easy"),
        summary=LocalizedText(
            "Мягкое чередование лёгкого бега и трусцы после паузы, отпуска или простуды.",
            "Gentle easy-jog alternation to rebuild rhythm after time off or illness.",
        ),
        dsl="5m Z1\n4x (4m Z2 / 2m Z1)\n5m Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="run_easy_45",
        sport="running",
        category="endurance",
        min_level="beginner_lt_1y",
        title=LocalizedText("Аэробный бег 45′", "Aerobic run 45′"),
        summary=LocalizedText(
            "Ровная 45-минутная пробежка в комфортной зоне Z2 для укрепления базы.",
            "Steady 45-minute Z2 run to build aerobic consistency.",
        ),
        dsl="45m Z2",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="run_fartlek_10x1",
        sport="running",
        category="tempo",
        min_level="beginner_lt_1y",
        title=LocalizedText("Лёгкий фартлек 10×1′", "Light fartlek 10×1′"),
        summary=LocalizedText(
            "Десять коротких минутных ускорений в темповой зоне через лёгкую трусцу.",
            "Ten playful 1-minute tempo pickups separated by easy jogging.",
        ),
        dsl="10m Z1\n10x (1m Z3 / 1m Z1)\n10m Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="strides_6x20",
        sport="running",
        category="sprint",
        min_level="beginner_lt_1y",
        title=LocalizedText("Лёгкий бег + ускорения 6×20″", "Easy run + 6×20″ strides"),
        summary=LocalizedText(
            "Аэробная пробежка и 6 коротких плавных ускорений для техники и лёгкости шага.",
            "Easy aerobic run finished with six relaxed strides for running economy.",
        ),
        dsl="30m Z2\n6x (20s Z5 / 60s Z1)\n5m Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="run_race_opener",
        sport="running",
        category="sprint",
        min_level="beginner_lt_1y",
        title=LocalizedText("Предстартовая разминка", "Pre-race opener"),
        summary=LocalizedText(
            "Короткая лёгкая пробежка с 4 ускорениями за день до старта — бодрит без усталости.",
            "Short easy jog with four crisp strides the day before a race to stay sharp.",
        ),
        dsl="15m Z2\n4x (20s Z5 / 60s Z1)\n5m Z1",
        science_ids=("mujika_taper",),
    ),
    WorkoutTemplate(
        slug="long_run",
        sport="running",
        category="endurance",
        min_level="beginner_lt_1y",
        title=LocalizedText("Длительный бег", "Long run"),
        summary=LocalizedText(
            "Ключевая аэробная тренировка недели в ровном контролируемом усилии.",
            "Key weekly aerobic run at a steady, controlled effort.",
        ),
        dsl="65m Z2",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="easy_90",
        sport="running",
        category="endurance",
        min_level="amateur_1_3y",
        title=LocalizedText("Длинная база 90′", "Long aerobic base 90′"),
        summary=LocalizedText(
            "Полуторачасовой ровный бег для развития выносливости и устойчивости на дистанции.",
            "Ninety-minute steady aerobic run for endurance and durability.",
        ),
        dsl="90m Z2",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="run_progression",
        sport="running",
        category="tempo",
        min_level="amateur_1_3y",
        title=LocalizedText("Прогрессивный бег", "Progression run"),
        summary=LocalizedText(
            "Плавное ускорение от лёгкого темпа до темпового и короткого порогового финиша.",
            "Smooth build from easy running through tempo to a controlled threshold finish.",
        ),
        dsl="15m Z2\n15m Z3\n10m Z4\n5m Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="run_tempo_2x15",
        sport="running",
        category="tempo",
        min_level="amateur_1_3y",
        title=LocalizedText("Темповый бег 2×15′", "Tempo run 2×15′"),
        summary=LocalizedText(
            "Два ровных темповых отрезка ниже порога для экономичности на полумарафоне.",
            "Two steady tempo efforts below threshold for half-marathon economy.",
        ),
        dsl="10m Z1\n2x (15m Z3 / 3m Z1)\n10m Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="run_threshold_6x5",
        sport="running",
        category="threshold",
        min_level="amateur_1_3y",
        title=LocalizedText("Пороговый бег 6×5′", "Threshold cruise 6×5′"),
        summary=LocalizedText(
            "Шесть управляемых пороговых отрезков по 5 минут с короткой паузой трусцой.",
            "Six controlled 5-minute threshold reps with short jog recoveries.",
        ),
        dsl="12m Z2\n6x (5m Z4 / 90s Z1)\n8m Z1",
        science_ids=("norwegian_threshold", "seiler_polarized"),
    ),
    WorkoutTemplate(
        slug="run_threshold_4x8",
        sport="running",
        category="threshold",
        min_level="amateur_1_3y",
        title=LocalizedText("Пороговый бег 4×8′", "Threshold run 4×8′"),
        summary=LocalizedText(
            "Классические пороговые отрезки с коротким восстановлением для роста ПАНО.",
            "Classic cruise intervals with short jog recovery to raise lactate threshold.",
        ),
        dsl="12m Z2\n4x (8m Z4 / 2m Z1)\n8m Z1",
        science_ids=("norwegian_threshold", "seiler_polarized"),
    ),
    WorkoutTemplate(
        slug="hill_sprints_8x20",
        sport="running",
        category="sprint",
        min_level="amateur_1_3y",
        title=LocalizedText("Ускорения в гору 8×20″", "Hill sprints 8×20″"),
        summary=LocalizedText(
            "Короткие мощные ускорения в подъём с полным шаговым восстановлением для силы ног.",
            "Short powerful uphill reps with full recovery for running strength and form.",
        ),
        dsl="15m Z2\n8x (20s Z5 / 90s Z1)\n10m Z1",
        science_ids=("concurrent_strength",),
    ),
    WorkoutTemplate(
        slug="run_vo2_5x3",
        sport="running",
        category="vo2",
        min_level="experienced_5y_plus",
        title=LocalizedText("Бег VO2max 5×3′", "Running VO2max 5×3′"),
        summary=LocalizedText(
            "Высокоинтенсивные отрезки по 3 минуты для развития МПК и скоростной силы.",
            "High-intensity 3-minute intervals to lift VO2max and top-end speed.",
        ),
        dsl="15m Z2\n5x (3m Z5 / 3m Z1)\n10m Z1",
        science_ids=("seiler_polarized", "issurin_block"),
    ),
    WorkoutTemplate(
        slug="run_vo2_30_15",
        sport="running",
        category="vo2",
        min_level="experienced_5y_plus",
        title=LocalizedText("Бег 30″/15″ (2 серии)", "Running 30″/15″ (2 sets)"),
        summary=LocalizedText(
            "Короткие интервалы с неполным отдыхом — много времени рядом с МПК без закисления.",
            "Short micro-intervals to accumulate high time near VO2max with controlled strain.",
        ),
        dsl="15m Z2\n12x (30s Z5 / 15s Z1)\n5m Z1\n12x (30s Z5 / 15s Z1)\n10m Z1",
        science_ids=("seiler_polarized", "issurin_block"),
    ),
    WorkoutTemplate(
        slug="run_test_30",
        sport="running",
        category="test",
        min_level="amateur_1_3y",
        title=LocalizedText("Тест бегового порога 30′", "30′ running threshold test"),
        summary=LocalizedText(
            "30 мин ровного бега: средний темп = пороговый, "
            "пульс за последние 20′ = беговой ПАНО.",
            "30 min even maximal run: average pace = threshold pace, "
            "avg HR of final 20′ = running LTHR.",
        ),
        dsl="15m Z1\n30m open\n10m Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="run_test_5k",
        sport="running",
        category="test",
        min_level="amateur_1_3y",
        title=LocalizedText("Контрольный забег 5 км", "5 km time trial"),
        summary=LocalizedText(
            "5 км в ровном максимуме после разминки: удобный ориентир текущей формы и зон.",
            "Even maximal 5 km effort after warm-up to benchmark current race fitness and zones.",
        ),
        dsl="15m Z1\n5km open\n10m Z1",
        science_ids=("seiler_polarized",),
    ),
    # --- Cycling (17) --------------------------------------------------------
    WorkoutTemplate(
        slug="steady_ride",
        sport="cycling",
        category="endurance",
        min_level="beginner_lt_1y",
        title=LocalizedText("Ровная велотренировка", "Steady ride"),
        summary=LocalizedText(
            "Базовая аэробная езда в комфортном усилии для развития выносливости.",
            "Foundational aerobic endurance ride at a steady, comfortable effort.",
        ),
        dsl="50m Z2",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="bike_recovery",
        sport="cycling",
        category="recovery",
        min_level="beginner_lt_1y",
        title=LocalizedText("Восстановительное вращение", "Recovery spin"),
        summary=LocalizedText(
            "Лёгкое кручение педалей без нагрузки, чтобы снять усталость в ногах.",
            "Easy, pressure-free spinning to flush tired legs.",
        ),
        dsl="35m Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="bike_endurance_75",
        sport="cycling",
        category="endurance",
        min_level="beginner_lt_1y",
        title=LocalizedText("Велобаза 75′", "Endurance ride 75′"),
        summary=LocalizedText(
            "Ровная 75-минутная тренировка в Z2 — шаг от коротких поездок к длинному объёму.",
            "Steady 75-minute Z2 ride bridging short sessions and long endurance volume.",
        ),
        dsl="75m Z2",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="bike_race_opener",
        sport="cycling",
        category="sprint",
        min_level="beginner_lt_1y",
        title=LocalizedText("Вело-разминка перед стартом", "Pre-race cycling opener"),
        summary=LocalizedText(
            "Лёгкая поездка с парой коротких включений за день до гонки или теста.",
            "Easy spin with brief threshold and sprint activations the day before a race or test.",
        ),
        dsl="15m Z2\n3x (1m Z4 / 2m Z1)\n3x (15s Z5 / 2m Z1)\n10m Z1",
        science_ids=("mujika_taper",),
    ),
    WorkoutTemplate(
        slug="steady_120",
        sport="cycling",
        category="endurance",
        min_level="amateur_1_3y",
        title=LocalizedText("Длинная велобаза 2 ч", "Long endurance ride 2h"),
        summary=LocalizedText(
            "Два часа ровного аэробного объёма для жирового обмена и устойчивости на дистанции.",
            "Two hours of steady aerobic volume for durability and fat oxidation.",
        ),
        dsl="120m Z2",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="sweet_spot_3x15",
        sport="cycling",
        category="tempo",
        min_level="amateur_1_3y",
        title=LocalizedText("Sweet Spot 3×15′", "Sweet Spot 3×15′"),
        summary=LocalizedText(
            "Три отрезка чуть ниже порога — эффективный рост аэробной мощности "
            "при умеренной усталости.",
            "Three sustained sub-threshold intervals for time-efficient aerobic power.",
        ),
        dsl="12m Z1\n3x (15m Z3 / 4m Z1)\n8m Z1",
        science_ids=("seiler_polarized",),
        threshold_hint=("cycling_cp_watts", "ftp_watts"),
    ),
    WorkoutTemplate(
        slug="bike_sweet_spot_2x20",
        sport="cycling",
        category="tempo",
        min_level="amateur_1_3y",
        title=LocalizedText("Sweet Spot 2×20′", "Sweet Spot 2×20′"),
        summary=LocalizedText(
            "Два 20-минутных отрезка в верхней Z3 для устойчивости мощности на длинной дистанции.",
            "Two 20-minute upper-Z3 efforts for sustained aerobic power.",
        ),
        dsl="12m Z1\n2x (20m Z3 / 5m Z1)\n8m Z1",
        science_ids=("seiler_polarized",),
        threshold_hint=("cycling_cp_watts", "ftp_watts"),
    ),
    WorkoutTemplate(
        slug="tempo_2x20",
        sport="cycling",
        category="tempo",
        min_level="amateur_1_3y",
        title=LocalizedText("Темпо 2×20′", "Tempo 2×20′"),
        summary=LocalizedText(
            "Два длинных ровных отрезка в Z3 для мышечной выносливости и ровного педалирования.",
            "Two long Z3 efforts for muscular endurance and steady pacing.",
        ),
        dsl="10m Z1\n2x (20m Z3 / 5m Z1)\n10m Z1",
        science_ids=("seiler_polarized",),
        threshold_hint=("cycling_cp_watts", "ftp_watts"),
    ),
    WorkoutTemplate(
        slug="bike_threshold_3x10",
        sport="cycling",
        category="threshold",
        min_level="amateur_1_3y",
        title=LocalizedText("Велопорог 3×10′", "Cycling threshold 3×10′"),
        summary=LocalizedText(
            "Три ровных 10-минутных отрезка на пороге — классика для роста FTP и CP.",
            "Three steady 10-minute threshold efforts to build FTP and CP.",
        ),
        dsl="12m Z1\n3x (10m Z4 / 5m Z1)\n8m Z1",
        science_ids=("seiler_polarized",),
        threshold_hint=("cycling_cp_watts", "ftp_watts"),
    ),
    WorkoutTemplate(
        slug="threshold_4x8",
        sport="cycling",
        category="threshold",
        min_level="amateur_1_3y",
        title=LocalizedText("Велопорог 4×8′", "Cycling threshold 4×8′"),
        summary=LocalizedText(
            "Четыре 8-минутных пороговых отрезка для повышения FTP/CP и устойчивости на подъёмах.",
            "Four 8-minute threshold efforts to build FTP/CP and climbing stamina.",
        ),
        dsl="12m Z1\n4x (8m Z4 / 4m Z1)\n8m Z1",
        science_ids=("norwegian_threshold", "seiler_polarized"),
        threshold_hint=("cycling_cp_watts", "ftp_watts"),
    ),
    WorkoutTemplate(
        slug="low_cadence_5x5",
        sport="cycling",
        category="tempo",
        min_level="amateur_1_3y",
        title=LocalizedText("Силовое педалирование 5×5′", "Low-cadence torque 5×5′"),
        summary=LocalizedText(
            "Пять темповых отрезков на тяжёлой передаче (55–65 об/мин) "
            "для силовой выносливости ног.",
            "Five tempo efforts in a big gear (55–65 rpm) to build cycling-specific torque.",
        ),
        dsl="12m Z1\n5x (5m Z3 / 3m Z1)\n8m Z1",
        science_ids=("concurrent_strength",),
        threshold_hint=("cycling_cp_watts", "ftp_watts"),
    ),
    WorkoutTemplate(
        slug="bike_over_unders",
        sport="cycling",
        category="threshold",
        min_level="experienced_5y_plus",
        title=LocalizedText("Овер-андеры 3×9′", "Over-unders 3×9′"),
        summary=LocalizedText(
            "Чередование работы на пороге и чуть ниже него для быстрой утилизации лактата.",
            "Alternating threshold surges and tempo floats to train lactate clearance.",
        ),
        dsl="12m Z1\n3x (3m Z4 / 2m Z3 / 3m Z4 / 1m Z3 / 5m Z1)\n8m Z1",
        science_ids=("issurin_block",),
        threshold_hint=("cycling_cp_watts", "ftp_watts"),
    ),
    WorkoutTemplate(
        slug="bike_vo2_5x3",
        sport="cycling",
        category="vo2",
        min_level="experienced_5y_plus",
        title=LocalizedText("Вело VO2max 5×3′", "Cycling VO2max 5×3′"),
        summary=LocalizedText(
            "Пять тяжёлых 3-минутных отрезков выше порога для роста потолка аэробной мощности.",
            "Five demanding 3-minute efforts above threshold to raise aerobic ceiling.",
        ),
        dsl="15m Z1\n5x (3m Z5 / 3m Z1)\n10m Z1",
        science_ids=("seiler_polarized", "issurin_block"),
        threshold_hint=("cycling_cp_watts", "ftp_watts"),
    ),
    WorkoutTemplate(
        slug="bike_vo2_30_15",
        sport="cycling",
        category="vo2",
        min_level="experienced_5y_plus",
        title=LocalizedText("Вело 30″/15″ (2 серии)", "Cycling 30″/15″ (2 sets)"),
        summary=LocalizedText(
            "Две серии коротких интервалов 30″ работы / 15″ лёгко для мощного стимула VO2max.",
            "Two sets of 30″ on / 15″ easy micro-intervals for a strong VO2max stimulus.",
        ),
        dsl="15m Z1\n10x (30s Z5 / 15s Z1)\n5m Z1\n10x (30s Z5 / 15s Z1)\n10m Z1",
        science_ids=("issurin_block", "seiler_polarized"),
        threshold_hint=("cycling_cp_watts", "ftp_watts"),
    ),
    WorkoutTemplate(
        slug="bike_sprint_starts",
        sport="cycling",
        category="sprint",
        min_level="experienced_5y_plus",
        title=LocalizedText("Спринтерские ускорения 8×15″", "Sprint bursts 8×15″"),
        summary=LocalizedText(
            "Восемь коротких взрывных ускорений с полным восстановлением для пиковой мощности.",
            "Eight short explosive surges with full easy spinning for neuromuscular power.",
        ),
        dsl="15m Z2\n8x (15s Z5 / 3m Z1)\n10m Z1",
        science_ids=("concurrent_strength",),
    ),
    WorkoutTemplate(
        slug="bike_test_ftp20",
        sport="cycling",
        category="test",
        min_level="amateur_1_3y",
        title=LocalizedText("FTP-тест 20′", "20′ FTP test"),
        summary=LocalizedText(
            "20 мин ровного максимума: FTP = средние ватты × 0,95; "
            "средний пульс = ориентир вело-ПАНО.",
            "20 min even maximal effort: FTP = avg watts × 0.95; "
            "avg HR estimates cycling LTHR.",
        ),
        dsl="15m Z2\n5m Z4\n10m Z1\n20m open\n10m Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="bike_test_cp_3_12",
        sport="cycling",
        category="test",
        min_level="experienced_5y_plus",
        title=LocalizedText("CP-тест 3′ + 12′", "CP field test 3′ + 12′"),
        summary=LocalizedText(
            "Два ровных максимума 3′ и 12′ с паузой 30′: CP = (12 × P12 − 3 × P3) / 9.",
            "Two maximal efforts (3′ and 12′) separated by 30′ easy: CP = (12 × P12 − 3 × P3) / 9.",
        ),
        dsl="15m Z2\n3m open\n30m Z1\n12m open\n10m Z1",
        science_ids=("issurin_block",),
    ),
    # --- Swimming (9) --------------------------------------------------------
    WorkoutTemplate(
        slug="swim_easy",
        sport="swimming",
        category="endurance",
        min_level="beginner_lt_1y",
        title=LocalizedText("Спокойное плавание", "Easy aerobic swim"),
        summary=LocalizedText(
            "Ровная аэробная тренировка в бассейне с короткими паузами на технику дыхания.",
            "Steady aerobic pool session with short rests to keep stroke form relaxed.",
        ),
        dsl="200meters Z1\n6x (100meters Z2 / 20s rest)\n200meters Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="swim_technique",
        sport="swimming",
        category="recovery",
        min_level="beginner_lt_1y",
        title=LocalizedText("Техника и скольжение", "Technique & drills"),
        summary=LocalizedText(
            "Короткие отрезки по 50 и 100 м для контроля гребка, положения тела и выдоха.",
            "Short 50 m and 100 m repeats focused on catch, balance, and breathing.",
        ),
        dsl=(
            "200meters Z1\n"
            "8x (50meters Z1 / 20s rest)\n"
            "4x (100meters Z2 / 20s rest)\n"
            "100meters Z1"
        ),
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="swim_endurance_1200",
        sport="swimming",
        category="endurance",
        min_level="beginner_lt_1y",
        title=LocalizedText("Аэробное плавание 1200 м", "Aerobic swim 1200 m"),
        summary=LocalizedText(
            "Четыре спокойных отрезка по 200 м в ровном ритме без спешки и потери техники.",
            "Four steady 200 m aerobic repeats focused on smooth pacing and stroke length.",
        ),
        dsl="200meters Z1\n4x (200meters Z2 / 25s rest)\n200meters Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="swim_open_water_tempo",
        sport="swimming",
        category="endurance",
        min_level="amateur_1_3y",
        title=LocalizedText("Ритм открытой воды 3×400 м", "Open-water rhythm 3×400 m"),
        summary=LocalizedText(
            "Три длинных ровных отрезка по 400 м для устойчивости темпа на длинной дистанции.",
            "Three sustained 400 m swims to build continuous pacing for triathlon and open water.",
        ),
        dsl="200meters Z1\n3x (400meters Z2 / 30s rest)\n200meters Z1",
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="swim_pyramid",
        sport="swimming",
        category="tempo",
        min_level="amateur_1_3y",
        title=LocalizedText("Темповая пирамида в бассейне", "Pool tempo pyramid"),
        summary=LocalizedText(
            "Пирамида 100–200–300–200–100 м в ровной зоне Z3 для чувства темпа и концентрации.",
            "100–200–300–200–100 m Z3 pyramid to practice even pacing and focus.",
        ),
        dsl=(
            "200meters Z1\n"
            "100meters Z3\n20s rest\n"
            "200meters Z3\n25s rest\n"
            "300meters Z3\n30s rest\n"
            "200meters Z3\n25s rest\n"
            "100meters Z3\n"
            "200meters Z1"
        ),
        science_ids=("seiler_polarized",),
    ),
    WorkoutTemplate(
        slug="swim_css_8x100",
        sport="swimming",
        category="threshold",
        min_level="amateur_1_3y",
        title=LocalizedText("Плавание: серия 8×100 м CSS", "Swim: 8×100 m CSS set"),
        summary=LocalizedText(
            "Классическая пороговая серия чуть быстрее CSS с коротким отдыхом 20 сек.",
            "Classic threshold swim set just faster than CSS with 20 s rest.",
        ),
        dsl="200meters Z1\n8x (100m CSS-2s / 20s rest)\n200meters Z1",
        science_ids=("seiler_polarized",),
        threshold_hint=("css_mps",),
    ),
    WorkoutTemplate(
        slug="swim_css_4x200",
        sport="swimming",
        category="threshold",
        min_level="experienced_5y_plus",
        title=LocalizedText("Плавание: порог 4×200 м CSS", "Swim: 4×200 m CSS threshold"),
        summary=LocalizedText(
            "Длинные пороговые отрезки по 200 м для удержания темпа на открытой воде и триатлоне.",
            "Sustained 200 m CSS repeats to hold race pace in triathlon and open water.",
        ),
        dsl="300meters Z1\n4x (200m CSS / 25s rest)\n200meters Z1",
        science_ids=("seiler_polarized", "issurin_block"),
        threshold_hint=("css_mps",),
    ),
    WorkoutTemplate(
        slug="swim_speed_12x50",
        sport="swimming",
        category="vo2",
        min_level="experienced_5y_plus",
        title=LocalizedText("Скоростные 12×50 м", "Speed repeats 12×50 m"),
        summary=LocalizedText(
            "Двенадцать быстрых полтинников с достаточным отдыхом для скорости и мощности гребка.",
            "Twelve fast 50 m repeats with full recovery to build stroke power and speed.",
        ),
        dsl="300meters Z1\n12x (50meters Z5 / 25s rest)\n200meters Z1",
        science_ids=("seiler_polarized", "issurin_block"),
    ),
    WorkoutTemplate(
        slug="swim_test_css",
        sport="swimming",
        category="test",
        min_level="amateur_1_3y",
        title=LocalizedText("CSS-тест 400 м + 200 м", "CSS test 400 m + 200 m"),
        summary=LocalizedText(
            "400 м и 200 м на ровный максимум с отдыхом 5′: CSS = 200 / (t400 − t200) м/с.",
            "400 m and 200 m even maximal swims with 5′ rest: CSS = 200 / (t400 − t200) m/s.",
        ),
        dsl="300meters Z1\n400meters open\n5m rest\n200meters open\n200meters Z1",
        science_ids=("seiler_polarized",),
    ),
)

_TEMPLATES_BY_SLUG: dict[str, WorkoutTemplate] = {
    item.slug: item for item in WORKOUT_TEMPLATES
}


def get_template(slug: str) -> WorkoutTemplate | None:
    return _TEMPLATES_BY_SLUG.get(slug)


def template_catalog(
    locale: Locale, *, sport: workout_dsl.Sport | None = None
) -> list[WorkoutTemplatePayload]:
    items: list[WorkoutTemplatePayload] = []
    for item in WORKOUT_TEMPLATES:
        if sport is not None and item.sport != sport:
            continue
        parsed = workout_dsl.parse_workout(item.dsl, item.sport)
        items.append(
            {
                "slug": item.slug,
                "sport": item.sport,
                "category": item.category,
                "min_level": item.min_level,
                "title": item.title.for_locale(locale),
                "summary": item.summary.for_locale(locale),
                "dsl": item.dsl,
                "duration_sec": parsed.duration_sec,
                "distance_m": parsed.distance_m,
                "science_ids": list(item.science_ids),
                "threshold_hint": list(item.threshold_hint),
            }
        )
    return items
