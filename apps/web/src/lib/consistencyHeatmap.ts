import { normalizeSport, type SportGroup } from "../analyticsCards";
import type { Activity } from "../api";

export type HeatmapLevel = 0 | 1 | 2 | 3 | 4;

export type HeatmapDay = {
  date: string;
  durationSec: number;
  activityCount: number;
  primarySport: SportGroup | null;
  level: HeatmapLevel;
  isToday: boolean;
  isFuture: boolean;
};

export type HeatmapWeek = {
  weekStart: string;
  days: HeatmapDay[];
  activeDays: number;
};

export type ConsistencyHeatmapModel = {
  weeks: HeatmapWeek[];
  activeDays: number;
  totalDays: number;
  totalActivities: number;
  totalHours: number;
  currentWeekStreak: number;
  bestWeekStreak: number;
  hasAnyActivity: boolean;
};

function parseIsoUtc(iso: string): Date {
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1));
}

function formatIsoUtc(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function addDaysUtc(dt: Date, days: number): Date {
  return new Date(dt.getTime() + days * 86400 * 1000);
}

function durationLevel(durationSec: number, count: number): HeatmapLevel {
  if (count <= 0) return 0;
  if (durationSec < 1800) return 1;
  if (durationSec < 3600) return 2;
  if (durationSec < 7200) return 3;
  return 4;
}

export function buildConsistencyHeatmap(
  activities: Activity[],
  todayIso: string,
  weeksCount = 52,
): ConsistencyHeatmapModel {
  const todayKey = todayIso.slice(0, 10);
  const todayDate = parseIsoUtc(todayKey);
  // Monday = 0, Sunday = 6
  const dow = (todayDate.getUTCDay() + 6) % 7;
  const currentWeekMonday = addDaysUtc(todayDate, -dow);
  const startMonday = addDaysUtc(currentWeekMonday, -(weeksCount - 1) * 7);

  const byDay = new Map<
    string,
    { durationSec: number; count: number; sportDur: Map<SportGroup, number> }
  >();

  for (const a of activities) {
    if (a.exclude_from_analytics || !a.start_at) continue;
    const dayKey = a.start_at.slice(0, 10);
    const dur = a.duration_sec != null && a.duration_sec > 0 ? a.duration_sec : 0;
    const sport = normalizeSport(a.sport);
    const entry = byDay.get(dayKey) ?? {
      durationSec: 0,
      count: 0,
      sportDur: new Map<SportGroup, number>(),
    };
    entry.durationSec += dur;
    entry.count += 1;
    entry.sportDur.set(sport, (entry.sportDur.get(sport) ?? 0) + Math.max(dur, 1));
    byDay.set(dayKey, entry);
  }

  const weeks: HeatmapWeek[] = [];
  let activeDays = 0;
  let totalDays = 0;
  let totalActivities = 0;
  let totalDurationSec = 0;

  for (let w = 0; w < weeksCount; w++) {
    const weekStartDate = addDaysUtc(startMonday, w * 7);
    const days: HeatmapDay[] = [];
    let weekActive = 0;

    for (let d = 0; d < 7; d++) {
      const cellDate = addDaysUtc(weekStartDate, d);
      const iso = formatIsoUtc(cellDate);
      const isFuture = iso > todayKey;
      const isToday = iso === todayKey;
      const agg = !isFuture ? byDay.get(iso) : undefined;

      let primarySport: SportGroup | null = null;
      if (agg) {
        let bestDur = -1;
        for (const [sp, spDur] of agg.sportDur.entries()) {
          if (spDur > bestDur) {
            bestDur = spDur;
            primarySport = sp;
          }
        }
      }

      const count = agg?.count ?? 0;
      const dur = agg?.durationSec ?? 0;
      if (!isFuture) {
        totalDays += 1;
        if (count > 0) {
          activeDays += 1;
          weekActive += 1;
          totalActivities += count;
          totalDurationSec += dur;
        }
      }

      days.push({
        date: iso,
        durationSec: dur,
        activityCount: count,
        primarySport,
        level: isFuture ? 0 : durationLevel(dur, count),
        isToday,
        isFuture,
      });
    }

    weeks.push({
      weekStart: formatIsoUtc(weekStartDate),
      days,
      activeDays: weekActive,
    });
  }

  let bestWeekStreak = 0;
  let runningStreak = 0;
  for (const wk of weeks) {
    if (wk.activeDays > 0) {
      runningStreak += 1;
      if (runningStreak > bestWeekStreak) bestWeekStreak = runningStreak;
    } else {
      runningStreak = 0;
    }
  }

  // Current streak: count backwards from current week; if current week has 0 so far,
  // allow streak to continue from last week so Monday morning doesn't break a streak.
  let currentWeekStreak = 0;
  let idx = weeks.length - 1;
  if (idx >= 0 && weeks[idx].activeDays === 0) {
    idx -= 1;
  }
  while (idx >= 0 && weeks[idx].activeDays > 0) {
    currentWeekStreak += 1;
    idx -= 1;
  }

  return {
    weeks,
    activeDays,
    totalDays,
    totalActivities,
    totalHours: Math.round((totalDurationSec / 3600) * 10) / 10,
    currentWeekStreak,
    bestWeekStreak,
    hasAnyActivity: totalActivities > 0,
  };
}
