import { describe, expect, it } from "vitest";
import type { Activity, ThresholdVersion } from "../api";
import { computeRacePredictions } from "../lib/racePrediction";

function runActivity(overrides: Partial<Activity> = {}): Activity {
  return {
    id: "act-1",
    owner_id: "user-1",
    sport: "running",
    name: "10K Tempo",
    start_at: "2026-12-20T08:00:00Z",
    duration_sec: 2700,
    distance_m: 10000,
    tags: [],
    rpe: null,
    interval_rpe: null,
    auto_share_blocked: false,
    auto_share_reason: null,
    exclude_from_analytics: false,
    has_relative_stream: false,
    merged_into_id: null,
    merged_activity_ids: [],
    created_at: "2026-12-20T08:00:00Z",
    ...overrides,
  };
}

describe("computeRacePredictions", () => {
  it("returns null when no eligible running activity or threshold pace exists", () => {
    expect(computeRacePredictions([], [], "2026-12-31")).toBeNull();
    // Cycling activity is ignored
    expect(
      computeRacePredictions(
        [runActivity({ sport: "cycling", distance_m: 40000, duration_sec: 3600 })],
        [],
        "2026-12-31",
      ),
    ).toBeNull();
    // Excluded or too short runs are ignored
    expect(
      computeRacePredictions(
        [
          runActivity({ exclude_from_analytics: true }),
          runActivity({ id: "short", distance_m: 2000, duration_sec: 480 }),
        ],
        [],
        "2026-12-31",
      ),
    ).toBeNull();
  });

  it("picks the fastest valid recent run and computes Riegel 1.06 estimates", () => {
    const slow = runActivity({ id: "slow", distance_m: 10000, duration_sec: 3000 });
    const fast = runActivity({ id: "fast", distance_m: 10000, duration_sec: 2700, name: "Fast 10K" });
    const old = runActivity({ id: "old", distance_m: 10000, duration_sec: 2200, start_at: "2026-01-01T08:00:00Z" });

    const res = computeRacePredictions([slow, fast, old], [], "2026-12-31");
    expect(res).not.toBeNull();
    expect(res?.source).toBe("activity");
    expect(res?.basisName).toBe("Fast 10K");
    expect(res?.estimates).toHaveLength(4);
    const est10k = res?.estimates.find(e => e.key === "10k");
    const estHm = res?.estimates.find(e => e.key === "hm");
    const estMar = res?.estimates.find(e => e.key === "marathon");
    expect(est10k?.timeSec).toBe(2700);
    // 2700 * (21.0975/10)^1.06 = 5957 -> rounded to 10s = 5960
    expect(estHm?.timeSec).toBe(5960);
    expect(estMar?.timeSec).toBeGreaterThan(12000);
  });

  it("falls back to latest threshold_pace_sec_km when no recent runs exist", () => {
    const thresholds: ThresholdVersion[] = [
      {
        id: "th-1",
        metric: "threshold_pace_sec_km",
        value: 270,
        effective_from: "2026-12-01",
        created_at: "2026-12-01T08:00:00Z",
      },
    ];
    const res = computeRacePredictions([], thresholds, "2026-12-31");
    expect(res?.source).toBe("threshold");
    expect(res?.basisDurationSec).toBe(3600);
    expect(res?.estimates.find(e => e.key === "10k")?.timeSec).toBeLessThan(2700);
  });
});
