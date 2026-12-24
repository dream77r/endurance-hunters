"""Watch compatibility matrix checked before any workout export.

Warnings are explicit and locale-aware.  A ``warning`` still allows export after
an acknowledgement; an ``error`` blocks it.  Wahoo does not combine pace and
heart-rate targets in one step, which is the case this matrix exists for.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from endurance_api.services.methodology_catalog import LocalizedText
from endurance_api.services.workout_dsl import (
    ParsedWorkout,
    WorkoutStep,
    has_nested_repeats,
    has_swim_rest,
)

Device = Literal["garmin", "wahoo", "coros", "suunto", "apple_watch"]
Severity = Literal["warning", "error"]
DEVICES: tuple[Device, ...] = ("garmin", "wahoo", "coros", "suunto", "apple_watch")


class UnknownDeviceError(ValueError):
    """The requested watch is outside the supported matrix."""


@dataclass(frozen=True)
class Warning:
    code: str
    severity: Severity
    message: LocalizedText
    step_label: str | None = None


@dataclass(frozen=True)
class CompatibilityReport:
    device: Device
    compatible: bool
    warnings: tuple[Warning, ...]

    def for_locale(self, locale: Literal["ru", "en"]) -> dict[str, object]:
        return {
            "device": self.device,
            "compatible": self.compatible,
            "warnings": [
                {
                    "code": warning.code,
                    "severity": warning.severity,
                    "message": warning.message.for_locale(locale),
                    "step": warning.step_label,
                }
                for warning in self.warnings
            ],
        }


def _warn(
    code: str, severity: Severity, ru: str, en: str, step_label: str | None = None
) -> Warning:
    return Warning(code, severity, LocalizedText(ru, en), step_label)


def _is_dual_target(step: WorkoutStep) -> bool:
    target = step.target
    has_pace = target.pace_sec_km is not None or target.pace_sec_100m is not None
    has_power = any(v is not None for v in (
        target.power_watts, target.power_fraction_ftp, target.power_fraction_cp,
    ))
    has_hr = target.hr_bpm is not None or target.hr_zone is not None
    return sum((has_pace, has_power, has_hr)) >= 2


def _iter_leaves(steps: tuple[WorkoutStep, ...]):
    for step in steps:
        if step.kind == "repeat":
            yield from _iter_leaves(step.steps)
        else:
            yield step


def check_workout(parsed: ParsedWorkout, device: str) -> CompatibilityReport:
    """Check a parsed workout against one device; deterministic and stateless."""
    if device not in DEVICES:
        raise UnknownDeviceError("unknown device")
    warnings: list[Warning] = []
    leaves = tuple(_iter_leaves(parsed.steps))

    dual = next(
        (step for step in leaves if step.kind != "rest" and _is_dual_target(step)),
        None,
    )
    nested = has_nested_repeats(parsed.steps)
    swim_rest = parsed.sport == "swimming" and has_swim_rest(parsed.steps)

    if device == "wahoo":
        if dual is not None:
            warnings.append(
                _warn(
                    "wahoo_dual_target",
                    "warning",
                    "Wahoo не объединяет Pace/Power и HR в одном шаге: цель будет "
                    "упрощена до одного канала.",
                    "Wahoo does not combine Pace/Power and HR in one step: the target "
                    "will be reduced to a single channel.",
                    dual.label,
                )
            )
        if nested:
            warnings.append(
                _warn(
                    "wahoo_nested_repeats",
                    "error",
                    "Wahoo не поддерживает вложенные повторы; разверните структуру.",
                    "Wahoo does not support nested repeats; flatten the structure.",
                )
            )
        if swim_rest:
            warnings.append(
                _warn(
                    "wahoo_swim_rest",
                    "error",
                    "Wahoo не поддерживает отдых внутри плавательной тренировки.",
                    "Wahoo does not support rest steps inside a swim workout.",
                )
            )
    elif device == "coros":
        if nested:
            warnings.append(
                _warn(
                    "coros_nested_repeats",
                    "error",
                    "COROS не поддерживает вложенные повторы.",
                    "COROS does not support nested repeats.",
                )
            )
        if dual is not None:
            warnings.append(
                _warn(
                    "coros_dual_target",
                    "warning",
                    "COROS сохранит только одну цель шага Pace/HR.",
                    "COROS keeps only one Pace/HR target per step.",
                    dual.label,
                )
            )
    elif device == "suunto":
        if swim_rest:
            warnings.append(
                _warn(
                    "suunto_swim_rest",
                    "warning",
                    "Suunto может пропустить отдых в плавании.",
                    "Suunto may skip rest steps in swimming.",
                )
            )
    elif device == "apple_watch":
        if nested:
            warnings.append(
                _warn(
                    "apple_watch_nested_repeats",
                    "error",
                    "Apple Watch не импортирует вложенные повторы из файла.",
                    "Apple Watch does not import nested repeats from a file.",
                )
            )
        if any(step.target.power_watts is not None for step in leaves):
            warnings.append(
                _warn(
                    "apple_watch_power_target",
                    "warning",
                    "Apple Watch покажет мощность как заметку, а не как цель.",
                    "Apple Watch shows power as a note rather than a target.",
                )
            )

    return CompatibilityReport(
        device=device,
        compatible=not any(warning.severity == "error" for warning in warnings),
        warnings=tuple(warnings),
    )
