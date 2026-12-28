/**
 * Pure data model for the Endurance Hunters animated video recap builder.
 *
 * Computes yearly and monthly summaries, earned achievements, streaks,
 * human-scale comparisons, and scene timelines strictly from recorded workout
 * facts. Missing metrics remain null and are never fabricated as zeros.
 */

import { distances, milestones, records, type Fact } from "./year";
import type { Scene } from "./components/awardArt";

export type VideoFormat = "9x16" | "4x5";
export type VideoTheme = "sun" | "night";
export type VideoPace = 0.75 | 1 | 1.3 | 1.7;
export type VideoAudioTrack = "silent" | "pulse" | "sprint" | "horizon";
export type VideoPreset = "balanced" | "fast" | "medals";

export type VideoSceneId =
  | "intro"
  | "metrics"
  | "ring"
  | "peaks"
  | "streak"
  | "medals"
  | "compare"
  | "outro";

export type PeriodOption = {
  id: string; // "2026" or "2026-12"
  kind: "year" | "month";
  year: number;
  month?: number; // 1..12
  count: number;
};

export type SportShare = {
  sport: string;
  count: number;
  meters: number | null;
  seconds: number | null;
  pct: number;
  color: string;
};

export type RecapAchievement = {
  id: string;
  kind: string;
  scene: Scene;
  level: number;
  target: number;
  value: number;
  isRecord?: boolean;
  previousMeters?: number;
  day?: string;
};

export type RecapComparisonKind = "marathons" | "hours" | "activeShare";

export type RecapComparison = {
  id: RecapComparisonKind;
  value: number;
  detailValue: number;
};

export type RecapStreak = {
  weeks: number;
  start: string;
  end: string;
  sessions: number;
  seconds: number | null;
};

export type PeriodRecapData = {
  period: PeriodOption;
  count: number;
  days: number;
  totalCalendarDays: number;
  meters: number | null;
  seconds: number | null;
  partial: boolean;
  hasPrivate: boolean;
  publicCount: number;
  daily: number[];
  buckets: number[];
  peakIndex: number;
  peakCount: number;
  sports: SportShare[];
  streak: RecapStreak | null;
  achievements: RecapAchievement[];
  comparisons: RecapComparison[];
};

export type SceneConfig = {
  id: VideoSceneId;
  enabled: boolean;
  baseDur: number;
};

export type TimelineSegment = {
  scene: SceneConfig;
  start: number;
  end: number;
  dur: number;
};

export type VideoTimeline = {
  segments: TimelineSegment[];
  total: number;
  status: "short" | "ideal" | "long";
};

export type MetricToggles = {
  sessions: boolean;
  distance: boolean;
  hours: boolean;
  sports: boolean;
};

const DAY_MS = 86_400_000;

const SCENE_FOR_KIND: Record<string, Scene> = {
  run: "run",
  bike: "ride",
  swim: "swim",
  weeks: "week",
  sessions: "finish",
  days: "week",
  special: "finish",
  totalRun: "run",
  totalBike: "ride",
  totalSwim: "swim",
};

const SPORT_COLORS: Record<string, string> = {
  run: "#ff644c",
  bike: "#ffb84d",
  swim: "#20bbdc",
  nordic_ski: "#6ad1ff",
  rowing: "#a687ff",
  other: "#26cfad",
};

export const DEFAULT_SCENES: readonly SceneConfig[] = [
  { id: "intro", enabled: true, baseDur: 2.5 },
  { id: "metrics", enabled: true, baseDur: 3.8 },
  { id: "ring", enabled: true, baseDur: 3.8 },
  { id: "peaks", enabled: false, baseDur: 3.6 },
  { id: "streak", enabled: true, baseDur: 3.2 },
  { id: "medals", enabled: true, baseDur: 5.0 },
  { id: "compare", enabled: false, baseDur: 3.6 },
  { id: "outro", enabled: true, baseDur: 2.5 },
];

export const DEFAULT_METRIC_TOGGLES: MetricToggles = {
  sessions: true,
  distance: true,
  hours: true,
  sports: true,
};

/** Resolve the public Endurance Hunters domain shown on every frame. */
export function resolveServiceDomain(hostname?: string): string {
  const host = (hostname ?? (typeof window !== "undefined" ? window.location.hostname : "")).toLowerCase();
  if (host === "endurance-hunters.ru" || host.endsWith(".endurance-hunters.ru")) {
    return "endurance-hunters.ru";
  }
  return "endurance-hunters.org";
}

/** List available yearly and monthly periods present in the workout history, newest first. */
export function availablePeriods(history: Fact[]): PeriodOption[] {
  const years = new Map<number, number>();
  const months = new Map<string, { year: number; month: number; count: number }>();

  for (const row of history) {
    const y = Number(row.day.slice(0, 4));
    const m = Number(row.day.slice(5, 7));
    if (!Number.isFinite(y) || y < 1970) continue;
    years.set(y, (years.get(y) ?? 0) + 1);
    if (Number.isFinite(m) && m >= 1 && m <= 12) {
      const key = `${y}-${String(m).padStart(2, "0")}`;
      const existing = months.get(key);
      if (existing) existing.count += 1;
      else months.set(key, { year: y, month: m, count: 1 });
    }
  }

  const yearOpts: PeriodOption[] = [...years.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([year, count]) => ({ id: String(year), kind: "year", year, count }));

  const monthOpts: PeriodOption[] = [...months.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 12)
    .map(([id, info]) => ({ id, kind: "month", year: info.year, month: info.month, count: info.count }));

  return [...yearOpts, ...monthOpts];
}

function isoDate(dayNumber: number): string {
  return new Date(dayNumber * DAY_MS).toISOString().slice(0, 10);
}

function mondayDay(dayNumber: number): number {
  return Math.floor((dayNumber + 3) / 7) * 7 - 3;
}

function computeBestStreak(rows: Fact[]): RecapStreak | null {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day));
  let best: RecapStreak | null = null;
  let curStart = 0;
  let curEnd = 0;
  let curWeeks = 0;
  let curSessions = 0;
  let curSeconds: number | null = null;
  let lastMonday = Number.NEGATIVE_INFINITY;

  const commit = () => {
    if (curWeeks <= 0) return;
    if (!best || curWeeks > best.weeks || (curWeeks === best.weeks && curSessions > best.sessions)) {
      best = {
        weeks: curWeeks,
        start: isoDate(curStart),
        end: isoDate(curEnd),
        sessions: curSessions,
        seconds: curSeconds,
      };
    }
  };

  for (const row of sorted) {
    const d = Math.floor(Date.parse(row.day) / DAY_MS);
    if (!Number.isFinite(d)) continue;
    const wk = mondayDay(d);
    if (wk > lastMonday + 7) {
      commit();
      curStart = wk;
      curEnd = wk + 6;
      curWeeks = 1;
      curSessions = 0;
      curSeconds = null;
    } else if (wk !== lastMonday) {
      curWeeks += 1;
      curEnd = wk + 6;
    }
    lastMonday = wk;
    curSessions += 1;
    if (row.seconds != null) {
      curSeconds = (curSeconds ?? 0) + row.seconds;
    }
  }
  commit();
  return best;
}

function sumMetric(rows: Fact[], key: "meters" | "seconds"): number | null {
  let sum: number | null = null;
  for (const row of rows) {
    const val = row[key];
    if (val != null) sum = (sum ?? 0) + val;
  }
  return sum;
}

/**
 * Compute sport shares covering 100% of rows in the period.
 * Uses duration weights ONLY when every workout has a known positive duration,
 * otherwise falls back to session count so missing durations never become zero.
 * Groups overflow beyond 3 sports into a single "other" bucket so the bar sums to 100%.
 */
function computeSports(rows: Fact[]): SportShare[] {
  if (!rows.length) return [];
  const map = new Map<string, { count: number; meters: number | null; seconds: number | null }>();
  for (const row of rows) {
    const key = row.sport || "other";
    const entry = map.get(key) ?? { count: 0, meters: null, seconds: null };
    entry.count += 1;
    if (row.meters != null) entry.meters = (entry.meters ?? 0) + row.meters;
    if (row.seconds != null) entry.seconds = (entry.seconds ?? 0) + row.seconds;
    map.set(key, entry);
  }

  const allHaveSeconds = rows.every(r => r.seconds != null && r.seconds > 0);
  const weightOf = (info: { count: number; seconds: number | null }) =>
    allHaveSeconds ? (info.seconds ?? 0) : info.count;
  const totalWeight = [...map.values()].reduce((acc, s) => acc + weightOf(s), 0);

  const sorted = [...map.entries()].sort((a, b) => weightOf(b[1]) - weightOf(a[1]));

  // Keep top 2 + merged "other" when >3 distinct sports so total always covers 100%.
  let grouped: [string, { count: number; meters: number | null; seconds: number | null }][];
  if (sorted.length <= 3) {
    grouped = sorted;
  } else {
    const head = sorted.slice(0, 2);
    const tail = sorted.slice(2);
    const otherAcc = { count: 0, meters: null as number | null, seconds: null as number | null };
    for (const [, info] of tail) {
      otherAcc.count += info.count;
      if (info.meters != null) otherAcc.meters = (otherAcc.meters ?? 0) + info.meters;
      if (info.seconds != null) otherAcc.seconds = (otherAcc.seconds ?? 0) + info.seconds;
    }
    const existingOther = head.findIndex(([k]) => k === "other");
    if (existingOther >= 0) {
      const merged = head[existingOther][1];
      merged.count += otherAcc.count;
      if (otherAcc.meters != null) merged.meters = (merged.meters ?? 0) + otherAcc.meters;
      if (otherAcc.seconds != null) merged.seconds = (merged.seconds ?? 0) + otherAcc.seconds;
      grouped = head;
    } else {
      grouped = [...head, ["other", otherAcc]];
    }
  }

  // Largest-remainder rounding so percentages sum to exactly 100%.
  const exact = grouped.map(([, info]) => (weightOf(info) / Math.max(1, totalWeight)) * 100);
  const floors = exact.map(v => Math.floor(v));
  let remainder = 100 - floors.reduce((a, b) => a + b, 0);
  const order = exact
    .map((v, i) => ({ i, frac: v - floors[i] }))
    .sort((a, b) => b.frac - a.frac);
  for (let k = 0; k < order.length && remainder > 0; k++) {
    floors[order[k].i] += 1;
    remainder -= 1;
  }

  return grouped.map(([sport, info], idx) => ({
    sport,
    count: info.count,
    meters: info.meters,
    seconds: info.seconds,
    pct: floors[idx],
    color: SPORT_COLORS[sport] ?? SPORT_COLORS.other,
  }));
}

function buildAchievements(
  allRows: Fact[],
  periodRows: Fact[],
  periodPrefix: string,
  periodEndDay: string,
  publicOnlyHistory: boolean,
): RecapAchievement[] {
  const sourcePeriod = publicOnlyHistory ? periodRows.filter(r => r.share) : periodRows;
  // Never borrow achievements from other periods if the selected period has no allowed workouts.
  if (!sourcePeriod.length) return [];

  const sourceAllUpToPeriod = (publicOnlyHistory ? allRows.filter(r => r.share) : allRows)
    .filter(r => r.day <= periodEndDay)
    .sort((a, b) => a.day.localeCompare(b.day));

  const earnedPeriod = milestones(sourcePeriod).filter(m => m.value != null && m.value >= m.target);
  const indexInKind = new Map<string, number>();
  const result: RecapAchievement[] = [];

  // Keep highest level per distance/cumulative kind so the picker stays crisp and meaningful.
  const bestByKind = new Map<string, (typeof earnedPeriod)[number] & { level: number }>();
  for (const item of earnedPeriod) {
    const idx = (indexInKind.get(item.kind) ?? 0) + 1;
    indexInKind.set(item.kind, idx);
    if (item.kind === "special") {
      result.push({
        id: item.id,
        kind: item.kind,
        scene: SCENE_FOR_KIND[item.kind] ?? "finish",
        level: idx,
        target: item.target,
        value: item.value ?? item.target,
      });
    } else {
      bestByKind.set(item.kind, { ...item, level: idx });
    }
  }

  for (const item of bestByKind.values()) {
    result.push({
      id: item.id,
      kind: item.kind,
      scene: SCENE_FOR_KIND[item.kind] ?? "finish",
      level: item.level,
      target: item.target,
      value: item.value ?? item.target,
    });
  }

  // Only award a personal distance record if it genuinely set the all-time best (up to this period)
  // on a day inside the selected period, accounting for all preceding allowed history.
  const historicalRecords = records(sourceAllUpToPeriod);
  for (const rec of historicalRecords) {
    if (!rec.best?.meters) continue;
    if (!rec.best.day.startsWith(periodPrefix)) continue;
    const sport = rec.sport;
    const targetList = distances[sport];
    const lvl = Math.max(1, targetList.filter(t => (rec.best?.meters ?? 0) >= t).length);
    result.unshift({
      id: `record_${sport}`,
      kind: sport,
      scene: SCENE_FOR_KIND[sport] ?? "finish",
      level: lvl,
      target: rec.best.meters,
      value: rec.best.meters,
      isRecord: true,
      previousMeters: rec.previous,
      day: rec.best.day,
    });
  }

  return result.slice(0, 10);
}

function buildComparisons(
  meters: number | null,
  seconds: number | null,
  days: number,
  totalCalendarDays: number,
): RecapComparison[] {
  const list: RecapComparison[] = [];
  if (meters != null && meters >= 10_000) {
    list.push({
      id: "marathons",
      value: Math.round((meters / 42_195) * 10) / 10,
      detailValue: Math.round(meters / 1000),
    });
  }
  if (seconds != null && seconds >= 7_200) {
    list.push({
      id: "hours",
      value: Math.round((seconds / 86_400) * 10) / 10,
      detailValue: Math.round((seconds / 3600) * 10) / 10,
    });
  }
  if (days > 0 && totalCalendarDays > 0) {
    list.push({
      id: "activeShare",
      value: Math.max(1, Math.round((days / totalCalendarDays) * 100)),
      detailValue: days,
    });
  }
  return list;
}

/** Build the complete recap payload for a chosen yearly or monthly period. */
export function buildPeriodRecap(history: Fact[], period: PeriodOption, safeOnly: boolean): PeriodRecapData {
  const prefix = period.kind === "year"
    ? `${period.year}-`
    : `${period.year}-${String(period.month ?? 1).padStart(2, "0")}-`;

  const allInPeriod = history.filter(r => r.day.startsWith(prefix));
  const publicInPeriod = allInPeriod.filter(r => r.share);
  const rows = safeOnly ? publicInPeriod : allInPeriod;

  let startUtc: number;
  let totalCalendarDays: number;
  let buckets: number[];
  let periodEndDay: string;

  if (period.kind === "year") {
    startUtc = Date.UTC(period.year, 0, 1);
    totalCalendarDays = Math.round((Date.UTC(period.year + 1, 0, 1) - startUtc) / DAY_MS);
    buckets = Array<number>(12).fill(0);
    periodEndDay = `${period.year}-12-31`;
  } else {
    const mIdx = (period.month ?? 1) - 1;
    startUtc = Date.UTC(period.year, mIdx, 1);
    totalCalendarDays = Math.round((Date.UTC(period.year, mIdx + 1, 1) - startUtc) / DAY_MS);
    buckets = Array<number>(Math.ceil(totalCalendarDays / 7)).fill(0);
    periodEndDay = `${period.year}-${String(period.month ?? 1).padStart(2, "0")}-${String(totalCalendarDays).padStart(2, "0")}`;
  }

  const daily = Array<number>(totalCalendarDays).fill(0);
  const uniqueDays = new Set<string>();

  for (const row of rows) {
    uniqueDays.add(row.day);
    const dayIdx = Math.floor((Date.parse(row.day) - startUtc) / DAY_MS);
    if (dayIdx >= 0 && dayIdx < totalCalendarDays) {
      daily[dayIdx] += 1;
      if (period.kind === "year") {
        const m = Number(row.day.slice(5, 7)) - 1;
        if (m >= 0 && m < 12) buckets[m] += 1;
      } else {
        const w = Math.floor(dayIdx / 7);
        if (w >= 0 && w < buckets.length) buckets[w] += 1;
      }
    }
  }

  let peakIndex = 0;
  let peakCount = 0;
  buckets.forEach((n, idx) => {
    if (n > peakCount) {
      peakCount = n;
      peakIndex = idx;
    }
  });

  const hasPrivateInPeriod = publicInPeriod.length < allInPeriod.length;
  // Any shareable reel (either safeOnly or a period with no private rows) must filter
  // the entire historical record ledger to public workouts so prior private rows never leak deltas.
  const publicOnlyHistory = safeOnly || !hasPrivateInPeriod;

  const meters = sumMetric(rows, "meters");
  const seconds = sumMetric(rows, "seconds");
  const streak = computeBestStreak(rows);
  const achievements = buildAchievements(history, allInPeriod, prefix, periodEndDay, publicOnlyHistory);
  const comparisons = buildComparisons(meters, seconds, uniqueDays.size, totalCalendarDays);

  return {
    period,
    count: rows.length,
    days: uniqueDays.size,
    totalCalendarDays,
    meters,
    seconds,
    partial: rows.some(r => r.meters == null || r.seconds == null),
    hasPrivate: hasPrivateInPeriod,
    publicCount: publicInPeriod.length,
    daily,
    buckets,
    peakIndex,
    peakCount,
    sports: computeSports(rows),
    streak,
    achievements,
    comparisons,
  };
}

/** Check whether a scene has non-empty user-selected data to display. */
export function isScenePlayable(
  sceneId: VideoSceneId,
  data: PeriodRecapData,
  metricToggles: MetricToggles,
  selectedMedalCount: number,
  selectedCompareCount: number,
): boolean {
  if (data.count <= 0) return false;
  switch (sceneId) {
    case "metrics":
      return Boolean(
        metricToggles.sessions ||
          (metricToggles.distance && data.meters != null && data.meters > 0) ||
          (metricToggles.hours && data.seconds != null && data.seconds > 0) ||
          (metricToggles.sports && data.sports.length > 0),
      );
    case "streak":
      return data.streak !== null;
    case "medals":
      return selectedMedalCount > 0;
    case "compare":
      return selectedCompareCount > 0;
    default:
      return true;
  }
}

/** Calculate the exact duration in seconds of a single scene given selected items and pace. */
export function computeSceneDuration(
  scene: SceneConfig,
  pace: VideoPace,
  selectedMedalCount: number,
  selectedCompareCount: number,
): number {
  let base = scene.baseDur;
  if (scene.id === "medals") {
    const count = Math.max(1, selectedMedalCount);
    base = 1.6 + count * 1.15;
  } else if (scene.id === "compare") {
    const count = Math.max(1, selectedCompareCount);
    base = 1.5 + count * 0.95;
  }
  return Math.round(base * pace * 10) / 10;
}

/** Build the ordered timeline of active playable scenes and classify total duration. */
export function buildVideoTimeline(
  scenes: readonly SceneConfig[],
  pace: VideoPace,
  selectedMedalCount: number,
  selectedCompareCount: number,
  availability?: { data: PeriodRecapData; metricToggles: MetricToggles },
): VideoTimeline {
  const active = scenes.filter(s => {
    if (!s.enabled) return false;
    if (!availability) return true;
    return isScenePlayable(s.id, availability.data, availability.metricToggles, selectedMedalCount, selectedCompareCount);
  });

  let cursor = 0;
  const segments: TimelineSegment[] = active.map(scene => {
    const dur = computeSceneDuration(scene, pace, selectedMedalCount, selectedCompareCount);
    const seg: TimelineSegment = { scene, start: cursor, end: Math.round((cursor + dur) * 10) / 10, dur };
    cursor = seg.end;
    return seg;
  });
  const total = cursor;
  const status: VideoTimeline["status"] = total < 10 ? "short" : total <= 30 ? "ideal" : "long";
  return { segments, total, status };
}

/** Return the scene enablement and pace for one of the quick presets. */
export function applyVideoPreset(
  scenes: readonly SceneConfig[],
  preset: VideoPreset,
): { scenes: SceneConfig[]; pace: VideoPace } {
  const map: Record<VideoPreset, { pace: VideoPace; on: VideoSceneId[] }> = {
    balanced: { pace: 1, on: ["intro", "metrics", "ring", "streak", "medals", "outro"] },
    fast: { pace: 0.75, on: ["intro", "metrics", "ring", "medals", "outro"] },
    medals: { pace: 1, on: ["intro", "medals", "compare", "outro"] },
  };
  const cfg = map[preset];
  return {
    pace: cfg.pace,
    scenes: scenes.map(s => ({ ...s, enabled: cfg.on.includes(s.id) })),
  };
}
