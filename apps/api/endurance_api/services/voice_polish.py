"""Post-processing and optional fast LLM finalization for voice dictation."""

from __future__ import annotations

import logging
import re
from collections.abc import Callable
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
    "Whoop",
    "Oura",
    "TrainingPeaks",
    "Komoot",
    "Rouvy",
    "TrainerRoad",
    "Apple Watch",
    "Apple Health",
    "Google Fit",
    "Ironman",
    "Asics",
    "Hoka",
    "Saucony",
    "Brooks",
    "Salomon",
    "Nike",
    "Adidas",
    "MyFitnessPal",
    "FatSecret",
    "Endurance Hunters",
)

# Unambiguous Russian transliterations of sports/endurance terms.
_SPORTS_GLOSSARY_RULES: tuple[tuple[re.Pattern[str], str], ...] = (
    (
        re.compile(
            r"(?<![\w])(?:эндуранс|эндюранс|эндуренс|эндоренс)[\s-]+хантерс(?:а|е|у|ом)?(?![\w])",
            re.IGNORECASE,
        ),
        "Endurance Hunters",
    ),
    (
        re.compile(
            r"(?<![\w])трей?нинг[\s-]*пикс(?:а|е|у|ом)?(?![\w])",
            re.IGNORECASE,
        ),
        "TrainingPeaks",
    ),
    (
        re.compile(r"(?<![\w])трей?нер[\s-]*роуд(?:а|е|у|ом)?(?![\w])", re.IGNORECASE),
        "TrainerRoad",
    ),
    (
        re.compile(r"(?<![\w])май[\s-]*фитнес[\s-]*пал(?:а|е|у|ом)?(?![\w])", re.IGNORECASE),
        "MyFitnessPal",
    ),
    (
        re.compile(r"(?<![\w])эпп?л[\s-]+вотч(?:и|ах|ами|ей)?(?![\w])", re.IGNORECASE),
        "Apple Watch",
    ),
    (
        re.compile(r"(?<![\w])эпп?л[\s-]+х[еэ]л[ст](?:а|е|у|ом)?(?![\w])", re.IGNORECASE),
        "Apple Health",
    ),
    (
        re.compile(r"(?<![\w])гугл[\s-]+фит(?:а|е|у|ом)?(?![\w])", re.IGNORECASE),
        "Google Fit",
    ),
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
    (re.compile(r"(?<![\w])вуп(?:а|е|у|ом)?(?![\w])", re.IGNORECASE), "Whoop"),
    (re.compile(r"(?<![\w])комут(?:а|е|у|ом)?(?![\w])", re.IGNORECASE), "Komoot"),
    (re.compile(r"(?<![\w])руви(?![\w])", re.IGNORECASE), "Rouvy"),
    (re.compile(r"(?<![\w])айронм[эе]н(?:а|е|у|ом)?(?![\w])", re.IGNORECASE), "Ironman"),
    (re.compile(r"(?<![\w])асикс(?:а|е|у|ом|ы|ов|ах|ами)?(?![\w])", re.IGNORECASE), "Asics"),
    (re.compile(r"(?<![\w])хок(?:а|е|ой|ах|ами)(?![\w])", re.IGNORECASE), "Hoka"),
    (re.compile(r"(?<![\w])саукони(?![\w])", re.IGNORECASE), "Saucony"),
    (re.compile(r"(?<![\w])саломон(?:а|е|у|ом|ы|ов|ах|ами)?(?![\w])", re.IGNORECASE), "Salomon"),
    (re.compile(r"(?<![\w])фэт[\s-]*сикрет(?:а|е|у|ом)?(?![\w])", re.IGNORECASE), "FatSecret"),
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


_TOKEN_RE = re.compile(r"[^\W_]+", re.UNICODE)
_CYRILLIC_RE = re.compile(r"[\u0400-\u04FF]")
_LATIN_RE = re.compile(r"[A-Za-z]")
_NUM_RE = re.compile(r"\d+")


def _build_system_prompt(locale: str) -> str:
    terms = ", ".join(SPORTS_TERMS)
    if locale.lower().startswith("en"):
        return (
            "You are a speech-to-text corrector for an endurance sports training log.\n"
            "Allowed actions ONLY:\n"
            "1) fix punctuation and capitalization;\n"
            "2) fix obvious speech-recognition typos or split words;\n"
            "3) fix spelling of sports, brand, app, and technical terms "
            "(never substitute one name for a different one; if unsure, keep the original word);\n"
            "4) remove em-dashes and en-dashes.\n"
            f"Preferred spelling of terms: {terms}.\n"
            "STRICTLY FORBIDDEN:\n"
            "- paraphrasing, restructuring sentences, or changing word order;\n"
            "- replacing words with synonyms or polishing style;\n"
            "- adding or dropping words, numbers, or parentheses;\n"
            "- replying to the text or adding quotes or commentary.\n"
            "Return ONLY the corrected text with the exact same word order."
        )
    return (
        "Ты корректор распознавания речи для спортивного дневника и ИИ-тренера.\n"
        "Разрешены ТОЛЬКО 4 действия:\n"
        "1) расставить знаки препинания и заглавные буквы;\n"
        "2) исправить явные опечатки и склейки распознавания речи;\n"
        "3) перевести англоязычные названия, бренды, сервисы, приложения, "
        "модели и спортивные аббревиатуры/метрики из кириллицы в оригинальную латиницу "
        "без русских падежных окончаний "
        "(«в гармине» -> «в Garmin», «тренинг пикс» -> «TrainingPeaks», «в страве» -> «в Strava»). "
        "Обычные русские слова и заимствования («карбоновые кроссовки», «каденс», «трейл», "
        "«триатлон», «пульс», «темп», «интервалы») оставляй на кириллице; "
        "никогда не подменяй одно название другим (если сомневаешься, оставь слово как есть);\n"
        "4) убрать длинные и короткие тире (— и –).\n"
        f"Предпочитаемое написание терминов: {terms}.\n"
        "СТРОГО ЗАПРЕЩЕНО:\n"
        "- перефразировать, перестраивать фразы или менять порядок слов;\n"
        "- заменять слова синонимами или «улучшать стиль» "
        "(«не нужно, чтобы она это делала» остаётся «не нужно, чтобы она это делала»);\n"
        "- выбрасывать или добавлять слова, числа, вводные или скобки "
        "(сохраняй разговорные слова автора и все цифры тренировок);\n"
        "- отвечать на текст или добавлять кавычки и пояснения.\n"
        "Верни ТОЛЬКО исправленный текст с тем же порядком слов.\n"
        "Примеры:\n"
        "Вход: сегодня катнул в звифте час в зоне зет 2, пульс ровный, в гармине тсс 55\n"
        "Выход: Сегодня катнул в Zwift час в зоне Z2, пульс ровный, в Garmin TSS 55.\n"
        "Вход: на марафон взял карбоновые кроссовки найк и сравнил с оура, пульс был 148\n"
        "Выход: На марафон взял карбоновые кроссовки Nike и сравнил с Oura, пульс был 148."
    )


def _tokenize_for_guardrail(text: str) -> list[tuple[str, str, bool, bool]]:
    tokens: list[tuple[str, str, bool, bool]] = []
    for raw in _TOKEN_RE.findall(text):
        lower = raw.lower().replace("ё", "е")
        is_cyr = bool(_CYRILLIC_RE.search(lower))
        is_lat = bool(_LATIN_RE.search(lower))
        stem = lower[:4] if (is_cyr or is_lat) and len(lower) >= 5 else lower
        tokens.append((lower, stem, is_cyr, is_lat))
    return tokens


def _is_near_match(a: str, b: str) -> bool:
    if a == b:
        return True
    if len(a) < 4 or len(b) < 4 or abs(len(a) - len(b)) > 1:
        return False
    i = j = edits = 0
    while i < len(a) and j < len(b):
        if a[i] == b[j]:
            i += 1
            j += 1
            continue
        edits += 1
        if edits > 1:
            return False
        if len(a) > len(b):
            i += 1
        elif len(b) > len(a):
            j += 1
        else:
            i += 1
            j += 1
    edits += (len(a) - i) + (len(b) - j)
    return edits <= 1


def _lcs_length[T](a: list[T], b: list[T], eq: Callable[[T, T], bool]) -> int:
    m, n = len(a), len(b)
    if m == 0 or n == 0:
        return 0
    prev = [0] * (n + 1)
    curr = [0] * (n + 1)
    for i in range(1, m + 1):
        ai = a[i - 1]
        for j in range(1, n + 1):
            if eq(ai, b[j - 1]):
                curr[j] = prev[j - 1] + 1
            else:
                curr[j] = prev[j] if prev[j] >= curr[j - 1] else curr[j - 1]
        prev, curr = curr, [0] * (n + 1)
    return prev[n]


def _is_acceptable_polish(original: str, candidate: str) -> bool:
    if not candidate or _META_PREFIX_RE.match(candidate):
        return False

    # Reject newly invented parentheses when original had none.
    if "(" not in original and ")" not in original and ("(" in candidate or ")" in candidate):
        return False

    if len(original) >= 20 and (
        len(candidate) < len(original) * 0.75 or len(candidate) > len(original) * 1.35
    ):
        return False

    # Preserve every numeric sequence from the original in order (workout intervals/HR/watts).
    orig_nums = _NUM_RE.findall(original)
    if orig_nums:
        cand_nums = _NUM_RE.findall(candidate)
        if _lcs_length(orig_nums, cand_nums, lambda x, y: x == y) < len(orig_nums):
            return False

    orig_tokens = _tokenize_for_guardrail(original)
    cand_tokens = _tokenize_for_guardrail(candidate)
    orig_words = len(orig_tokens)
    cand_words = len(cand_tokens)
    if orig_words == 0 or cand_words == 0:
        return False

    if orig_words >= 5:
        if cand_words < orig_words * 0.82 or cand_words > orig_words * 1.18:
            return False
    elif orig_words >= 3 and abs(cand_words - orig_words) > 1:
        return False

    # 1. Strict word-order preservation for shared words (len >= 3): catches clause reordering.
    cand_stems = {t[1] for t in cand_tokens if (t[2] or t[3]) and len(t[0]) >= 3}
    orig_stems = {t[1] for t in orig_tokens if (t[2] or t[3]) and len(t[0]) >= 3}
    shared_orig = [
        t[1]
        for t in orig_tokens
        if (t[2] or t[3]) and len(t[0]) >= 3 and t[1] in cand_stems
    ]
    shared_cand = [
        t[1]
        for t in cand_tokens
        if (t[2] or t[3]) and len(t[0]) >= 3 and t[1] in orig_stems
    ]
    if len(shared_orig) >= 3:
        order_lcs = _lcs_length(shared_orig, shared_cand, lambda x, y: x == y)
        if order_lcs / len(shared_orig) < 0.92:
            return False

    # 2. Overall in-order token retention (allows Cyrillic->Latin term conversion & 1-char typos).
    if orig_words >= 3:
        token_lcs = _lcs_length(
            orig_tokens,
            cand_tokens,
            lambda o, c: (
                o[1] == c[1]
                or _is_near_match(o[0], c[0])
                or (o[2] and c[3] and not c[2])
            ),
        )
        min_ratio = 0.78 if orig_words >= 5 else 0.70
        if token_lcs / max(orig_words, cand_words) < min_ratio:
            return False

    return True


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
