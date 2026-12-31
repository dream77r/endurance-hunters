"""Unit tests for curated season plan presets (DSL validity & guardrails)."""

from __future__ import annotations

from collections import defaultdict
from datetime import date

from endurance_api.services import guardrails, season_presets, workout_dsl


def test_season_presets_catalog_bilingual_and_guardrail_safe() -> None:
    ru_items = season_presets.preset_catalog("ru")
    en_items = season_presets.preset_catalog("en")
    assert len(ru_items) == 4
    assert [x["slug"] for x in ru_items] == [x["slug"] for x in en_items]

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
            for item in workouts:
                parsed = workout_dsl.parse_workout(
                    item.workout_dsl, item.sport, workout_dsl.Thresholds()
                )
                assert parsed.steps, f"Empty steps for {preset.slug} {item.name}"
                assert parsed.duration_sec is not None and parsed.duration_sec > 0
                week_num = (item.scheduled_date - start).days // 7
                by_week[week_num] += parsed.duration_sec / 60.0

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
