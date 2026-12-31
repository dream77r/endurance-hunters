import { normalizeSport } from "../analyticsCards";
import type { Activity, PowerPeaks } from "../api";

export type PrScope = "season" | "all";

export type RunningPrKey = "1k" | "5k" | "10k" | "hm" | "marathon";

export type RunningPr = {
  key: RunningPrKey;
  distanceMeters: number;
  timeSec: number | null;
  paceSecKm: number | null;
  activityId: string | null;
  activityDate: string | null;
  activityName: string | null;
};

export type CyclingPowerPrKey = "5s" | "1m" | "5m" | "20m" | "60m";

export type CyclingPowerPr = {
  key: CyclingPowerPrKey;
  windowSec: number;
  watts: number | null;
  activityId: string | null;
};

export type PersonalRecordsSummary = {
  scope: PrScope;
  seasonYear: string;
  running: RunningPr[];
  cycling: CyclingPowerPr[];
  hasAnyRunning: boolean;
  hasAnyCycling: boolean;
};

const RUNNING_TARGETS: ReadonlyArray<{ key: RunningPrKey; meters: number }> = [
  { key: "1k", meters: 1000 },
  { key: "5k", meters: 5000 },
  { key: "10k", meters: 10000 },
  { key: "hm", meters: 21097.5 },
  { key: "marathon", meters: 42195 },
];

const CYCLING_WINDOWS: ReadonlyArray<{ key: CyclingPowerPrKey; sec: number }> = [
  { key: "5s", sec: 5 },
  { key: "1m", sec: 60 },
  { key: "5m", sec: 300 },
  { key: "20m", sec: 1200 },
  { key: "60m", sec: 3600 },
];

const MIN_PACE_SEC_KM = 150; // 2:30/km
const MAX_PACE_SEC_KM = 900; // 15:00/km

export function computePersonalRecords(
  activities: Activity[],
  peaks: PowerPeaks | null,
  todayIso: string,
  scope: PrScope = "season",
): PersonalRecordsSummary {
  const seasonYear = todayIso.slice(0, 4);

  const eligibleRuns = activities.filter((a) => {
    if (a.exclude_from_analytics) return false;
    if (normalizeSport(a.sport) !== "run") return false;
    if (!a.start_at) return false;
    if (scope === "season" && a.start_at.slice(0, 4) !== seasonYear) return false;
    if (a.duration_sec == null || a.duration_sec <= 0) return false;
    if (a.distance_m == null || a.distance_m <= 0) return false;
    const pace = a.duration_sec / (a.distance_m / 1000);
    return Number.isFinite(pace) && pace >= MIN_PACE_SEC_KM && pace <= MAX_PACE_SEC_KM;
  });

  const running: RunningPr[] = RUNNING_TARGETS.map(({ key, meters }) => {
    let best: RunningPr = {
      key,
      distanceMeters: meters,
      timeSec: null,
      paceSecKm: null,
      activityId: null,
      activityDate: null,
      activityName: null,
    };

    const minDist = meters * 0.98;
    const maxDist = meters * 1.15;

    for (const run of eligibleRuns) {
      const dist = run.distance_m!;
      const dur = run.duration_sec!;
      if (dist < minDist || dist > maxDist) continue;
      const normalizedSec = Math.round(dur * (meters / dist));
      if (best.timeSec === null || normalizedSec < best.timeSec) {
        best = {
          key,
          distanceMeters: meters,
          timeSec: normalizedSec,
          paceSecKm: normalizedSec / (meters / 1000),
          activityId: run.id,
          activityDate: run.start_at ? run.start_at.slice(0, 10) : null,
          activityName: run.name,
        };
      }
    }

    return best;
  });

  const extWindows = peaks?.extended_windows_sec ?? peaks?.windows_sec ?? [];
  const extWatts = peaks?.extended_power_watts ?? peaks?.power_watts ?? [];
  const peakIds = peaks?.peak_activity_ids ?? [];

  const cycling: CyclingPowerPr[] = CYCLING_WINDOWS.map(({ key, sec }) => {
    const idx = extWindows.indexOf(sec);
    const rawWatts = idx >= 0 ? extWatts[idx] : null;
    const watts = rawWatts != null && Number.isFinite(rawWatts) && rawWatts > 0 ? rawWatts : null;
    const activityId = idx >= 0 && watts !== null ? (peakIds[idx] ?? null) : null;
    return { key, windowSec: sec, watts, activityId };
  });

  return {
    scope,
    seasonYear,
    running,
    cycling,
    hasAnyRunning: running.some((r) => r.timeSec !== null),
    hasAnyCycling: cycling.some((c) => c.watts !== null),
  };
}
