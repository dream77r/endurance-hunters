"""Reviewed evidence only. No network access, inbox discovery or athlete data reads."""

import re
from collections.abc import Iterable
from datetime import date
from functools import cache
from importlib.metadata import distribution
from pathlib import Path
from typing import Annotated, Literal, Self, get_args

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

Locale = Literal["ru", "en"]
Level = Literal["beginner", "intermediate", "advanced", "elite"]
Discipline = Literal["running", "cycling", "swimming", "nordic_ski", "multisport"]
Topic = Literal[
    "polarization",
    "periodization",
    "threshold",
    "taper",
    "strength",
    "nutrition",
    "sleep",
    "hrv",
    "heat",
    "injury",
    "multisport",
    "masters",
    "altitude",
    "hydration",
]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
EXPERIENCE: dict[str, Level] = {
    "beginner_lt_1y": "beginner",
    "amateur_1_3y": "intermediate",
    "experienced_5y_plus": "advanced",
}
SPORTS: dict[str, Discipline] = {
    **{d: d for d in get_args(Discipline)},
    "run": "running",
    "bike": "cycling",
    "swim": "swimming",
    "triathlon": "multisport",
    "cross_country_skiing": "nordic_ski",
}


def first_discipline(sports: Iterable[str]) -> Discipline | None:
    for sport in sports:
        if sport in SPORTS:
            return SPORTS[sport]
    return None


class Record(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class Translation(Record):
    ru: Text
    en: Text

    def localize(self, locale: Locale) -> str:
        return self.ru if locale == "ru" else self.en


class Source(Record):
    year: int = Field(ge=1800, strict=True)
    pmid: str | None = Field(default=None, pattern=r"^[1-9][0-9]{0,8}$")
    doi: str | None = Field(default=None, pattern=r"^10\.[0-9]{4,9}/\S+$")

    @model_validator(mode="after")
    def identified(self) -> Self:
        if not (self.pmid or self.doi):
            raise ValueError("A PMID or DOI is required")
        return self

    @property
    def url(self) -> str:
        if self.pmid:
            return f"https://pubmed.ncbi.nlm.nih.gov/{self.pmid}/"
        return f"https://doi.org/{self.doi}"


class Audience(Record):
    levels: tuple[Level, ...] = Field(min_length=1)
    disciplines: tuple[Discipline, ...] = Field(min_length=1)


class ScienceCard(Record):
    id: str = Field(pattern="^[a-z][a-z0-9_]+$")
    topic: Topic
    title: Translation
    summary: Translation
    apply_when: Translation
    avoid_when: Translation
    study_type: Literal["meta_analysis", "systematic_review", "consensus", "rct", "practice_school"]
    evidence_level: Literal["high", "moderate", "emerging"]
    applies_to: Audience
    sources: tuple[Source, ...] = Field(min_length=1)
    last_reviewed: date
    related_axes: tuple[Text, ...]
    keywords: tuple[Text, ...] = Field(min_length=1)

    @model_validator(mode="after")
    def check_evidence(self) -> Self:
        if any(s.year > self.last_reviewed.year for s in self.sources):
            raise ValueError("Review predates publication")
        if self.study_type == "practice_school" and (
            self.evidence_level != "emerging"
            or not set(self.applies_to.levels) <= {"advanced", "elite"}
        ):
            raise ValueError("Elite practice is emerging and restricted to advanced/elite")
        return self

    def localized(self, locale: Locale) -> dict:
        # The public catalog and navigator already expose sources as clickable URLs.
        return {
            **self.model_dump(mode="json", exclude={"keywords", "sources"}),
            "title": self.title.localize(locale),
            "summary": self.summary.localize(locale),
            "apply_when": self.apply_when.localize(locale),
            "avoid_when": self.avoid_when.localize(locale),
            "references": [s.model_dump(exclude_none=True) for s in self.sources],
            "sources": [s.url for s in self.sources],
        }


@cache
def load_cards() -> tuple[ScienceCard, ...]:
    directory = Path(__file__).resolve().parents[4] / "knowledge/cards"
    if not directory.is_dir():
        directory = Path(str(distribution("endurance-hunters").locate_file("knowledge/cards")))
    cards = []
    for path in sorted(directory.glob("*.json")):
        card = ScienceCard.model_validate_json(path.read_bytes())
        if card.id != path.stem:
            raise ValueError(f"Card ID must match filename: {path.name}")
        cards.append(card)
    if not cards:
        raise ValueError("Missing reviewed knowledge cards")
    return tuple(cards)


def search_knowledge(
    locale: Locale,
    *,
    level: Level,
    discipline: Discipline | None = None,
    sports: Iterable[str] = (),
    topic: Topic | None = None,
    question: str = "",
    axes: tuple[str, ...] = (),
) -> list[dict]:
    """Explicit filters take priority over question terms and workout context."""
    query = question.casefold()
    cards = load_cards()
    hits = {
        card.id: sum(bool(re.search(r"\b" + re.escape(term), query)) for term in card.keywords)
        for card in cards
    }
    discipline_filter = discipline
    if discipline_filter is None:
        # Individual legs in the schedule do not identify a triathlon transition.
        multisport = topic == "multisport" or any(
            card.topic == "multisport" and hits[card.id] for card in cards
        )
        if multisport:
            discipline_filter = "multisport"
        context_discipline = "multisport" if multisport else first_discipline(sports)
    else:
        context_discipline = discipline_filter
    ranked = []
    for card in cards:
        audience = card.applies_to
        if level not in audience.levels:
            continue
        if discipline_filter and discipline_filter not in audience.disciplines:
            continue
        if topic and topic != card.topic:
            continue
        matches = hits[card.id]
        if (
            not discipline_filter
            and context_discipline
            and context_discipline not in audience.disciplines
            and not matches
        ):
            continue
        common_axes = len(set(axes).intersection(card.related_axes))
        specific = len(audience.disciplines) < len(get_args(Discipline))
        if not context_discipline and specific and not (topic or matches or card.id in axes):
            continue
        if card.evidence_level == "emerging" and not (matches or topic or card.id in axes):
            continue
        score = (matches, card.id in axes, common_axes, card.evidence_level == "high", specific)
        ranked.append((score, card))
    ranked.sort(key=lambda item: item[0], reverse=True)
    return [card.localized(locale) for _, card in ranked[:3]]
