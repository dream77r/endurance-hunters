import { latestThresholds, normalizeSport } from "../analyticsCards";
import type { Activity, ThresholdVersion } from "../api";

export const RACE_DISTANCES_M = [
  { key: "5k", meters: 5000, km: 5 },
  { key: "10k", meters: 10000, km: 10 },
  { key: "hm", meters: 21097.5, km: 21.0975 },
  { key: "marathon", meters: 42195, km: 42.195 },
] as const;

export type RaceDistanceKey = (typeof RACE_DISTANCES_M)[number]["key"];

export type RaceEstimate = {
  key: RaceDistanceKey;
  km: number;
  timeSec: number;
  paceSecKm: number;
};

export type RacePredictionResult = {
  source: "activity" | "threshold";
  basisDate: string;
  basisDistanceM: number;
  basisDurationSec: number;
  basisName: string | null;
  estimates: RaceEstimate[];
};

const RIEGEL_EXPONENT = 1.06;
const MIN_ACTIVITY_DISTANCE_M = 3000;
const MIN_ACTIVITY_DURATION_SEC = 600;
const LOOKBACK_DAYS = 180;

function daysBetween(olderIso: string, newerIso: string): number | null {
  const a = Date.parse(olderIso.slice(0, 10) + "T00:00:00Z");
  const b = Date.parse(newerIso.slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

function riegelSeconds(fromMeters: number, fromSeconds: number, toMeters: number): number {
  const raw = fromSeconds * (toMeters / fromMeters) ** RIEGEL_EXPONENT;
  return Math.round(raw / 10) * 10;
}

function buildEstimates(fromMeters: number, fromSeconds: number): RaceEstimate[] {
  return RACE_DISTANCES_M.map(({ key, meters, km }) => {
    const timeSec = riegelSeconds(fromMeters, fromSeconds, meters);
    return { key, km, timeSec, paceSecKm: timeSec / km };
  });
}

/**
 * Deterministic Riegel (1.06) race-time forecast from recent running activities
 * (last 180 days, >=3 km, >=10 min, not excluded from analytics) or, when none
 * exist, from the latest confirmed threshold pace (treated as a 60-min effort).
 * Returns null when no valid running basis is available.
 */
export function computeRacePredictions(
  activities: Activity[],
  thresholds: ThresholdVersion[],
  todayIso: string,
): RacePredictionResult | null {
  let best: { activity: Activity; eq10k: number } | null = null;

  for (const item of activities) {
    if (item.exclude_from_analytics) continue;
    if (normalizeSport(item.sport) !== "run") continue;
    const dist = item.distance_m;
    const dur = item.duration_sec;
    if (typeof dist !== "number" || !Number.isFinite(dist) || dist < MIN_ACTIVITY_DISTANCE_M) continue;
    if (typeof dur !== "number" || !Number.isFinite(dur) || dur < MIN_ACTIVITY_DURATION_SEC) continue;
    const dateStr = item.start_at?.slice(0, 10) ?? "";
    const age = daysBetween(dateStr, todayIso);
    if (age === null || age < -1 || age > LOOKBACK_DAYS) continue;
    // Ignore implausibly fast GPS glitches (< 2:30/km)
    if (dur / (dist / 1000) < 150) continue;

    const eq10k = dur * (10000 / dist) ** RIEGEL_EXPONENT;
    if (!best || eq10k < best.eq10k) {
      best = { activity: item, eq10k };
    }
  }

  if (best) {
    const a = best.activity;
    const dist = a.distance_m!;
    const dur = a.duration_sec!;
    const basisDate = a.start_at?.slice(0, 10) ?? todayIso;
    return {
      source: "activity",
      basisDate,
      basisDistanceM: dist,
      basisDurationSec: dur,
      basisName: a.name ?? null,
      estimates: buildEstimates(dist, dur),
    };
  }

  const latest = latestThresholds(thresholds, todayIso);
  const pace = latest.threshold_pace_sec_km?.value;
  if (typeof pace === "number" && Number.isFinite(pace) && pace >= 150 && pace <= 900) {
    const durationSec = 3600;
    const distanceM = (durationSec / pace) * 1000;
    return {
      source: "threshold",
      basisDate: latest.threshold_pace_sec_km?.effective_from ?? todayIso,
      basisDistanceM: distanceM,
      basisDurationSec: durationSec,
      basisName: null,
      estimates: buildEstimates(distanceM, durationSec),
    };
  }

  return null;
}
