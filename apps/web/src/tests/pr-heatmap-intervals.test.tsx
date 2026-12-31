import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import "../i18n";
import type { Activity, PowerPeaks } from "../api";
import { ConsistencyHeatmapCard } from "../components/ConsistencyHeatmapCard";
import { IntervalBreakdownCard } from "../components/IntervalBreakdownCard";
import { PersonalRecordsCard } from "../components/PersonalRecordsCard";
import { buildConsistencyHeatmap } from "../lib/consistencyHeatmap";
import { computePersonalRecords } from "../lib/personalRecords";

function makeActivity(overrides: Partial<Activity>): Activity {
  return {
    id: "act-1",
    owner_id: "user-1",
    sport: "running",
    name: "Run",
    start_at: "2026-12-20T08:00:00Z",
    duration_sec: 1200,
    distance_m: 5000,
    tags: [],
    rpe: null,
    interval_rpe: null,
    auto_share_blocked: false,
    auto_share_reason: null,
    exclude_from_analytics: false,
    has_relative_stream: false,
    merged_into_id: null,
    merged_activity_ids: [],
    created_at: "2026-12-20T09:00:00Z",
    ...overrides,
  };
}

describe("Personal records, yearly heatmap, and interval breakdown", () => {
  it("computes running PRs by scope and extracts cycling power peaks", () => {
    const activities: Activity[] = [
      makeActivity({ id: "run-5k-2026", start_at: "2026-06-10T08:00:00Z", distance_m: 5050, duration_sec: 1212 }),
      makeActivity({ id: "run-5k-2025", start_at: "2025-05-10T08:00:00Z", distance_m: 5000, duration_sec: 1140 }),
      makeActivity({ id: "run-excluded", start_at: "2026-07-01T08:00:00Z", distance_m: 5000, duration_sec: 900, exclude_from_analytics: true }),
    ];
    const peaks: PowerPeaks = {
      days: 90,
      windows_sec: [5, 15, 60, 300, 1200, 3600],
      power_watts: [900, 750, 480, 340, 290, 260],
      extended_windows_sec: [1, 5, 15, 30, 60, 120, 300, 480, 600, 1200, 2400, 3600, 5400],
      extended_power_watts: [1000, 900, 750, 600, 480, 400, 340, 320, 310, 290, 275, 260, null],
      peak_activity_ids: [null, "ride-1", null, null, "ride-2", null, "ride-3", null, null, "ride-4", null, "ride-5", null],
      weight_kg: 72,
      activities: 5,
      samples: 18000,
    };

    const season = computePersonalRecords(activities, peaks, "2026-12-31", "season");
    const fiveKSeason = season.running.find((r) => r.key === "5k")!;
    expect(fiveKSeason.activityId).toBe("run-5k-2026");
    expect(fiveKSeason.timeSec).toBe(1200);
    expect(season.running.find((r) => r.key === "10k")!.timeSec).toBeNull();
    expect(season.cycling.find((c) => c.key === "20m")!.watts).toBe(290);

    const allTime = computePersonalRecords(activities, peaks, "2026-12-31", "all");
    expect(allTime.running.find((r) => r.key === "5k")!.activityId).toBe("run-5k-2025");

    render(
      <PersonalRecordsCard
        records={season}
        scope="season"
        onScopeChange={() => {}}
        powerUnit="w"
        weightKg={72}
        locale="en"
      />,
    );
    expect(screen.getByText("20:00")).toBeTruthy();
    expect(screen.getByText("290 W")).toBeTruthy();
  });

  it("builds a 52-week consistency heatmap with weekly streaks", () => {
    const activities: Activity[] = [
      makeActivity({ id: "a1", start_at: "2026-12-30T08:00:00Z", duration_sec: 3600 }),
      makeActivity({ id: "a2", start_at: "2026-12-22T08:00:00Z", duration_sec: 5400 }),
      makeActivity({ id: "a3", start_at: "2026-12-15T08:00:00Z", duration_sec: 1800 }),
    ];
    const model = buildConsistencyHeatmap(activities, "2026-12-31", 52);
    expect(model.weeks).toHaveLength(52);
    expect(model.activeDays).toBe(3);
    expect(model.currentWeekStreak).toBe(3);
    expect(model.bestWeekStreak).toBe(3);
    expect(model.totalHours).toBe(3);

    render(<ConsistencyHeatmapCard model={model} locale="en" />);
    expect(screen.getByRole("grid")).toBeTruthy();
  });

  it("renders plan-vs-actual interval breakdown table", () => {
    render(
      <IntervalBreakdownCard
        breakdown={{
          workout_id: "w-1",
          workout_name: "4x5m Threshold",
          sport: "cycling",
          overall_in_zone_pct: 88.4,
          steps: [
            {
              index: 1,
              label: "#1/4 · 5m Z4",
              is_rest: false,
              start_sec: 600,
              planned_duration_sec: 300,
              actual_samples: 300,
              target_channel: "power",
              target_min: 240,
              target_max: 260,
              target_label: "240–260 W",
              avg_power_w: 251,
              avg_hr_bpm: 168,
              avg_pace_sec_km: null,
              in_zone_pct: 92,
              status: "hit",
            },
          ],
        }}
      />,
    );
    expect(screen.getByText("4x5m Threshold")).toBeTruthy();
    expect(screen.getByText("251 W · 168 bpm")).toBeTruthy();
    expect(screen.getByText("92%")).toBeTruthy();
  });
});
