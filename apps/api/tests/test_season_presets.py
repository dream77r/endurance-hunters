"""Unit tests for curated season plan presets (DSL validity & guardrails)."""

from __future__ import annotations

from collections import defaultdict
from datetime import date

from fastapi.testclient import TestClient

from endurance_api.services import guardrails, season_presets, workout_dsl


def test_season_presets_catalog_bilingual_and_guardrail_safe() -> None:
    ru_items = season_presets.preset_catalog("ru")
    en_items = season_presets.preset_catalog("en")
    assert len(ru_items) == 6
    assert [x["slug"] for x in ru_items] == [x["slug"] for x in en_items]
    slugs = {x["slug"] for x in ru_items}
    assert {"tri_im_1406_16w", "run_marathon_adv_16w"} <= slugs

    start = date(2027, 1, 4)  # Monday
    for preset in season_presets.SEASON_PRESETS:
        # Preset axes must never violate beginner/authoring guardrails.
        assert guardrails.authoring_violations(
            preset.experience, preset.season_structure, preset.intensity_distribution
        ) == []

        for locale in ("ru", "en"):
            workouts = season_presets.build_preset_workouts(preset, start, locale)
            assert len(workouts) == preset.weeks * preset.sessions_per_week

            by_week: dict[int, float] = defaultdict(float)
            sports_by_day: dict[date, set[str]] = defaultdict(set)
            max_bike_min = 0.0
            max_run_min = 0.0
            for item in workouts:
                parsed = workout_dsl.parse_workout(
                    item.workout_dsl, item.sport, workout_dsl.Thresholds()
                )
                assert parsed.steps, f"Empty steps for {preset.slug} {item.name}"
                assert parsed.duration_sec is not None and parsed.duration_sec > 0
                mins = parsed.duration_sec / 60.0
                week_num = (item.scheduled_date - start).days // 7
                by_week[week_num] += mins
                sports_by_day[item.scheduled_date].add(item.sport)
                if item.sport == "cycling":
                    max_bike_min = max(max_bike_min, mins)
                if item.sport == "running":
                    max_run_min = max(max_run_min, mins)

            # Triathlon presets include brick days (cycling + running on the same date).
            if preset.sport == "triathlon":
                brick_days = [
                    d for d, s in sports_by_day.items() if {"cycling", "running"} <= s
                ]
                assert brick_days, f"Triathlon preset {preset.slug} has no brick days"

            if preset.slug == "tri_im_1406_16w":
                assert preset.experience == "experienced_5y_plus"
                assert max_bike_min >= 180.0
                assert max_run_min >= 120.0
            if preset.slug == "run_marathon_adv_16w":
                assert preset.experience == "experienced_5y_plus"
                assert max_run_min >= 135.0

            # Every non-recovery week-to-week build step stays within the 12% guardrail.
            for w in range(1, preset.weeks):
                # Skip recovery -> next build comparison (recovery week deliberately drops volume).
                if w % 4 == 0:
                    continue
                violation = guardrails.weekly_load_violation(by_week[w - 1], by_week[w])
                assert violation is None, (
                    f"Preset {preset.slug} week {w - 1}->{w} exceeded 12%: "
                    f"{by_week[w - 1]:.1f}m -> {by_week[w]:.1f}m"
                )


def test_create_plan_from_preset_succeeds_across_weekdays_and_prior_load(
    client: TestClient, signup
) -> None:
    _, headers = signup("preset-e2e")

    # Seed an existing prior-week light plan so week-0 guardrail triggers without override.
    prior = client.post(
        "/api/v1/plans",
        headers=headers,
        json={
            "name": "Prior light",
            "goal": "endurance",
            "experience": "experienced_5y_plus",
            "season_structure": "linear",
            "intensity_distribution": "polarized_80_20",
            "workout_focus": "endurance",
            "start_date": "2026-12-28",
            "end_date": "2027-01-03",
        },
    )
    assert prior.status_code == 201, prior.text
    seed = client.post(
        f"/api/v1/plans/{prior.json()['id']}/workouts",
        headers=headers,
        json={
            "scheduled_date": "2026-12-30",
            "sport": "running",
            "name": "Easy 30",
            "workout_dsl": "30m Z2",
        },
    )
    assert seed.status_code == 201, seed.text

    # Monday, Wednesday, and Sunday starts must all succeed without HTTP 409.
    cases = (
        ("tri_im_1406_16w", "2027-01-06"),  # Wednesday
        ("run_marathon_adv_16w", "2027-01-10"),  # Sunday
        ("tri_703_16w", "2027-01-04"),  # Monday
    )
    for slug, start_str in cases:
        resp = client.post(
            "/api/v1/plans/from-preset",
            headers=headers,
            params={"locale": "ru"},
            json={"preset_slug": slug, "start_date": start_str},
        )
        assert resp.status_code == 201, f"{slug} ({start_str}): {resp.text}"
        body = resp.json()
        assert body["workouts_created"] > 0
        plan_id = body["plan"]["id"]
        workouts = client.get(
            f"/api/v1/plans/{plan_id}/workouts", headers=headers
        ).json()["workouts"]
        assert all(w["scheduled_date"] >= start_str for w in workouts)
        if slug.startswith("tri_"):
            by_day: dict[str, set[str]] = defaultdict(set)
            for w in workouts:
                by_day[w["scheduled_date"]].add(w["sport"])
            sat_bricks = [
                d
                for d, s in by_day.items()
                if {"cycling", "running"} <= s and date.fromisoformat(d).weekday() == 5
            ]
            assert sat_bricks, f"{slug} should place bricks on Saturdays"
