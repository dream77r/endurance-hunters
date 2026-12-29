"""Post-processing and optional fast LLM finalization for voice dictation."""

from __future__ import annotations

import logging
import re
from typing import TYPE_CHECKING

import httpx

if TYPE_CHECKING:
    from endurance_api.core.config import Settings

logger = logging.getLogger(__name__)

MIN_LLM_POLISH_CHARS = 10

_DASH_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"(?<=\d)[\u2014\u2013](?=\d)"), "-"),
    (re.compile(r"^\s*[\u2014\u2013]\s*"), ""),
    (re.compile(r"\s*[\u2014\u2013]\s*$"), ""),
    (re.compile(r"(?<=[,.!?…:;])\s*[\u2014\u2013]\s*"), " "),
    (re.compile(r"\s*[\u2014\u2013]\s*"), ", "),
)
_MULTI_SPACE = re.compile(r" {2,}")

# GigaAM-v4 occasionally emits short English fillers on silence or background hiss.
_SILENCE_HALLUCINATION_RE = re.compile(
    r"^(?:(?:oh|okay|ok|yeah|yes|mm-hmm|uh-huh|hmm|hm|uh|um)[.,!?…\s]*)+$",
    re.IGNORECASE,
)

_META_PREFIX_RE = re.compile(
    r"^(?:вот\s+исправленн|исправленный\s+текст\s*:|отредактированный\s+текст\s*:|"
    r"текст\s*:|результат\s*:|corrected\s+text\s*:|here\s+is\s+the\s+corrected)",
    re.IGNORECASE,
)

SPORTS_TERMS: tuple[str, ...] = (
    "VO2max",
    "FTP",
    "TSS",
    "HRV",
    "RPE",
    "LTHR",
    "CSS",
    "CP",
    "NP",
    "IF",
    "ATL",
    "CTL",
    "TSB",
    "LT1",
    "LT2",
    "Z1",
    "Z2",
    "Z3",
    "Z4",
    "Z5",
    "Garmin",
    "Strava",
    "Intervals.icu",
    "Polar",
    "Coros",
    "Suunto",
    "Zwift",
    "Wahoo",
    "Apple Watch",
    "Endurance Hunters",
)

# Unambiguous Russian transliterations of sports/endurance terms.
_SPORTS_GLOSSARY_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"(?<![\w])гармин(?:а|е|у|ом)?(?![\w])", re.IGNORECASE), "Garmin"),
    (re.compile(r"(?<![\w])страв(?:а|у|е|ой|ы)(?![\w])", re.IGNORECASE), "Strava"),
    (
        re.compile(
            r"(?<![\w])интервалс(?:\s*(?:точка\s*)?ику|\s*\.?\s*icu)?(?![\w])", re.IGNORECASE
        ),
        "Intervals.icu",
    ),
    (
        re.compile(
            r"(?<![\w])(?:вэ?о2\s*макс|во\s*два\s*макс|вэо\s*два\s*макс)(?![\w])", re.IGNORECASE
        ),
        "VO2max",
    ),
    (re.compile(r"(?<![\w])(?:фтп|эфтипи|эф\s+ти\s+пи)(?![\w])", re.IGNORECASE), "FTP"),
    (re.compile(r"(?<![\w])(?:тсс|тиэсэс|ти\s+эс\s+эс)(?![\w])", re.IGNORECASE), "TSS"),
    (re.compile(r"(?<![\w])(?:хрв|эйчарви|эйч\s+ар\s+ви)(?![\w])", re.IGNORECASE), "HRV"),
    (re.compile(r"(?<![\w])(?:рпе|эрпэе|эрпие|эр\s+пэ\s+е)(?![\w])", re.IGNORECASE), "RPE"),
    (re.compile(r"(?<![\w])(?:лтхр|элтиэйчар)(?![\w])", re.IGNORECASE), "LTHR"),
    (re.compile(r"(?<![\w])(?:сиэсэс|си\s+эс\s+эс)(?![\w])", re.IGNORECASE), "CSS"),
    (re.compile(r"(?<![\w])полар(?:а|е|у|ом)?(?![\w])", re.IGNORECASE), "Polar"),
    (re.compile(r"(?<![\w])корос(?:а|е|у|ом)?(?![\w])", re.IGNORECASE), "Coros"),
    (re.compile(r"(?<![\w])суунто(?![\w])", re.IGNORECASE), "Suunto"),
    (re.compile(r"(?<![\w])звифт(?:а|е|у|ом)?(?![\w])", re.IGNORECASE), "Zwift"),
    (re.compile(r"(?<![\w])ваху(?![\w])", re.IGNORECASE), "Wahoo"),
    (re.compile(r"(?<![\w])эпп?л\s+вотч(?:и|ах|ами|ей)?(?![\w])", re.IGNORECASE), "Apple Watch"),
    (re.compile(r"(?<![\w])(?:элти|лт)\s*1(?![\w])", re.IGNORECASE), "LT1"),
    (re.compile(r"(?<![\w])(?:элти|лт)\s*2(?![\w])", re.IGNORECASE), "LT2"),
    (re.compile(r"(?<![\w])зет\s*1(?![\w])", re.IGNORECASE), "Z1"),
    (re.compile(r"(?<![\w])зет\s*2(?![\w])", re.IGNORECASE), "Z2"),
    (re.compile(r"(?<![\w])зет\s*3(?![\w])", re.IGNORECASE), "Z3"),
    (re.compile(r"(?<![\w])зет\s*4(?![\w])", re.IGNORECASE), "Z4"),
    (re.compile(r"(?<![\w])зет\s*5(?![\w])", re.IGNORECASE), "Z5"),
)


def is_silence_hallucination(text: str, *, locale: str = "ru") -> bool:
    """Return True if a short RU utterance looks like a GigaAM-v4 silence artifact."""
    stripped = text.strip()
    if not stripped:
        return True
    if locale.lower().startswith("en"):
        return False
    return bool(_SILENCE_HALLUCINATION_RE.match(stripped))


def strip_dashes(text: str) -> str:
    result = text.strip()
    if not result or ("\u2014" not in result and "\u2013" not in result):
        return result
    for pattern, replacement in _DASH_RULES:
        result = pattern.sub(replacement, result)
    return _MULTI_SPACE.sub(" ", result).strip()


def apply_sports_glossary(text: str) -> str:
    result = text
    for pattern, replacement in _SPORTS_GLOSSARY_RULES:
        result = pattern.sub(replacement, result)
    return _MULTI_SPACE.sub(" ", result).strip()


def clean_utterance(text: str, *, locale: str = "ru", enabled: bool = True) -> str:
    stripped = text.strip()
    if not stripped:
        return ""
    if not enabled:
        return stripped
    if is_silence_hallucination(stripped, locale=locale):
        return ""
    return strip_dashes(apply_sports_glossary(stripped))


def join_transcript_parts(parts: list[str]) -> str:
    acc = ""
    for raw in parts:
        right = raw.strip()
        if not right:
            continue
        if not acc:
            acc = right
        elif right[0] in ",.;:!?)}\\]":
            acc = f"{acc}{right}"
        else:
            acc = f"{acc} {right}"
    return acc


def _build_system_prompt(locale: str) -> str:
    terms = ", ".join(SPORTS_TERMS)
    if locale.lower().startswith("en"):
        return (
            "You are a voice dictation editor for an endurance sports training log.\n"
            "Fix only punctuation, capitalization, and sports/technical terms.\n"
            f"Preferred spelling of terms: {terms}.\n"
            "Strict rules: keep every word of the speaker in the same order, do not rephrase, "
            "do not add or remove meaning, do not use em-dashes or en-dashes. "
            "Return ONLY the corrected text without quotes or commentary."
        )
    return (
        "Ты корректор голосовой диктовки для спортивного дневника и ИИ-тренера.\n"
        "Твоя единственная задача:\n"
        "1) расставить знаки препинания и заглавные буквы;\n"
        "2) перевести английские, спортивные и технические термины "
        "из кириллицы в правильную латиницу.\n"
        f"Предпочитаемое написание терминов: {terms}.\n"
        "Жёсткие правила:\n"
        "- Сохраняй ВСЕ русские слова автора в точном порядке (включая разговорные).\n"
        "- НЕ перефразируй и НЕ заменяй синонимами.\n"
        "- НЕ ставь длинные и короткие тире (— и –).\n"
        "- Верни ТОЛЬКО исправленный текст без кавычек и пояснений.\n"
        "Пример:\n"
        "Вход: сегодня катнул в звифте час в зоне зет 2, пульс ровный, в гармине тсс 55\n"
        "Выход: Сегодня катнул в Zwift час в зоне Z2, пульс ровный, в Garmin TSS 55."
    )


def _is_acceptable_polish(original: str, candidate: str) -> bool:
    if not candidate or _META_PREFIX_RE.match(candidate):
        return False
    if len(candidate) < len(original) * 0.6 or len(candidate) > len(original) * 1.55:
        return False
    orig_words = len(original.split())
    cand_words = len(candidate.split())
    return not (
        orig_words >= 4
        and (cand_words < orig_words * 0.65 or cand_words > orig_words * 1.45)
    )


def _extract_llm_text(payload: object, base: str) -> str:
    if not isinstance(payload, dict):
        return ""
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        return ""
    first = choices[0]
    if not isinstance(first, dict):
        return ""
    message = first.get("message")
    if not isinstance(message, dict):
        return ""
    content = message.get("content")
    if not isinstance(content, str):
        return ""
    text = content.strip()
    if len(text) >= 2 and (
        (text.startswith('"') and text.endswith('"') and not base.startswith('"'))
        or (text.startswith("«") and text.endswith("»") and not base.startswith("«"))
    ):
        text = text[1:-1].strip()
    return strip_dashes(apply_sports_glossary(text))


def _build_request(
    base: str, *, locale: str, settings: Settings
) -> tuple[dict[str, str], dict[str, object]]:
    headers = {"Content-Type": "application/json"}
    if settings.voice_polish_api_key:
        headers["Authorization"] = f"Bearer {settings.voice_polish_api_key}"
    body: dict[str, object] = {
        "model": settings.voice_polish_model or "fast-7b",
        "temperature": 0,
        "max_tokens": min(1024, max(128, int(len(base) * 1.5))),
        "messages": [
            {"role": "system", "content": _build_system_prompt(locale)},
            {"role": "user", "content": base},
        ],
    }
    return headers, body


def polish_transcript(text: str, *, locale: str, settings: Settings) -> str:
    """Clean and optionally polish a finished transcript synchronously."""
    base = clean_utterance(text, locale=locale, enabled=settings.voice_polish_enabled)
    if (
        not base
        or not settings.voice_polish_enabled
        or not settings.voice_polish_url
        or len(base) < MIN_LLM_POLISH_CHARS
    ):
        return base

    headers, body = _build_request(base, locale=locale, settings=settings)
    try:
        with httpx.Client(timeout=settings.voice_polish_timeout_sec) as client:
            resp = client.post(settings.voice_polish_url, headers=headers, json=body)
        if resp.status_code >= 400:
            logger.warning(
                "Voice polish HTTP %s, falling back to deterministic text", resp.status_code
            )
            return base
        candidate = _extract_llm_text(resp.json(), base)
        if not _is_acceptable_polish(base, candidate):
            logger.warning(
                "Voice polish rejected by guardrail (orig=%d, cand=%d)",
                len(base),
                len(candidate),
            )
            return base
        return candidate
    except Exception as exc:
        logger.warning("Voice polish skipped: %s", exc)
        return base


async def polish_transcript_async(text: str, *, locale: str, settings: Settings) -> str:
    """Clean and optionally polish a finished transcript asynchronously."""
    base = clean_utterance(text, locale=locale, enabled=settings.voice_polish_enabled)
    if (
        not base
        or not settings.voice_polish_enabled
        or not settings.voice_polish_url
        or len(base) < MIN_LLM_POLISH_CHARS
    ):
        return base

    headers, body = _build_request(base, locale=locale, settings=settings)
    try:
        async with httpx.AsyncClient(timeout=settings.voice_polish_timeout_sec) as client:
            resp = await client.post(settings.voice_polish_url, headers=headers, json=body)
        if resp.status_code >= 400:
            logger.warning(
                "Voice polish HTTP %s, falling back to deterministic text", resp.status_code
            )
            return base
        candidate = _extract_llm_text(resp.json(), base)
        if not _is_acceptable_polish(base, candidate):
            logger.warning(
                "Voice polish rejected by guardrail (orig=%d, cand=%d)",
                len(base),
                len(candidate),
            )
            return base
        return candidate
    except Exception as exc:
        logger.warning("Voice polish skipped: %s", exc)
        return base
