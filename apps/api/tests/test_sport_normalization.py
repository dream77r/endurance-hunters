"""Stage 0: recognize cross-country skiing, winter and other common activities."""

from __future__ import annotations

import pytest

from endurance_api.services import ingestion


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("nordicski", "nordic_ski"),
        ("CrossCountrySkiing", "nordic_ski"),
        ("cross_country_skiing", "nordic_ski"),
        ("xc_skate_ski", "nordic_ski"),
        ("RollerSki", "roller_ski"),
        ("rollerski", "roller_ski"),
        ("SkiErg", "ski_erg"),
        ("AlpineSki", "alpine_ski"),
        ("downhill_skiing", "alpine_ski"),
        ("BackcountrySki", "backcountry_ski"),
        ("ski_touring", "backcountry_ski"),
        ("Snowboarding", "snowboard"),
        ("IceHockey", "hockey"),
        ("ice_hockey", "hockey"),
        ("Rowing", "rowing"),
        ("row_erg", "rowing"),
        ("CrossFit", "crossfit"),
        ("functional_fitness", "crossfit"),
        ("WeightTraining", "strength"),
    ],
)
def test_normalize_sport_recognizes_ski_and_other_activities(raw: str, expected: str):
    assert ingestion.normalize_sport(raw) == expected


def test_unknown_sport_is_not_guessed():
    assert ingestion.normalize_sport(None) == "unknown"
    assert ingestion.normalize_sport("") == "unknown"
    assert ingestion.normalize_sport("mystery_sport") == "unknown"
