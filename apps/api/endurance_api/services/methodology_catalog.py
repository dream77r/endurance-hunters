"""Public methodology catalog: three independent axes, navigator, science, collections.

Nothing here reads personal data or the database.  ``ru`` and ``en`` are the two
first-day interface locales; every user-visible string exists in both.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from endurance_api.services.workout_templates import (
    WORKOUT_TEMPLATES as WORKOUT_TEMPLATES,
)
from endurance_api.services.workout_templates import (
    WorkoutTemplate as WorkoutTemplate,
)
from endurance_api.services.workout_templates import (
    get_template as get_template,
)
from endurance_api.services.workout_templates import (
    template_catalog as template_catalog,
)

Locale = Literal["ru", "en"]
Experience = Literal["beginner_lt_1y", "amateur_1_3y", "experienced_5y_plus"]
Goal = Literal["endurance", "speed", "strength_power"]
SeasonStructure = Literal["linear", "block", "reverse", "pyramid"]
IntensityDistribution = Literal[
    "polarized_80_20", "pyramidal", "sweet_spot", "norwegian_threshold"
]
WorkoutFocus = Literal["endurance", "speed", "strength_power"]

EXPERIENCE_LEVELS: tuple[Experience, ...] = (
    "beginner_lt_1y",
    "amateur_1_3y",
    "experienced_5y_plus",
)
GOALS: tuple[Goal, ...] = ("endurance", "speed", "strength_power")
SEASON_STRUCTURES: tuple[SeasonStructure, ...] = (
    "linear",
    "block",
    "reverse",
    "pyramid",
)
INTENSITY_DISTRIBUTIONS: tuple[IntensityDistribution, ...] = (
    "polarized_80_20",
    "pyramidal",
    "sweet_spot",
    "norwegian_threshold",
)
WORKOUT_FOCI: tuple[WorkoutFocus, ...] = ("endurance", "speed", "strength_power")
BEGINNER_EXPERIENCE: Experience = "beginner_lt_1y"


@dataclass(frozen=True)
class LocalizedText:
    ru: str
    en: str

    def for_locale(self, locale: Locale) -> str:
        return self.ru if locale == "ru" else self.en


@dataclass(frozen=True)
class AxisOption:
    code: str
    title: LocalizedText
    description: LocalizedText
    caution: LocalizedText | None = None


@dataclass(frozen=True)
class ScienceCard:
    id: str
    title: LocalizedText
    summary: LocalizedText
    evidence_level: Literal["high", "moderate", "emerging"]
    sources: tuple[str, ...]
    related_axes: tuple[str, ...]


@dataclass(frozen=True)
class TrainingCollection:
    slug: str
    title: LocalizedText
    description: LocalizedText
    workouts: tuple[str, ...]
    related_axes: tuple[str, ...]


@dataclass(frozen=True)
class NavigatorRecommendation:
    experience: Experience
    goal: Goal
    season_structure: SeasonStructure
    intensity_distribution: IntensityDistribution
    workout_focus: WorkoutFocus
    summary: LocalizedText
    cautions: tuple[LocalizedText, ...]
    science_card_ids: tuple[str, ...]
    collection_slugs: tuple[str, ...]


SEASON_AXIS: dict[SeasonStructure, AxisOption] = {
    "linear": AxisOption(
        code="linear",
        title=LocalizedText("Линейная", "Linear"),
        description=LocalizedText(
            "Объём плавно снижается, интенсивность растёт от базы к пику.",
            "Volume falls gradually while intensity rises from base to peak.",
        ),
    ),
    "block": AxisOption(
        code="block",
        title=LocalizedText("Блоковая", "Block"),
        description=LocalizedText(
            "Короткие концентрированные блоки одной направленности с разгрузкой между ними.",
            "Short concentrated blocks of one focus with recovery between them.",
        ),
        caution=LocalizedText(
            "Требует устойчивой базы: новичку автогенерация блокового плана недоступна.",
            "Needs an established base: automatic block plans are unavailable to beginners.",
        ),
    ),
    "reverse": AxisOption(
        code="reverse",
        title=LocalizedText("Обратная", "Reverse"),
        description=LocalizedText(
            "Сначала высокая специфичность, затем восстановление объёма к концу цикла.",
            "Specific intensity first, then volume restoration toward the end of the cycle.",
        ),
    ),
    "pyramid": AxisOption(
        code="pyramid",
        title=LocalizedText("Плавная пирамида", "Smooth pyramid"),
        description=LocalizedText(
            "Постепенное сужение объёма при ступенчатом росте интенсивности.",
            "Gradual volume narrowing with a stepped rise in intensity.",
        ),
    ),
}

INTENSITY_AXIS: dict[IntensityDistribution, AxisOption] = {
    "polarized_80_20": AxisOption(
        code="polarized_80_20",
        title=LocalizedText("Поляризованная 80/20", "Polarized 80/20"),
        description=LocalizedText(
            "Около 80% времени в лёгкой зоне и 20% на высокой интенсивности.",
            "About 80% of time easy and 20% at high intensity.",
        ),
    ),
    "pyramidal": AxisOption(
        code="pyramidal",
        title=LocalizedText("Пирамидальная", "Pyramidal"),
        description=LocalizedText(
            "Больше всего времени в Z1–Z2, меньше в Z3 и совсем немного в Z4–Z5.",
            "Most time in Z1-Z2, less in Z3 and only a little in Z4-Z5.",
        ),
    ),
    "sweet_spot": AxisOption(
        code="sweet_spot",
        title=LocalizedText("Sweet spot", "Sweet spot"),
        description=LocalizedText(
            "Продолжительная работа чуть ниже порога для экономии времени.",
            "Sustained work just below threshold for time-efficient training.",
        ),
    ),
    "norwegian_threshold": AxisOption(
        code="norwegian_threshold",
        title=LocalizedText("Норвежский двойной порог", "Norwegian double threshold"),
        description=LocalizedText(
            "Две пороговые сессии в день с жёстким контролем восстановления.",
            "Two threshold sessions per day with strict recovery control.",
        ),
        caution=LocalizedText(
            "Высокий риск перегрузки: новичку автогенерация недоступна.",
            "High overload risk: unavailable for automatic beginner plans.",
        ),
    ),
}

FOCUS_AXIS: dict[WorkoutFocus, AxisOption] = {
    "endurance": AxisOption(
        code="endurance",
        title=LocalizedText("Выносливость", "Endurance"),
        description=LocalizedText(
            "Аэробная база, длинные ровные работы и экономичность.",
            "Aerobic base, long steady work and economy.",
        ),
    ),
    "speed": AxisOption(
        code="speed",
        title=LocalizedText("Скорость", "Speed"),
        description=LocalizedText(
            "Короткие быстрые отрезки, VO2max и нейромышечная свежесть.",
            "Short fast reps, VO2max and neuromuscular freshness.",
        ),
    ),
    "strength_power": AxisOption(
        code="strength_power",
        title=LocalizedText("Сила и мощность", "Strength and power"),
        description=LocalizedText(
            "Силовая работа и низкокаденсные усилия вместе с базой.",
            "Strength work and low-cadence efforts alongside the base.",
        ),
    ),
}

SCIENCE_CARDS: tuple[ScienceCard, ...] = (
    ScienceCard(
        id="seiler_polarized",
        title=LocalizedText(
            "Поляризованное распределение интенсивности",
            "Polarized intensity distribution",
        ),
        summary=LocalizedText(
            "Обзор элитных выносливостных программ: большая часть объёма лёгкая, "
            "высокая интенсивность дозируется небольшими порциями.",
            "Review of elite endurance programmes: most volume is easy and high "
            "intensity is dosed in small portions.",
        ),
        evidence_level="high",
        sources=(
            "https://pubmed.ncbi.nlm.nih.gov/20861519/",
            "https://pubmed.ncbi.nlm.nih.gov/24550842/",
        ),
        related_axes=("polarized_80_20", "linear"),
    ),
    ScienceCard(
        id="issurin_block",
        title=LocalizedText("Блоковая периодизация", "Block periodization"),
        summary=LocalizedText(
            "Концентрированные блоки позволяют удерживать одну направленность, "
            "но требуют достаточной базы и разгрузки.",
            "Concentrated blocks keep one focus but require an established base and "
            "planned unloading.",
        ),
        evidence_level="moderate",
        sources=("https://pubmed.ncbi.nlm.nih.gov/20199119/",),
        related_axes=("block", "pyramidal"),
    ),
    ScienceCard(
        id="norwegian_threshold",
        title=LocalizedText(
            "Норвежская пороговая школа",
            "Norwegian threshold school",
        ),
        summary=LocalizedText(
            "Частые контролируемые пороговые сессии у элиты; перенос на новичков "
            "не подтверждён и требует наблюдения тренера.",
            "Frequent controlled threshold sessions in elite sport; transfer to "
            "beginners is unproven and needs coach supervision.",
        ),
        evidence_level="emerging",
        sources=("https://pubmed.ncbi.nlm.nih.gov/36900796/",),
        related_axes=("norwegian_threshold", "block"),
    ),
    ScienceCard(
        id="mujika_taper",
        title=LocalizedText("Подводка к старту", "Tapering"),
        summary=LocalizedText(
            "Снижение объёма при сохранении интенсивности обычно улучшает "
            "результат на целевом старте.",
            "Reducing volume while keeping intensity usually improves performance "
            "at the target race.",
        ),
        evidence_level="high",
        sources=("https://pubmed.ncbi.nlm.nih.gov/12840640/",),
        related_axes=("pyramid", "linear"),
    ),
    ScienceCard(
        id="concurrent_strength",
        title=LocalizedText(
            "Сила и выносливость вместе",
            "Strength alongside endurance",
        ),
        summary=LocalizedText(
            "Силовая работа не обязана мешать аэробной, если объём и частота "
            "спланированы; выигрыш в экономичности реален.",
            "Strength work need not harm aerobic development when volume and "
            "frequency are planned; economy gains are real.",
        ),
        evidence_level="moderate",
        sources=(
            "https://pubmed.ncbi.nlm.nih.gov/23914932/",
            "https://pubmed.ncbi.nlm.nih.gov/24532151/",
        ),
        related_axes=("strength_power", "sweet_spot"),
    ),
)

COLLECTIONS: tuple[TrainingCollection, ...] = (
    TrainingCollection(
        slug="base_builder",
        title=LocalizedText("Строим базу", "Base builder"),
        description=LocalizedText(
            "Ровные аэробные работы и одна короткая стимуляция в неделю.",
            "Steady aerobic sessions plus one short stimulus per week.",
        ),
        workouts=("easy_90", "steady_120", "strides_6x20"),
        related_axes=("endurance", "polarized_80_20", "linear"),
    ),
    TrainingCollection(
        slug="threshold_lab",
        title=LocalizedText("Пороговая лаборатория", "Threshold lab"),
        description=LocalizedText(
            "Дозированные пороговые отрезки с полным восстановлением.",
            "Dosed threshold reps with full recovery.",
        ),
        workouts=("threshold_4x8", "sweet_spot_3x15", "tempo_2x20"),
        related_axes=("sweet_spot", "pyramidal"),
    ),
    TrainingCollection(
        slug="strength_for_endurance",
        title=LocalizedText("Сила для выносливости", "Strength for endurance"),
        description=LocalizedText(
            "Низкокаденсные усилия и базовая силовая работа без потери аэробности.",
            "Low-cadence efforts and basic strength without losing aerobic fitness.",
        ),
        workouts=("low_cadence_5x5", "hill_sprints_8x20"),
        related_axes=("strength_power", "endurance"),
    ),
    TrainingCollection(
        slug="advanced_multiblock",
        title=LocalizedText("Продвинутый объём и блоки", "Advanced volume & blocks"),
        description=LocalizedText(
            "Длинные многоблочные сессии для опытных: разминка, серия ускорений и длинные блоки.",
            "Long multi-block sessions for experienced athletes: warm-up, openers and long blocks.",
        ),
        workouts=(
            "bike_lt1_ons_180",
            "bike_torque_tempo_150",
            "bike_durability_210",
            "bike_long_base_240",
            "run_long_ons_blocks_120",
            "run_long_fast_finish_150",
            "swim_long_lt1_pwr_3000",
        ),
        related_axes=("block", "pyramidal", "endurance"),
    ),
    TrainingCollection(
        slug="triathlon_bricks",
        title=LocalizedText("Брики для триатлона", "Triathlon bricks"),
        description=LocalizedText(
            "Парные тренировки велосипед + бег сразу после: добавляются на один день одним кликом.",
            "Paired bike-to-run sessions scheduled together on the same day in one click.",
        ),
        workouts=("brick_703_tempo", "brick_race_sim", "brick_im_long"),
        related_axes=("endurance", "pyramidal", "block"),
    ),
)

NAVIGATOR: dict[tuple[Experience, Goal], NavigatorRecommendation] = {
    ("beginner_lt_1y", "endurance"): NavigatorRecommendation(
        experience="beginner_lt_1y",
        goal="endurance",
        season_structure="linear",
        intensity_distribution="polarized_80_20",
        workout_focus="endurance",
        summary=LocalizedText(
            "Первые месяцы — регулярность и лёгкий объём: линейный рост, "
            "поляризованное распределение и фокус на выносливости.",
            "The first months are about consistency and easy volume: linear "
            "progression, polarized distribution and an endurance focus.",
        ),
        cautions=(
            LocalizedText(
                "Блоковая периодизация и норвежский порог недоступны для автогенерации.",
                "Block periodization and Norwegian threshold are unavailable for "
                "automatic generation.",
            ),
        ),
        science_card_ids=("seiler_polarized", "mujika_taper"),
        collection_slugs=("base_builder",),
    ),
    ("beginner_lt_1y", "speed"): NavigatorRecommendation(
        experience="beginner_lt_1y",
        goal="speed",
        season_structure="linear",
        intensity_distribution="polarized_80_20",
        workout_focus="speed",
        summary=LocalizedText(
            "Скорость строится на базе: короткие быстрые отрезки после "
            "аэробной работы, без пороговых перегрузок.",
            "Speed is built on a base: short fast reps after aerobic work, "
            "without threshold overload.",
        ),
        cautions=(
            LocalizedText(
                "Пороговые блоки и двойной порог подключаются только с тренером.",
                "Threshold blocks and double threshold require a coach.",
            ),
        ),
        science_card_ids=("seiler_polarized",),
        collection_slugs=("base_builder",),
    ),
    ("beginner_lt_1y", "strength_power"): NavigatorRecommendation(
        experience="beginner_lt_1y",
        goal="strength_power",
        season_structure="linear",
        intensity_distribution="polarized_80_20",
        workout_focus="strength_power",
        summary=LocalizedText(
            "Сначала техника и общая сила, затем низкокаденсные усилия на "
            "аэробной базе.",
            "Technique and general strength first, then low-cadence efforts on an "
            "aerobic base.",
        ),
        cautions=(
            LocalizedText(
                "Не добавляйте силовые и пороговые нагрузки в одну неделю без разгрузки.",
                "Do not stack strength and threshold load in one week without unloading.",
            ),
        ),
        science_card_ids=("concurrent_strength",),
        collection_slugs=("strength_for_endurance", "base_builder"),
    ),
    ("amateur_1_3y", "endurance"): NavigatorRecommendation(
        experience="amateur_1_3y",
        goal="endurance",
        season_structure="pyramid",
        intensity_distribution="pyramidal",
        workout_focus="endurance",
        summary=LocalizedText(
            "Пирамидальная структура даёт объём и умеренную пороговую работу "
            "без резких скачков.",
            "A pyramidal structure delivers volume and moderate threshold work "
            "without sharp jumps.",
        ),
        cautions=(),
        science_card_ids=("seiler_polarized", "mujika_taper"),
        collection_slugs=("base_builder", "threshold_lab"),
    ),
    ("amateur_1_3y", "speed"): NavigatorRecommendation(
        experience="amateur_1_3y",
        goal="speed",
        season_structure="block",
        intensity_distribution="polarized_80_20",
        workout_focus="speed",
        summary=LocalizedText(
            "Короткий скоростной блок с поляризованной базой и одной "
            "VO2max-сессией в неделю.",
            "A short speed block with a polarized base and one VO2max session per week.",
        ),
        cautions=(),
        science_card_ids=("seiler_polarized", "issurin_block"),
        collection_slugs=("base_builder",),
    ),
    ("amateur_1_3y", "strength_power"): NavigatorRecommendation(
        experience="amateur_1_3y",
        goal="strength_power",
        season_structure="pyramid",
        intensity_distribution="sweet_spot",
        workout_focus="strength_power",
        summary=LocalizedText(
            "Sweet spot и силовая работа поддерживают мощность, пока база "
            "сохраняет аэробную форму.",
            "Sweet spot and strength work build power while the base preserves "
            "aerobic fitness.",
        ),
        cautions=(),
        science_card_ids=("concurrent_strength", "issurin_block"),
        collection_slugs=("strength_for_endurance", "threshold_lab"),
    ),
    ("experienced_5y_plus", "endurance"): NavigatorRecommendation(
        experience="experienced_5y_plus",
        goal="endurance",
        season_structure="block",
        intensity_distribution="pyramidal",
        workout_focus="endurance",
        summary=LocalizedText(
            "Опытному атлету доступны блоки и точная дозировка порога; "
            "объём держится на пирамидальном распределении.",
            "Experienced athletes can use blocks and precise threshold dosing; "
            "volume stays on a pyramidal distribution.",
        ),
        cautions=(),
        science_card_ids=("issurin_block", "seiler_polarized", "mujika_taper"),
        collection_slugs=("advanced_multiblock", "triathlon_bricks", "threshold_lab"),
    ),
    ("experienced_5y_plus", "speed"): NavigatorRecommendation(
        experience="experienced_5y_plus",
        goal="speed",
        season_structure="reverse",
        intensity_distribution="polarized_80_20",
        workout_focus="speed",
        summary=LocalizedText(
            "Обратная структура концентрирует специфику в начале и "
            "восстанавливает объём к концу цикла.",
            "A reverse structure concentrates specificity early and restores "
            "volume toward the end.",
        ),
        cautions=(),
        science_card_ids=("seiler_polarized", "issurin_block"),
        collection_slugs=("threshold_lab",),
    ),
    ("experienced_5y_plus", "strength_power"): NavigatorRecommendation(
        experience="experienced_5y_plus",
        goal="strength_power",
        season_structure="block",
        intensity_distribution="norwegian_threshold",
        workout_focus="strength_power",
        summary=LocalizedText(
            "Опытному атлету доступен норвежский порог и силовой блок под "
            "контролем восстановления.",
            "Experienced athletes can use Norwegian threshold and a strength block "
            "under recovery control.",
        ),
        cautions=(
            LocalizedText(
                "Двойной порог требует ежедневного контроля сна и HRV.",
                "Double threshold requires daily sleep and HRV monitoring.",
            ),
        ),
        science_card_ids=("norwegian_threshold", "concurrent_strength"),
        collection_slugs=("strength_for_endurance", "threshold_lab"),
    ),
}


def _axis_payload(option: AxisOption, locale: Locale) -> dict[str, object]:
    return {
        "code": option.code,
        "title": option.title.for_locale(locale),
        "description": option.description.for_locale(locale),
        "caution": None if option.caution is None else option.caution.for_locale(locale),
    }


def axis_catalog(locale: Locale) -> dict[str, list[dict[str, object]]]:
    """The three periodization axes, each independent of the other two."""
    return {
        "season_structure": [
            _axis_payload(SEASON_AXIS[code], locale) for code in SEASON_STRUCTURES
        ],
        "intensity_distribution": [
            _axis_payload(INTENSITY_AXIS[code], locale)
            for code in INTENSITY_DISTRIBUTIONS
        ],
        "workout_focus": [_axis_payload(FOCUS_AXIS[code], locale) for code in WORKOUT_FOCI],
    }


def science_catalog(locale: Locale) -> list[dict[str, object]]:
    return [
        {
            "id": card.id,
            "title": card.title.for_locale(locale),
            "summary": card.summary.for_locale(locale),
            "evidence_level": card.evidence_level,
            "sources": list(card.sources),
            "related_axes": list(card.related_axes),
        }
        for card in SCIENCE_CARDS
    ]


def collection_catalog(locale: Locale) -> list[dict[str, object]]:
    return [
        {
            "slug": collection.slug,
            "title": collection.title.for_locale(locale),
            "description": collection.description.for_locale(locale),
            "workouts": list(collection.workouts),
            "related_axes": list(collection.related_axes),
        }
        for collection in COLLECTIONS
    ]


def availability(experience: Experience) -> dict[str, dict[str, bool]]:
    """Which axis options an experience level may use for automatic generation."""
    beginner = experience == BEGINNER_EXPERIENCE
    return {
        "season_structure": {
            code: not (beginner and code == "block") for code in SEASON_STRUCTURES
        },
        "intensity_distribution": {
            code: not (beginner and code == "norwegian_threshold")
            for code in INTENSITY_DISTRIBUTIONS
        },
        "workout_focus": {code: True for code in WORKOUT_FOCI},
    }


def navigator(
    experience: Experience, goal: Goal, locale: Locale
) -> dict[str, object]:
    recommendation = NAVIGATOR[(experience, goal)]
    return {
        "experience": recommendation.experience,
        "goal": recommendation.goal,
        "recommended": {
            "season_structure": recommendation.season_structure,
            "intensity_distribution": recommendation.intensity_distribution,
            "workout_focus": recommendation.workout_focus,
        },
        "summary": recommendation.summary.for_locale(locale),
        "cautions": [text.for_locale(locale) for text in recommendation.cautions],
        "availability": availability(experience),
        "science_cards": [
            {
                "id": card.id,
                "title": card.title.for_locale(locale),
                "evidence_level": card.evidence_level,
                "sources": list(card.sources),
            }
            for card in SCIENCE_CARDS
            if card.id in recommendation.science_card_ids
        ],
        "collections": [
            {
                "slug": collection.slug,
                "title": collection.title.for_locale(locale),
                "description": collection.description.for_locale(locale),
            }
            for collection in COLLECTIONS
            if collection.slug in recommendation.collection_slugs
        ],
    }
