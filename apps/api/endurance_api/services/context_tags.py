"""Validation and normalization for condition tags on check-ins and activities."""

from __future__ import annotations

import re

MAX_TAGS = 12
MAX_TAG_LENGTH = 32
_TAG_RE = re.compile(r"^[a-z0-9][a-z0-9_-]*$")


def normalize_tags(raw: list[str]) -> list[str]:
    """Trim and lowercase tags, reject bad shapes, and remove duplicates in order."""
    if len(raw) > MAX_TAGS:
        raise ValueError("too many tags")
    result: list[str] = []
    seen: set[str] = set()
    for item in raw:
        tag = item.strip().lower()
        if not tag or len(tag) > MAX_TAG_LENGTH or _TAG_RE.fullmatch(tag) is None:
            raise ValueError("invalid tag")
        if tag not in seen:
            seen.add(tag)
            result.append(tag)
    return result
