"""Tests for sport-specific zones, sport HR thresholds, target prefs, and curated templates."""

from __future__ import annotations

from typing import Any, cast

import endurance_core
import pytest
from fastapi.testclient import TestClient

from endurance_api.services import (
    garmin_connect_workout,
    methodology_catalog,
    workout_dsl,
)


def test_sport_specific_zone_fractions_and_lthr() -> None:
    thresholds = workout_dsl.Thresholds(
        ftp_watts=250.0,
        cycling_cp_watts=260.0,
        threshold_pace_sec_km=270.0,  # 4:30/km
        running_cp_watts=300.0,
        css_mps=1.0,  # 1:40/100m
        threshold_hr_bpm=170.0,
        running_threshold_hr_bpm=176.0,
        cycling_threshold_hr_bpm=164.0,
        swimming_threshold_hr_bpm=156.0,
    )

    # Cycling Z1-Z5 defaults to cycling CP when present, with 50/70/82/97/112%.
    bike_z2 = workout_dsl.parse_workout("50m Z2", "cycling", thresholds)
    assert bike_z2.primary.power_watts == pytest.approx(260.0 * 0.70)
    assert bike_z2.primary.power_fraction_cp == pytest.approx(0.70)

    bike_z4 = workout_dsl.parse_workout("10m Z4", "cycling", thresholds)
    assert bike_z4.primary.power_watts == pytest.approx(260.0 * 0.97)

    # Cycling prefers FTP when user preference is "ftp".
    ftp_prefs = workout_dsl.Thresholds(
        ftp_watts=250.0,
        cycling_cp_watts=260.0,
        target_preferences=workout_dsl.TargetPreferences(cycling="ftp"),
    )
    bike_ftp_z3 = workout_dsl.parse_workout("20m Z3", "cycling", ftp_prefs)
    assert bike_ftp_z3.primary.power_watts == pytest.approx(250.0 * 0.82)
    assert bike_ftp_z3.primary.power_fraction_ftp == pytest.approx(0.82)

    # Running pace zones use 70/84/92/98/110%.
    run_z2 = workout_dsl.parse_workout("40m Z2", "running", thresholds)
    assert run_z2.primary.pace_sec_km == pytest.approx(270.0 / 0.84)

    # Running with CP preference uses running_cp_watts with running fractions.
    run_cp_prefs = workout_dsl.Thresholds(
        threshold_pace_sec_km=270.0,
        running_cp_watts=300.0,
        target_preferences=workout_dsl.TargetPreferences(running="cp"),
    )
    run_cp_z4 = workout_dsl.parse_workout("8m Z4", "running", run_cp_prefs)
    assert run_cp_z4.primary.power_watts == pytest.approx(300.0 * 0.98)
    assert run_cp_z4.primary.power_fraction_cp == pytest.approx(0.98)

    # Swimming pace zones use 78/86/92/100/112%.
    swim_z2 = workout_dsl.parse_workout("30m Pace Z2", "swimming", thresholds)
    assert swim_z2.primary.pace_sec_100m == pytest.approx(100.0 / 0.86)

    # Curated swimming template respects target_preferences.swimming = "hr".
    swim_easy = methodology_catalog.get_template("swim_easy")
    assert swim_easy is not None
    swim_hr_prefs = workout_dsl.Thresholds(
        css_mps=1.0,
        swimming_threshold_hr_bpm=156.0,
        target_preferences=workout_dsl.TargetPreferences(swimming="hr"),
    )
    swim_easy_hr = workout_dsl.parse_workout(swim_easy.dsl, "swimming", swim_hr_prefs)
    assert swim_easy_hr.primary.hr_bpm == pytest.approx(156.0 * 0.75)
    assert swim_easy_hr.primary.pace_sec_100m is None

    # Sport-specific HR thresholds beat the generic threshold_hr_bpm, with 75/85/91/98/103%.
    run_hr = workout_dsl.parse_workout("30m HR Z2", "running", thresholds)
    assert run_hr.primary.hr_bpm == pytest.approx(176.0 * 0.85)
    bike_hr = workout_dsl.parse_workout("30m HR Z2", "cycling", thresholds)
    assert bike_hr.primary.hr_bpm == pytest.approx(164.0 * 0.85)
    swim_hr = workout_dsl.parse_workout("30m HR Z2", "swimming", thresholds)
    assert swim_hr.primary.hr_bpm == pytest.approx(156.0 * 0.85)

    # Generic threshold_hr_bpm acts as fallback when sport-specific HR is absent.
    fallback_hr = workout_dsl.Thresholds(threshold_hr_bpm=170.0)
    parsed_fallback = workout_dsl.parse_workout("30m HR Z2", "running", fallback_hr)
    assert parsed_fallback.primary.hr_bpm == pytest.approx(170.0 * 0.85)

    # Running power target exports to Garmin Connect as power.zone when pace is absent.
    garmin_run_cp = garmin_connect_workout.build_garmin_workout("Run CP", run_cp_z4)
    step = garmin_run_cp["workoutSegments"][0]["workoutSteps"][0]
    assert step["targetType"]["workoutTargetTypeKey"] == "power.zone"
    assert step["targetValueOne"] < 300.0 * 0.98 < step["targetValueTwo"]


def test_curated_workout_templates_parse_and_export_cleanly() -> None:
    ru_templates = methodology_catalog.template_catalog("ru")
    en_templates = methodology_catalog.template_catalog("en")
    assert len(ru_templates) == 56
    assert all(t["sport"] != "strength" for t in ru_templates)
    assert [t["slug"] for t in ru_templates] == [t["slug"] for t in en_templates]

    slugs = {t["slug"] for t in ru_templates}
    assert {
        "bike_test_cp_3_12",
        "bike_test_ftp20",
        "run_test_30",
        "run_test_5k",
        "swim_test_css",
        "bike_lt1_ons_180",
        "bike_durability_210",
        "bike_torque_tempo_150",
        "bike_long_base_240",
        "run_long_120",
        "run_long_fast_finish_150",
        "run_long_ons_blocks_120",
        "swim_long_lt1_pwr_3000",
        "swim_endurance_2500",
        "brick_703_tempo",
        "brick_race_sim",
        "brick_im_long",
    } <= slugs

    # Every slug referenced by COLLECTIONS exists in the curated catalog.
    collection_slugs = {c.slug for c in methodology_catalog.COLLECTIONS}
    assert {"advanced_multiblock", "triathlon_bricks"} <= collection_slugs
    for collection in methodology_catalog.COLLECTIONS:
        for slug in collection.workouts:
            assert slug in slugs, f"Collection {collection.slug} references missing template {slug}"

    science_ids = {str(card["id"]) for card in methodology_catalog.science_catalog("en")}
    full_thresholds = workout_dsl.Thresholds(
        ftp_watts=250.0,
        cycling_cp_watts=260.0,
        running_cp_watts=300.0,
        threshold_pace_sec_km=270.0,
        css_mps=1.0,
        threshold_hr_bpm=170.0,
        running_threshold_hr_bpm=175.0,
        cycling_threshold_hr_bpm=165.0,
        swimming_threshold_hr_bpm=158.0,
    )

    by_slug = {t["slug"]: t for t in ru_templates}
    assert by_slug["bike_lt1_ons_180"]["duration_sec"] == 180 * 60
    assert by_slug["bike_durability_210"]["duration_sec"] == 210 * 60
    assert by_slug["bike_torque_tempo_150"]["duration_sec"] == 150 * 60
    assert by_slug["bike_long_base_240"]["duration_sec"] == 240 * 60
    assert by_slug["run_long_120"]["duration_sec"] == 120 * 60
    assert by_slug["run_long_fast_finish_150"]["duration_sec"] == 150 * 60
    assert by_slug["run_long_ons_blocks_120"]["duration_sec"] == 120 * 60
    assert by_slug["swim_long_lt1_pwr_3000"]["distance_m"] == 3000.0
    assert by_slug["swim_endurance_2500"]["distance_m"] == 2500.0

    # Brick templates carry paired cycling+running legs with summed total duration.
    for brick_slug in ("brick_703_tempo", "brick_race_sim", "brick_im_long"):
        item = by_slug[brick_slug]
        assert item["category"] == "brick"
        legs = item["brick_sessions"]
        assert len(legs) == 2
        assert [leg["sport"] for leg in legs] == ["cycling", "running"]
        assert item["duration_sec"] == sum(leg["duration_sec"] or 0 for leg in legs)

    for ru_item, en_item in zip(ru_templates, en_templates, strict=True):
        assert ru_item["title"] and en_item["title"]
        assert ru_item["alternate_title"] == en_item["title"]
        assert en_item["alternate_title"] == ru_item["title"]
        assert ru_item["summary"] and en_item["summary"]
        assert ru_item["min_level"] in methodology_catalog.EXPERIENCE_LEVELS
        for sid in ru_item["science_ids"]:
            assert sid in science_ids

        for thresh in (workout_dsl.Thresholds(), full_thresholds):
            parsed = workout_dsl.parse_workout(ru_item["dsl"], ru_item["sport"], thresh)
            assert parsed.steps
            if ru_item["sport"] != "strength":
                garmin = garmin_connect_workout.build_garmin_workout(ru_item["title"], parsed)
                assert garmin["workoutSegments"][0]["workoutSteps"]
                fit = endurance_core.encode_fit_workout(
                    ru_item["title"],
                    cast(Any, ru_item["sport"]),
                    cast(Any, workout_dsl.to_core_steps(parsed.steps)),
                )
                assert fit
            for leg in ru_item["brick_sessions"]:
                leg_parsed = workout_dsl.parse_workout(leg["dsl"], leg["sport"], thresh)
                assert leg_parsed.steps
                leg_garmin = garmin_connect_workout.build_garmin_workout(leg["title"], leg_parsed)
                assert leg_garmin["workoutSegments"][0]["workoutSteps"]
                leg_fit = endurance_core.encode_fit_workout(
                    leg["title"],
                    cast(Any, leg["sport"]),
                    cast(Any, workout_dsl.to_core_steps(leg_parsed.steps)),
                )
                assert leg_fit


def test_ai_coach_prompt_avoids_flat_z1_cycling_warmup_and_rest() -> None:
    from endurance_api.services import ai_coach_llm

    ru_prompt = ai_coach_llm.workout_authoring_rules("ru")
    en_prompt = ai_coach_llm.workout_authoring_rules("en")
    assert "55–65%" in ru_prompt or "55-65%" in ru_prompt
    assert "55–65%" in en_prompt or "55-65%" in en_prompt
    assert "брик" in ru_prompt.lower()
    assert "brick" in en_prompt.lower()


def test_sport_hr_thresholds_target_preferences_and_templates_api(
    client: TestClient, signup
) -> None:
    _, headers = signup("zones-templates")

    # Public catalog exposes templates in ru and en and supports sport filtering.
    meth = client.get("/api/v1/methodology", params={"locale": "ru"})
    assert meth.status_code == 200
    assert len(meth.json()["templates"]) >= 44

    bike_only = client.get(
        "/api/v1/methodology/templates", params={"locale": "en", "sport": "cycling"}
    )
    assert bike_only.status_code == 200
    assert bike_only.json()["templates"]
    assert all(t["sport"] == "cycling" for t in bike_only.json()["templates"])

    # Create a season and schedule a cycling Z2 workout.
    plan = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "name": "Season",
            "goal": "endurance",
            "experience": "beginner_lt_1y",
            "season_structure": "linear",
            "intensity_distribution": "polarized_80_20",
            "workout_focus": "endurance",
            "start_date": "2026-11-01",
            "end_date": "2027-02-01",
        },
    )
    assert plan.status_code == 201, plan.text
    plan_id = plan.json()["id"]

    # Calendar week exposes plan.experience so the planner can warn beginners.
    week = client.get(
        "/api/v1/calendar/week",
        headers=headers,
        params={"date": "2026-11-10", "plan_id": plan_id},
    )
    assert week.status_code == 200
    assert week.json()["plan"]["experience"] == "beginner_lt_1y"

    # Sport-specific HR metrics and max HR metrics persist through /thresholds.
    for metric, value in (
        ("ftp_watts", 240.0),
        ("cycling_cp_watts", 260.0),
        ("cycling_threshold_hr_bpm", 162.0),
        ("cycling_max_hr_bpm", 184.0),
        ("running_threshold_hr_bpm", 174.0),
        ("running_max_hr_bpm", 192.0),
        ("swimming_threshold_hr_bpm", 154.0),
        ("swimming_max_hr_bpm", 174.0),
        ("max_hr_bpm", 190.0),
    ):
        resp = client.post(
            "/api/v1/thresholds",
            headers=headers,
            json={"metric": metric, "value": value, "effective_from": "2026-11-01"},
        )
        assert resp.status_code == 201, f"{metric}: {resp.text}"

    # Schedule a cycling Z2 workout; with default "auto" it uses cycling CP (260 * 0.70 = 182 W).
    workout = client.post(
        f"/api/v1/plans/{plan_id}/workouts",
        headers=headers,
        json={
            "scheduled_date": "2026-11-15",
            "sport": "cycling",
            "name": "Steady ride",
            "workout_dsl": "50m Z2",
        },
    )
    assert workout.status_code == 201, workout.text
    assert workout.json()["target_power_watts"] == pytest.approx(260.0 * 0.70)

    # Switch cycling target preference to HR via PATCH /profile -> future workouts recalculate.
    patch = client.patch(
        "/api/v1/profile",
        headers=headers,
        json={"target_preferences": {"cycling": "hr"}},
    )
    assert patch.status_code == 200, patch.text
    assert patch.json()["target_preferences"] == {
        "running": "auto",
        "cycling": "hr",
        "swimming": "auto",
    }

    workouts = client.get(f"/api/v1/plans/{plan_id}/workouts", headers=headers).json()["workouts"]
    assert workouts[0]["target_power_watts"] is None
    assert workouts[0]["target_hr_bpm"] == pytest.approx(162.0 * 0.85)

    # Invalid target preference returns 422.
    bad_pref = client.patch(
        "/api/v1/profile",
        headers=headers,
        json={"target_preferences": {"cycling": "invalid_channel"}},
    )
    assert bad_pref.status_code == 422

    # Starter kit / methodology guide includes templates and top-level target_preferences.
    kit = client.get("/api/v1/ai/starter-kit", headers=headers, params={"locale": "ru"})
    assert kit.status_code == 200, kit.text
    guide_profile = kit.json()["profile"]
    assert guide_profile["target_preferences"]["cycling"] == "hr"
    assert "target_preferences" not in guide_profile["thresholds"]
    assert len(guide_profile["templates"]) >= 44


def test_science_cards_use_verified_pubmed_sources() -> None:
    """Every methodology science card points to verified primary sports-science PMIDs."""
    expected_core_sources = {
        "seiler_polarized": ["https://pubmed.ncbi.nlm.nih.gov/38717713/"],
        "issurin_block": ["https://pubmed.ncbi.nlm.nih.gov/31802956/"],
        "norwegian_threshold": ["https://pubmed.ncbi.nlm.nih.gov/36900796/"],
        "mujika_taper": ["https://pubmed.ncbi.nlm.nih.gov/37163550/"],
        "concurrent_strength": ["https://pubmed.ncbi.nlm.nih.gov/37847373/"],
    }
    catalog = methodology_catalog.science_catalog("en")
    actual = {str(card["id"]): card["sources"] for card in catalog}
    for card_id, urls in expected_core_sources.items():
        assert actual[card_id] == urls
    for card in catalog:
        sources = cast(list[str], card["sources"])
        references = cast(list[dict[str, object]], card["references"])
        assert sources and len(sources) == len(references)
        assert all(
            url.startswith(("https://pubmed.ncbi.nlm.nih.gov/", "https://doi.org/"))
            for url in sources
        )
