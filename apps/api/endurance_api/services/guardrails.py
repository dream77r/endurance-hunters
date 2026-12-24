"""Deterministic guardrails for plan authoring and weekly load jumps.

The rules are deliberately explicit and locale-independent (codes), with ``ru``
and ``en`` messages for the API.  A beginner (less than one year of structured
training) may not auto-generate Norwegian double-threshold or block plans.  A
weekly load jump above 12% requires an explicit override and a non-empty reason.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from endurance_api.services.methodology_catalog import (
    BEGINNER_EXPERIENCE,
    Experience,
    IntensityDistribution,
    LocalizedText,
    SeasonStructure,
)

WEEKLY_LOAD_JUMP_LIMIT = 0.12


@dataclass(frozen=True)
class Violation:
    code: str
    message: LocalizedText

    def for_locale(self, locale: Literal["ru", "en"]) -> dict[str, str]:
        return {"code": self.code, "message": self.message.for_locale(locale)}


def _violation(code: str, ru: str, en: str) -> Violation:
    return Violation(code=code, message=LocalizedText(ru, en))


def authoring_violations(
    experience: Experience,
    season_structure: SeasonStructure,
    intensity_distribution: IntensityDistribution,
) -> list[Violation]:
    """Blocked combinations for automatic generation (manual coach work stays out)."""
    if experience != BEGINNER_EXPERIENCE:
        return []
    violations: list[Violation] = []
    if intensity_distribution == "norwegian_threshold":
        violations.append(
            _violation(
                "norwegian_threshold_requires_experience",
                "Норвежский двойной порог недоступен для автогенерации новичку "
                "(стаж меньше года).",
                "Norwegian double threshold is unavailable for automatic "
                "generation for a beginner (less than one year).",
            )
        )
    if season_structure == "block":
        violations.append(
            _violation(
                "block_periodization_requires_experience",
                "Блоковая периодизация недоступна для автогенерации новичку "
                "(стаж меньше года).",
                "Block periodization is unavailable for automatic generation for "
                "a beginner (less than one year).",
            )
        )
    return violations


def weekly_load_violation(
    previous_week_minutes: float | None,
    current_week_minutes: float | None,
    *,
    override: bool = False,
    override_reason: str | None = None,
) -> Violation | None:
    """Compare whole planned weeks; a missing baseline never invents a jump."""
    if (
        previous_week_minutes is None
        or current_week_minutes is None
        or previous_week_minutes <= 0
    ):
        return None
    if current_week_minutes <= previous_week_minutes * (1.0 + WEEKLY_LOAD_JUMP_LIMIT):
        return None
    reason = "" if override_reason is None else override_reason.strip()
    if override and reason:
        return None
    if override:
        return _violation(
            "override_reason_required",
            "Для превышения недельной нагрузки нужна явная причина.",
            "An explicit reason is required to exceed the weekly load jump.",
        )
    percent = (current_week_minutes / previous_week_minutes - 1.0) * 100.0
    return _violation(
        "weekly_load_jump_over_12_percent",
        f"Недельная нагрузка растёт на {percent:.0f}% (> 12%). Нужен явный override "
        "с причиной.",
        f"Weekly load rises by {percent:.0f}% (> 12%). An explicit override with a "
        "reason is required.",
    )
