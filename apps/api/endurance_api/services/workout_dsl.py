"""Workout DSL: a small, boring parser with threshold-resolved targets.

Supported syntax (one step or repeat per line; ``/`` separates steps inside a
repeat, ``+`` separates targets on one step)::

    - 15m Z2
    - 45m 150-170W
    5x (4m 105% FTP / 2m 55% FTP)
    8x (100m CSS-2s / 20s rest)
    - 30m Pace 4:30/km + HR 150
    - 3x (10m 90% FTP / 5m Z1)

An explicit watt range such as ``150-170W`` is kept as written; a zone such as
``Z2`` resolves from the athlete's FTP/thresholds.  A trailing ``m`` means
minutes, except for a step whose target starts with ``CSS`` (swimming
distance), where ``100m`` means one hundred metres.  Missing thresholds or pace
data leave the affected target or total as ``None``; the parser never
substitutes a fake zero.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Any, Literal, cast

Sport = Literal["running", "cycling", "swimming", "strength"]
StepKind = Literal["time", "rest", "distance", "repeat"]
RunningTargetPref = Literal["auto", "pace", "cp", "hr"]
CyclingTargetPref = Literal["auto", "cp", "ftp", "hr"]
SwimmingTargetPref = Literal["auto", "css", "hr"]
_SPORT_ALIASES = {
    "run": "running",
    "running": "running",
    "bike": "cycling",
    "cycling": "cycling",
    "swim": "swimming",
    "swimming": "swimming",
    "strength": "strength",
}
# Sport-specific zone medians calibrated for cycling power, running pace/CP, swim CSS, and LTHR.
CYCLING_ZONE_FRACTIONS = {"Z1": 0.50, "Z2": 0.70, "Z3": 0.82, "Z4": 0.97, "Z5": 1.12}
RUNNING_ZONE_FRACTIONS = {"Z1": 0.70, "Z2": 0.84, "Z3": 0.92, "Z4": 0.98, "Z5": 1.10}
SWIMMING_ZONE_FRACTIONS = {"Z1": 0.78, "Z2": 0.86, "Z3": 0.92, "Z4": 1.00, "Z5": 1.12}
HR_ZONE_FRACTIONS = {"Z1": 0.75, "Z2": 0.85, "Z3": 0.91, "Z4": 0.98, "Z5": 1.03}
ZONE_FRACTIONS = CYCLING_ZONE_FRACTIONS
_DURATION_RE = re.compile(r"^(\d+(?:\.\d+)?)\s*(s|min|meters|m|h|km)\b\s*(.*)$", re.IGNORECASE)
_REPEAT_RE = re.compile(r"^(\d+)\s*[xх]\s*\((.*)\)$", re.IGNORECASE)
_ZONE_RE = re.compile(r"^Z([1-5])$")
_HR_ZONE_RE = re.compile(r"^HR\s*Z([1-5])$")
_HR_RANGE_RE = re.compile(
    r"^(?:HR\s*(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*BPM)$"
)
_HR_VALUE_RE = re.compile(r"^(?:HR\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*BPM)$")
_POWER_PERCENT_RE = re.compile(r"^(\d+(?:\.\d+)?)%\s*(FTP|CP)$")
_LTHR_PERCENT_RE = re.compile(r"^(\d+(?:\.\d+)?)%\s*LTHR$")
_WATT_UNIT = r"(?:W(?:ATTS)?|ВТ)"
_WATTS_RANGE_RE = re.compile(
    rf"^(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*{_WATT_UNIT}$"
)
_WATTS_RE = re.compile(rf"^(\d+(?:\.\d+)?)\s*{_WATT_UNIT}$")
_PACE_ZONE_RE = re.compile(r"^PACE\s*Z([1-5])$")
_PACE_RANGE_RE = re.compile(
    r"^(?:PACE\s+)?(\d+):([0-5]\d)\s*[-–—]\s*(\d+):([0-5]\d)\s*/\s*(KM|100M)$"
)
_PACE_RE = re.compile(r"^(?:PACE\s+)?(\d+):([0-5]\d)\s*/\s*(KM|100M)$")
_CSS_RE = re.compile(r"^CSS(?:\s*([+-])\s*(\d+)\s*S?)?$")


class WorkoutDslError(ValueError):
    """Invalid DSL text or a reasonable export was impossible."""


@dataclass(frozen=True)
class TargetPreferences:
    running: RunningTargetPref = "auto"
    cycling: CyclingTargetPref = "auto"
    swimming: SwimmingTargetPref = "auto"


def normalize_target_preferences(raw: Any) -> TargetPreferences:
    if isinstance(raw, TargetPreferences):
        return raw
    data = raw if isinstance(raw, dict) else {}
    running_val = data.get("running")
    cycling_val = data.get("cycling")
    swimming_val = data.get("swimming")
    running: RunningTargetPref = (
        running_val if running_val in ("auto", "pace", "cp", "hr") else "auto"
    )
    cycling: CyclingTargetPref = (
        cycling_val if cycling_val in ("auto", "cp", "ftp", "hr") else "auto"
    )
    swimming: SwimmingTargetPref = (
        swimming_val if swimming_val in ("auto", "css", "hr") else "auto"
    )
    return TargetPreferences(running=running, cycling=cycling, swimming=swimming)


@dataclass(frozen=True)
class Thresholds:
    ftp_watts: float | None = None
    threshold_hr_bpm: float | None = None
    max_hr_bpm: float | None = None
    running_threshold_hr_bpm: float | None = None
    running_max_hr_bpm: float | None = None
    cycling_threshold_hr_bpm: float | None = None
    cycling_max_hr_bpm: float | None = None
    swimming_threshold_hr_bpm: float | None = None
    swimming_max_hr_bpm: float | None = None
    css_mps: float | None = None
    threshold_pace_sec_km: float | None = None
    running_cp_watts: float | None = None
    cycling_cp_watts: float | None = None
    tte_sec: float | None = None
    weight_kg: float | None = None
    target_preferences: TargetPreferences = field(default_factory=TargetPreferences)

    def threshold_hr_for(self, sport: Sport) -> float | None:
        if sport == "running" and self.running_threshold_hr_bpm is not None:
            return self.running_threshold_hr_bpm
        if sport == "cycling" and self.cycling_threshold_hr_bpm is not None:
            return self.cycling_threshold_hr_bpm
        if sport == "swimming" and self.swimming_threshold_hr_bpm is not None:
            return self.swimming_threshold_hr_bpm
        return self.threshold_hr_bpm

    def max_hr_for(self, sport: Sport) -> float | None:
        if sport == "running" and self.running_max_hr_bpm is not None:
            return self.running_max_hr_bpm
        if sport == "cycling" and self.cycling_max_hr_bpm is not None:
            return self.cycling_max_hr_bpm
        if sport == "swimming" and self.swimming_max_hr_bpm is not None:
            return self.swimming_max_hr_bpm
        return self.max_hr_bpm


@dataclass(frozen=True)
class ResolvedTarget:
    zone: str | None = None
    power_watts: float | None = None
    power_range_watts: tuple[float, float] | None = None
    power_fraction_ftp: float | None = None
    pace_sec_km: float | None = None
    pace_range_sec_km: tuple[float, float] | None = None
    pace_sec_100m: float | None = None
    pace_range_sec_100m: tuple[float, float] | None = None
    pace_zone: str | None = None
    hr_bpm: float | None = None
    hr_range_bpm: tuple[float, float] | None = None
    hr_zone: str | None = None
    css_offset_sec: int | None = None
    power_fraction_cp: float | None = None

    def has_channel(self) -> bool:
        return any(
            value is not None
            for value in (
                self.power_watts,
                self.power_range_watts,
                self.power_fraction_ftp,
                self.power_fraction_cp,
                self.pace_sec_km,
                self.pace_range_sec_km,
                self.pace_sec_100m,
                self.pace_range_sec_100m,
                self.pace_zone,
                self.hr_bpm,
                self.hr_range_bpm,
                self.hr_zone,
            )
        )


@dataclass(frozen=True)
class WorkoutStep:
    kind: StepKind
    seconds: int | None = None
    meters: int | None = None
    count: int | None = None
    steps: tuple[WorkoutStep, ...] = ()
    target: ResolvedTarget = field(default_factory=ResolvedTarget)
    label: str = ""


@dataclass(frozen=True)
class ParsedWorkout:
    sport: Sport
    steps: tuple[WorkoutStep, ...]
    duration_sec: int | None
    distance_m: float | None
    raw: str

    @property
    def primary(self) -> ResolvedTarget:
        return _first_work_target(self.steps)


def _normalize_sport(sport: str) -> Sport:
    try:
        return cast(Sport, _SPORT_ALIASES[sport.lower()])
    except KeyError as exc:
        raise WorkoutDslError("unsupported sport") from exc


def _split_top_level(text: str, delimiter: str) -> list[str]:
    parts: list[str] = []
    depth = 0
    current: list[str] = []
    for character in text:
        if character == "(":
            depth += 1
        elif character == ")":
            depth -= 1
            if depth < 0:
                raise WorkoutDslError("unbalanced parentheses")
        if character == delimiter and depth == 0:
            parts.append("".join(current).strip())
            current = []
            continue
        current.append(character)
    if depth != 0:
        raise WorkoutDslError("unbalanced parentheses")
    parts.append("".join(current).strip())
    if any(not part for part in parts):
        raise WorkoutDslError("empty step")
    return parts



def _split_steps(text: str) -> list[str]:
    """Split top-level steps on ``/`` without cutting a ``4:30/km`` pace."""
    parts: list[str] = []
    depth = 0
    start = 0
    for index, character in enumerate(text):
        if character == "(":
            depth += 1
        elif character == ")":
            depth -= 1
            if depth < 0:
                raise WorkoutDslError("unbalanced parentheses")
        elif character == "/" and depth == 0:
            following = text[index + 1 :].lstrip()
            if re.match(r"100m\b", following, re.I) and re.search(
                r"\d+:\d{2}\s*$", text[start:index]
            ):
                continue  # The slash belongs to a swimming pace, e.g. 1:45/100m.
            if following[:1].isdigit():
                parts.append(text[start:index].strip())
                start = index + 1
    if depth != 0:
        raise WorkoutDslError("unbalanced parentheses")
    parts.append(text[start:].strip())
    if any(not part for part in parts):
        raise WorkoutDslError("empty step")
    return parts

def _minutes_or_seconds(amount: float, unit: str) -> int:
    unit = unit.lower()
    if unit == "s":
        return int(round(amount))
    if unit in ("m", "min"):
        return int(round(amount * 60))
    if unit == "h":
        return int(round(amount * 3600))
    raise WorkoutDslError("invalid duration unit")


def _pace_from_target(
    meters: int, target: ResolvedTarget
) -> int | None:
    if target.pace_sec_100m is not None:
        return int(round(meters / 100.0 * target.pace_sec_100m))
    if target.pace_sec_km is not None:
        return int(round(meters / 1000.0 * target.pace_sec_km))
    return None


def _distance_from_target(
    seconds: int, target: ResolvedTarget
) -> float | None:
    if target.pace_sec_100m is not None and target.pace_sec_100m > 0:
        return seconds / target.pace_sec_100m * 100.0
    if target.pace_sec_km is not None and target.pace_sec_km > 0:
        return seconds / target.pace_sec_km * 1000.0
    return None


def _resolve_targets(
    text: str, sport: Sport, thresholds: Thresholds
) -> ResolvedTarget:
    zone: str | None = None
    power_watts: float | None = None
    power_range_watts: tuple[float, float] | None = None
    power_fraction: float | None = None
    cp_fraction: float | None = None
    pace_sec_km: float | None = None
    pace_range_sec_km: tuple[float, float] | None = None
    pace_sec_100m: float | None = None
    pace_range_sec_100m: tuple[float, float] | None = None
    pace_zone: str | None = None
    hr_bpm: float | None = None
    hr_range_bpm: tuple[float, float] | None = None
    hr_zone: str | None = None
    css_offset: int | None = None
    explicit_channels = False

    stripped = text.strip()
    if stripped.lower() == "open":
        return ResolvedTarget()
    # ``CSS+2s``/``CSS-2s`` is one target, not a ``+``-joined pair of targets.
    raw_tokens = (
        [stripped]
        if _CSS_RE.match(stripped.upper())
        else _split_top_level(text, "+")
    )
    css_target = False
    for raw_token in raw_tokens:
        token = raw_token.strip().upper()
        if not token:
            raise WorkoutDslError("empty target")
        match = _ZONE_RE.match(token)
        if match:
            zone = "Z" + match.group(1)
            continue
        match = _HR_ZONE_RE.match(token)
        if match:
            hr_zone = "Z" + match.group(1)
            explicit_channels = True
            continue
        match = _HR_RANGE_RE.match(token)
        if match:
            low = float(match.group(1) or match.group(3))
            high = float(match.group(2) or match.group(4))
            if (
                not (math.isfinite(low) and math.isfinite(high))
                or low <= 0
                or high < low
            ):
                raise WorkoutDslError("invalid heart rate range")
            if high == low:
                hr_bpm = low
                hr_range_bpm = None
            else:
                hr_bpm = (low + high) / 2.0
                hr_range_bpm = (low, high)
            explicit_channels = True
            continue
        match = _HR_VALUE_RE.match(token)
        if match:
            hr_bpm = float(match.group(1) or match.group(2))
            hr_range_bpm = None
            explicit_channels = True
            continue
        match = _POWER_PERCENT_RE.match(token)
        if match:
            fraction = float(match.group(1)) / 100.0
            if not math.isfinite(fraction):
                raise WorkoutDslError("invalid power percentage")
            if match.group(2) == "CP":
                if sport not in ("running", "cycling") or power_fraction is not None:
                    raise WorkoutDslError("invalid critical power target")
                cp_fraction = fraction
            else:
                if cp_fraction is not None:
                    raise WorkoutDslError("choose one power basis")
                power_fraction = fraction
            explicit_channels = True
            continue
        match = _LTHR_PERCENT_RE.match(token)
        if match:
            lthr = thresholds.threshold_hr_for(sport)
            if lthr is not None:
                hr_bpm = lthr * float(match.group(1)) / 100.0
            explicit_channels = True
            continue
        match = _WATTS_RANGE_RE.match(token)
        if match:
            low = float(match.group(1))
            high = float(match.group(2))
            if (
                not (math.isfinite(low) and math.isfinite(high))
                or low <= 0
                or high < low
            ):
                raise WorkoutDslError("invalid power range")
            if high == low:
                power_watts = low
                power_range_watts = None
            else:
                power_watts = (low + high) / 2.0
                power_range_watts = (low, high)
            explicit_channels = True
            continue
        match = _WATTS_RE.match(token)
        if match:
            power_watts = float(match.group(1))
            continue
        match = _PACE_ZONE_RE.match(token)
        if match:
            pace_zone = "Z" + match.group(1)
            explicit_channels = True
            continue
        match = _PACE_RANGE_RE.match(token)
        if match:
            p1 = float(int(match.group(1)) * 60 + int(match.group(2)))
            p2 = float(int(match.group(3)) * 60 + int(match.group(4)))
            if p1 <= 0 or p2 <= 0:
                raise WorkoutDslError("pace must be positive")
            low, high = (p1, p2) if p1 <= p2 else (p2, p1)
            mid = (low + high) / 2.0
            if match.group(5) == "100M":
                if sport != "swimming":
                    raise WorkoutDslError("pace per 100 m requires swimming")
                pace_sec_100m = mid
                pace_range_sec_100m = None if high == low else (low, high)
            else:
                pace_sec_km = mid
                pace_range_sec_km = None if high == low else (low, high)
            explicit_channels = True
            continue
        match = _PACE_RE.match(token)
        if match:
            pace = float(int(match.group(1)) * 60 + int(match.group(2)))
            if match.group(3) == "100M":
                if sport != "swimming":
                    raise WorkoutDslError("pace per 100 m requires swimming")
                pace_sec_100m = pace
                pace_range_sec_100m = None
            else:
                pace_sec_km = pace
                pace_range_sec_km = None
            if pace <= 0:
                raise WorkoutDslError("pace must be positive")
            explicit_channels = True
            continue
        match = _CSS_RE.match(token)
        if match:
            sign, seconds = match.groups()
            if seconds is not None:
                css_offset = int(seconds) * (-1 if sign == "-" else 1)
            css_target = True
            explicit_channels = True
            continue
        raise WorkoutDslError("unknown target")

    if power_fraction is not None and thresholds.ftp_watts is not None:
        power_watts = thresholds.ftp_watts * power_fraction
    if cp_fraction is not None:
        cp = thresholds.running_cp_watts if sport == "running" else thresholds.cycling_cp_watts
        power_watts = None if cp is None else cp * cp_fraction
    sport_hr = thresholds.threshold_hr_for(sport)
    if hr_zone is not None and sport_hr is not None:
        hr_bpm = sport_hr * HR_ZONE_FRACTIONS[hr_zone]
    if pace_zone is not None:
        if sport == "running" and thresholds.threshold_pace_sec_km is not None:
            pace_sec_km = thresholds.threshold_pace_sec_km / RUNNING_ZONE_FRACTIONS[pace_zone]
        elif sport == "swimming" and thresholds.css_mps is not None and thresholds.css_mps > 0:
            pace_sec_100m = 100.0 / thresholds.css_mps / SWIMMING_ZONE_FRACTIONS[pace_zone]
    if css_target:
        if thresholds.css_mps is not None and thresholds.css_mps > 0:
            pace_sec_100m = 100.0 / thresholds.css_mps + (css_offset or 0)
    elif zone is not None and not explicit_channels:
        prefs = thresholds.target_preferences
        if sport == "cycling":
            bike_frac = CYCLING_ZONE_FRACTIONS[zone]
            order = (
                ("ftp", "cp", "hr")
                if prefs.cycling == "ftp"
                else ("hr", "cp", "ftp")
                if prefs.cycling == "hr"
                else ("cp", "ftp", "hr")
            )
            for channel in order:
                if channel == "cp" and thresholds.cycling_cp_watts is not None:
                    power_watts = thresholds.cycling_cp_watts * bike_frac
                    cp_fraction = bike_frac
                    break
                if channel == "ftp" and thresholds.ftp_watts is not None:
                    power_watts = thresholds.ftp_watts * bike_frac
                    power_fraction = bike_frac
                    break
                if channel == "hr" and sport_hr is not None:
                    hr_bpm = sport_hr * HR_ZONE_FRACTIONS[zone]
                    break
        elif sport == "running":
            run_frac = RUNNING_ZONE_FRACTIONS[zone]
            order = (
                ("cp", "pace", "hr")
                if prefs.running == "cp"
                else ("hr", "pace", "cp")
                if prefs.running == "hr"
                else ("pace", "cp", "hr")
            )
            for channel in order:
                if channel == "pace" and thresholds.threshold_pace_sec_km is not None:
                    pace_sec_km = thresholds.threshold_pace_sec_km / run_frac
                    break
                if channel == "cp" and thresholds.running_cp_watts is not None:
                    power_watts = thresholds.running_cp_watts * run_frac
                    cp_fraction = run_frac
                    break
                if channel == "hr" and sport_hr is not None:
                    hr_bpm = sport_hr * HR_ZONE_FRACTIONS[zone]
                    break
        elif sport == "swimming":
            swim_frac = SWIMMING_ZONE_FRACTIONS[zone]
            order = ("hr", "css") if prefs.swimming == "hr" else ("css", "hr")
            for channel in order:
                if channel == "css" and thresholds.css_mps is not None and thresholds.css_mps > 0:
                    pace_sec_100m = 100.0 / thresholds.css_mps / swim_frac
                    break
                if channel == "hr" and sport_hr is not None:
                    hr_bpm = sport_hr * HR_ZONE_FRACTIONS[zone]
                    break
        elif sport_hr is not None:
            hr_bpm = sport_hr * HR_ZONE_FRACTIONS[zone]
    return ResolvedTarget(
        zone=zone,
        power_watts=power_watts,
        power_range_watts=power_range_watts,
        power_fraction_ftp=power_fraction,
        power_fraction_cp=cp_fraction,
        pace_sec_km=pace_sec_km,
        pace_range_sec_km=pace_range_sec_km,
        pace_sec_100m=pace_sec_100m,
        pace_range_sec_100m=pace_range_sec_100m,
        pace_zone=pace_zone,
        hr_bpm=hr_bpm,
        hr_range_bpm=hr_range_bpm,
        hr_zone=hr_zone,
        css_offset_sec=css_offset,
    )


def _parse_step(segment: str, sport: Sport, thresholds: Thresholds) -> WorkoutStep:
    text = segment.strip()
    if not text:
        raise WorkoutDslError("empty step")
    match = _DURATION_RE.match(text)
    if match is None:
        raise WorkoutDslError("step needs a duration or distance")
    amount = float(match.group(1))
    unit = match.group(2).lower()
    target_text = match.group(3).strip()
    if not target_text:
        raise WorkoutDslError("step needs a target")
    if target_text.lower() == "rest":
        return WorkoutStep(
            kind="rest", seconds=_minutes_or_seconds(amount, unit), label=text
        )
    is_distance = unit in ("km", "meters") or (
        unit == "m" and (target_text.upper().startswith("CSS") or
                         (sport == "swimming" and re.search(r"/\s*100m\b", target_text, re.I)))
    )
    if is_distance:
        meters = int(round(amount * 1000)) if unit == "km" else int(round(amount))
        target = _resolve_targets(target_text, sport, thresholds)
        return WorkoutStep(
            kind="distance",
            meters=meters,
            seconds=_pace_from_target(meters, target),
            target=target,
            label=text,
        )
    seconds = _minutes_or_seconds(amount, unit)
    target = _resolve_targets(target_text, sport, thresholds)
    meters = _distance_from_target(seconds, target)
    return WorkoutStep(
        kind="time",
        seconds=seconds,
        meters=None if meters is None else int(round(meters)),
        target=target,
        label=text,
    )


def _parse_sequence(
    text: str, sport: Sport, thresholds: Thresholds
) -> list[WorkoutStep]:
    stripped = text.strip()
    match = _REPEAT_RE.match(stripped)
    if match:
        count = int(match.group(1))
        if count < 1:
            raise WorkoutDslError("repeat count must be positive")
        inner = match.group(2).strip()
        children = tuple(
            step
            for segment in _split_steps(inner)
            for step in _parse_sequence(segment, sport, thresholds)
        )
        if not children:
            raise WorkoutDslError("repeat needs steps")
        return [
            WorkoutStep(
                kind="repeat",
                count=count,
                steps=children,
                target=children[0].target,
                label=stripped,
            )
        ]
    segments = _split_steps(text)
    if len(segments) > 1:
        return [
            step
            for segment in segments
            for step in _parse_sequence(segment, sport, thresholds)
        ]
    return [_parse_step(segments[0], sport, thresholds)]


def _step_duration(step: WorkoutStep) -> int | None:
    if step.kind == "repeat":
        child = _steps_duration(step.steps)
        return None if child is None else child * (step.count or 0)
    return step.seconds


def _steps_duration(steps: tuple[WorkoutStep, ...]) -> int | None:
    total = 0
    for step in steps:
        value = _step_duration(step)
        if value is None:
            return None
        total += value
    return total


def _step_distance(step: WorkoutStep) -> float | None:
    if step.kind == "repeat":
        child = _steps_distance(step.steps)
        return None if child is None else child * (step.count or 0)
    if step.kind == "rest":
        return 0.0
    return None if step.meters is None else float(step.meters)


def _steps_distance(steps: tuple[WorkoutStep, ...]) -> float | None:
    total = 0.0
    for step in steps:
        value = _step_distance(step)
        if value is None:
            return None
        total += value
    return total


def _first_work_target(steps: tuple[WorkoutStep, ...]) -> ResolvedTarget:
    for step in steps:
        if step.kind == "repeat":
            nested = _first_work_target(step.steps)
            if nested.has_channel():
                return nested
        elif step.kind != "rest" and step.target.has_channel():
            return step.target
    return ResolvedTarget()


def parse_workout(
    dsl: str,
    sport: str,
    thresholds: Thresholds | None = None,
    *,
    name: str | None = None,
) -> ParsedWorkout:
    """Parse DSL for one workout; unknown text raises ``WorkoutDslError``."""
    normalized = _normalize_sport(sport)
    resolved_thresholds = thresholds or Thresholds()
    lines = [
        line.strip().lstrip("-").strip()
        for line in dsl.replace("\r\n", "\n").split("\n")
        if line.strip()
    ]
    if not lines:
        raise WorkoutDslError("workout is empty")
    steps: list[WorkoutStep] = []
    for line in lines:
        steps.extend(_parse_sequence(line, normalized, resolved_thresholds))
    if not steps:
        raise WorkoutDslError("workout is empty")
    return ParsedWorkout(
        sport=normalized,
        steps=tuple(steps),
        duration_sec=_steps_duration(tuple(steps)),
        distance_m=_steps_distance(tuple(steps)),
        raw=dsl if name is None else name,
    )


def has_nested_repeats(steps: tuple[WorkoutStep, ...]) -> bool:
    for step in steps:
        if step.kind == "repeat":
            if any(child.kind == "repeat" for child in step.steps):
                return True
            if has_nested_repeats(step.steps):
                return True
    return False


def has_swim_rest(steps: tuple[WorkoutStep, ...]) -> bool:
    for step in steps:
        if step.kind == "rest":
            return True
        if step.kind == "repeat" and has_swim_rest(step.steps):
            return True
    return False


def _target_cue(target: ResolvedTarget) -> str | None:
    """ASCII cue for FIT step notes so pace/HR/power intent is never dropped."""
    parts: list[str] = []
    percentage = None
    if target.power_fraction_cp is not None:
        percentage = f"{target.power_fraction_cp * 100:g}% CP"
    elif target.power_fraction_ftp is not None:
        percentage = f"{target.power_fraction_ftp * 100:g}% FTP"
    if target.power_range_watts is not None:
        low, high = target.power_range_watts
        parts.append(f"Power {round(low)}-{round(high)}W")
    elif target.power_watts is not None:
        watts = f"Power {round(target.power_watts)}W"
        parts.append(f"{watts} ({percentage})" if percentage else watts)
    elif percentage:
        parts.append(f"Power {percentage}")
    if target.pace_range_sec_km is not None:
        m1, s1 = divmod(int(round(target.pace_range_sec_km[0])), 60)
        m2, s2 = divmod(int(round(target.pace_range_sec_km[1])), 60)
        parts.append(f"Pace {m1}:{s1:02d}-{m2}:{s2:02d}/km")
    elif target.pace_sec_km is not None and target.pace_sec_km > 0:
        minutes, seconds = divmod(int(round(target.pace_sec_km)), 60)
        parts.append(f"Pace {minutes}:{seconds:02d}/km")
    if target.pace_range_sec_100m is not None:
        m1, s1 = divmod(int(round(target.pace_range_sec_100m[0])), 60)
        m2, s2 = divmod(int(round(target.pace_range_sec_100m[1])), 60)
        parts.append(f"Pace {m1}:{s1:02d}-{m2}:{s2:02d}/100m")
    elif target.pace_sec_100m is not None and target.pace_sec_100m > 0:
        minutes, seconds = divmod(int(round(target.pace_sec_100m)), 60)
        parts.append(f"Pace {minutes}:{seconds:02d}/100m")
    elif (
        target.pace_zone is not None
        and target.pace_sec_km is None
        and target.pace_range_sec_km is None
    ):
        parts.append(f"Pace {target.pace_zone}")
    if target.hr_range_bpm is not None:
        low, high = target.hr_range_bpm
        parts.append(f"HR {int(round(low))}-{int(round(high))} bpm")
    elif target.hr_bpm is not None:
        parts.append(f"HR {int(round(target.hr_bpm))} bpm")
    elif target.hr_zone is not None:
        parts.append(f"HR {target.hr_zone}")
    return "; ".join(parts) or None


def to_core_steps(steps: tuple[WorkoutStep, ...]) -> list[dict[str, Any]]:
    """Convert to the ``endurance_core`` ``WorkoutStep`` union (plain dicts)."""
    payload: list[dict[str, Any]] = []
    for step in steps:
        if step.kind == "repeat":
            payload.append(
                {
                    "kind": "repeat",
                    "count": step.count or 1,
                    "steps": to_core_steps(step.steps),
                }
            )
        elif step.kind == "distance":
            item: dict[str, Any] = {"kind": "distance", "meters": step.meters or 0}
            if step.target.css_offset_sec is not None:
                item["target"] = {"css_offset_sec": step.target.css_offset_sec}
            cue = _target_cue(step.target)
            if cue is not None:
                item["notes"] = cue
            payload.append(item)
        elif step.kind == "rest":
            payload.append({"kind": "rest", "seconds": step.seconds or 0})
        else:
            item = {"kind": "time", "seconds": step.seconds or 0}
            if step.target.power_range_watts is not None:
                low, high = step.target.power_range_watts
                low_watts = min(65535, max(0, int(round(low))))
                high_watts = min(65535, max(low_watts, int(round(high))))
                item["power_watts"] = low_watts
                item["power_watts_high"] = high_watts
            elif step.target.power_watts is not None and step.target.power_watts >= 0:
                item["power_watts"] = min(65535, int(round(step.target.power_watts)))
            cue = _target_cue(step.target)
            if cue is not None:
                item["notes"] = cue
            payload.append(item)
    return payload


def _flatten_steps(steps: tuple[WorkoutStep, ...]) -> list[WorkoutStep]:
    flattened: list[WorkoutStep] = []
    for step in steps:
        if step.kind == "repeat":
            sequence = _flatten_steps(step.steps)
            for _ in range(step.count or 1):
                flattened.extend(sequence)
        else:
            flattened.append(step)
    return flattened


def power_steps(
    parsed: ParsedWorkout, ftp_watts: float | None, *, require_watts: bool = False,
) -> list[dict[str, Any]]:
    """Flatten repeats in order to ``PowerStep`` dicts for ZWO/ERG/MRC; rest is 0%."""
    payload: list[dict[str, Any]] = []
    for step in _flatten_steps(parsed.steps):
        seconds = _step_duration(step)
        if seconds is None:
            raise WorkoutDslError("step without duration cannot be exported")
        if step.kind == "rest":
            fraction = 0.0
        else:
            fraction = None if require_watts else step.target.power_fraction_ftp
            if (
                fraction is None
                and step.target.power_watts is not None
                and ftp_watts is not None
            ):
                fraction = step.target.power_watts / ftp_watts
            if fraction is None:
                raise WorkoutDslError("power target is required for this export")
        payload.append({"duration_sec": seconds, "fraction_ftp": fraction})
    return payload


def parser_version() -> str:
    """Stable marker for stored DSL interpretation."""
    return "dsl-v1"
