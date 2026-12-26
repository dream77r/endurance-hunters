/**
 * Pure deterministic period statistics aggregator (week, month, 90 days).
 *
 * Missing measurements remain `null` instead of being replaced with fake zeros.
 * Sport colors follow DESIGN.md so both web cards and Canvas exports share one palette.
 */

import type { Activity } from "./api";
import { localDateKey, normalizeSport, weekStartIso, type SportGroup } from "./analyticsCards";
import type { DailyLoadPoint } from "./components/TrainingLoadChart";
import { isoDayOffset } from "./format";

export type PeriodKind = "week" | "month" | "days90";
export type SharePeriodKind = "week" | "month";

export type PeriodBounds = {
  kind: PeriodKind;
  start: string;
  end: string;
  prevStart: string;
  prevEnd: string;
  days: number;
  offset: number;
};

export type SportBreakdownRow = {
  sport: SportGroup;
  count: number;
  durationSec: number;
  distanceM: number;
  sharePct: number;
};

export type DaySessionSlice = {
  sport: SportGroup;
  minutes: number;
  distanceM: number;
  name: string | null;
};

export type PeriodDayPoint = {
  date: string;
  weekdayShort: string;
  dayOfMonth: number;
  weekdayIndex: number; // 0 = Mon .. 6 = Sun
  minutes: number;
  distanceM: number;
  count: number;
  dominantSport: SportGroup | null;
  sessions: DaySessionSlice[];
  isToday: boolean;
};

export type PeriodWeekBucket = {
  weekStart: string;
  label: string;
  minutes: number;
  distanceM: number;
  count: number;
  dominantSport: SportGroup | null;
};

export type PeriodHighlight = {
  id: string;
  name: string | null;
  sport: SportGroup;
  durationSec: number | null;
  distanceM: number | null;
  date: string;
};

export type PeriodTotals = {
  totalDurationSec: number | null;
  totalDistanceM: number | null;
  activityCount: number;
  activeDays: number;
  avgRpe: number | null;
};

export type PeriodSummaryModel = {
  kind: PeriodKind;
  bounds: PeriodBounds;
  rangeLabel: string;
  shortBadgeLabel: string;
  totals: PeriodTotals;
  previous: PeriodTotals;
  deltaDurationPct: number | null;
  deltaDistancePct: number | null;
  deltaCount: number | null;
  bestStreakDays: number;
  currentStreakDays: number;
  bySport: SportBreakdownRow[];
  days: PeriodDayPoint[];
  weeks: PeriodWeekBucket[];
  longestSession: PeriodHighlight | null;
  hasData: boolean;
};

export const SPORT_COLOR_PALETTE: Record<
  SportGroup,
  { light: string; dark: string; softLight: string; softDark: string }
> = {
  run: { light: "#F06E50", dark: "#F06E50", softLight: "#FFF4F1", softDark: "rgba(240,110,80,0.22)" },
  bike: { light: "#C87D28", dark: "#E59D4B", softLight: "#FDF6EC", softDark: "rgba(229,157,75,0.22)" },
  swim: { light: "#3B7499", dark: "#63A3CC", softLight: "#EFF5F9", softDark: "rgba(99,163,204,0.22)" },
  strength: { light: "#7A5C99", dark: "#A989CC", softLight: "#F5F1F8", softDark: "rgba(169,137,204,0.22)" },
  nordic_ski: { light: "#3C7A8C", dark: "#73B3C4", softLight: "#EEF5F7", softDark: "rgba(115,179,196,0.22)" },
  roller_ski: { light: "#3C7A8C", dark: "#73B3C4", softLight: "#EEF5F7", softDark: "rgba(115,179,196,0.22)" },
  ski_erg: { light: "#3C7A8C", dark: "#73B3C4", softLight: "#EEF5F7", softDark: "rgba(115,179,196,0.22)" },
  alpine_ski: { light: "#3C7A8C", dark: "#73B3C4", softLight: "#EEF5F7", softDark: "rgba(115,179,196,0.22)" },
  backcountry_ski: { light: "#3C7A8C", dark: "#73B3C4", softLight: "#EEF5F7", softDark: "rgba(115,179,196,0.22)" },
  snowboard: { light: "#3C7A8C", dark: "#73B3C4", softLight: "#EEF5F7", softDark: "rgba(115,179,196,0.22)" },
  hockey: { light: "#8A4F6D", dark: "#C18AA8", softLight: "#F7EFF4", softDark: "rgba(193,138,168,0.22)" },
  rowing: { light: "#2F7F6B", dark: "#7ABCA8", softLight: "#EDF6F2", softDark: "rgba(122,188,168,0.22)" },
  crossfit: { light: "#6B6F3F", dark: "#B5B879", softLight: "#F4F4EA", softDark: "rgba(181,184,121,0.24)" },
  other: { light: "#585A66", dark: "#9EA0AE", softLight: "#F4F4F7", softDark: "rgba(158,160,174,0.20)" },
};

function formatIsoDate(year: number, monthIndex: number, day: number): string {
  const date = new Date(Date.UTC(year, monthIndex, day));
  return date.toISOString().slice(0, 10);
}

function monthBounds(year: number, monthIndex: number): { start: string; end: string; days: number } {
  const start = formatIsoDate(year, monthIndex, 1);
  const lastDay = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const end = formatIsoDate(year, monthIndex, lastDay);
  return { start, end, days: lastDay };
}

export function getPeriodBounds(kind: PeriodKind, today: string, offset = 0): PeriodBounds {
  const [year, month] = today.split("-").map(Number);
  if (kind === "week") {
    const start = isoDayOffset(weekStartIso(today), offset * 7);
    const end = isoDayOffset(start, 6);
    const prevStart = isoDayOffset(start, -7);
    const prevEnd = isoDayOffset(start, -1);
    return { kind, start, end, prevStart, prevEnd, days: 7, offset };
  }
  if (kind === "month") {
    const targetMonthIndex = month - 1 + offset;
    const current = monthBounds(year, targetMonthIndex);
    const previous = monthBounds(year, targetMonthIndex - 1);
    return {
      kind,
      start: current.start,
      end: current.end,
      prevStart: previous.start,
      prevEnd: previous.end,
      days: current.days,
      offset,
    };
  }
  // 90 rolling days ending on today shifted by offset * 90
  const end = isoDayOffset(today, offset * 90);
  const start = isoDayOffset(end, -89);
  const prevEnd = isoDayOffset(start, -1);
  const prevStart = isoDayOffset(prevEnd, -89);
  return { kind, start, end, prevStart, prevEnd, days: 90, offset };
}

function weekdayShort(date: string, locale: string): string {
  const label = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(date + "T12:00:00Z"));
  return label.replace(".", "");
}

function capitalize(value: string): string {
  return value ? value[0].toUpperCase() + value.slice(1) : value;
}

export function formatPeriodRangeLabel(bounds: PeriodBounds, locale: string): string {
  const lang = locale.startsWith("en") ? "en-US" : "ru-RU";
  const first = new Date(bounds.start + "T12:00:00Z");
  const last = new Date(bounds.end + "T12:00:00Z");
  if (bounds.kind === "month") {
    const formatted = new Intl.DateTimeFormat(lang, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(first);
    return capitalize(formatted.replace(/\s*г\.?$/, ""));
  }
  const sameMonth =
    first.getUTCFullYear() === last.getUTCFullYear() &&
    first.getUTCMonth() === last.getUTCMonth();
  const monthFmt = new Intl.DateTimeFormat(lang, { month: "short", timeZone: "UTC" });
  if (sameMonth) {
    return `${first.getUTCDate()}–${last.getUTCDate()} ${monthFmt.format(last).replace(".", "")}`;
  }
  const dayFmt = new Intl.DateTimeFormat(lang, { day: "numeric", month: "short", timeZone: "UTC" });
  return `${dayFmt.format(first).replace(".", "")} — ${dayFmt.format(last).replace(".", "")}`;
}

export function formatPeriodShortDuration(
  seconds: number | null,
  units: { hour: string; minute: string },
): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "—";
  const totalMinutes = Math.round(seconds / 60);
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hours > 0 && mins > 0) return `${hours} ${units.hour} ${mins} ${units.minute}`;
  if (hours > 0) return `${hours} ${units.hour}`;
  return `${mins} ${units.minute}`;
}

export function formatDeltaPct(delta: number | null): string | null {
  if (delta == null || !Number.isFinite(delta)) return null;
  const rounded = Math.round(delta);
  if (rounded > 0) return `+${rounded}%`;
  if (rounded < 0) return `−${Math.abs(rounded)}%`;
  return "0%";
}

function summarizeWindow(
  start: string,
  end: string,
  activities: Activity[],
  volume: DailyLoadPoint[],
): {
  totals: PeriodTotals;
  byDate: Map<
    string,
    {
      seconds: number;
      distanceM: number;
      count: number;
      dominantSport: SportGroup | null;
      longestSec: number;
      sessions: Array<DaySessionSlice & { startAt: string }>;
    }
  >;
  bySportMap: Map<SportGroup, { count: number; durationSec: number; distanceM: number }>;
  longestSession: PeriodHighlight | null;
} {
  const byDate = new Map<
    string,
    {
      seconds: number;
      distanceM: number;
      count: number;
      dominantSport: SportGroup | null;
      longestSec: number;
      sessions: Array<DaySessionSlice & { startAt: string }>;
    }
  >();
  const bySportMap = new Map<SportGroup, { count: number; durationSec: number; distanceM: number }>();

  let durationSum = 0;
  let hasDuration = false;
  let distanceSum = 0;
  let hasDistance = false;
  let count = 0;
  let rpeSum = 0;
  let rpeCount = 0;
  let longestSession: PeriodHighlight | null = null;
  const seenIds = new Set<string>();

  for (const activity of activities) {
    if (activity.merged_into_id) continue;
    if (seenIds.has(activity.id)) continue;
    seenIds.add(activity.id);
    const day = localDateKey(activity.start_at);
    if (!day || day < start || day > end) continue;
    count += 1;
    const sport = normalizeSport(activity.sport);
    const sec = activity.duration_sec != null && Number.isFinite(activity.duration_sec) && activity.duration_sec > 0
      ? activity.duration_sec
      : 0;
    const dist = activity.distance_m != null && Number.isFinite(activity.distance_m) && activity.distance_m > 0
      ? activity.distance_m
      : 0;
    if (sec > 0) {
      durationSum += sec;
      hasDuration = true;
    }
    if (dist > 0) {
      distanceSum += dist;
      hasDistance = true;
    }
    if (activity.rpe != null && Number.isFinite(activity.rpe)) {
      rpeSum += activity.rpe;
      rpeCount += 1;
    }

    const sessionSlice = {
      sport,
      minutes: Math.max(1, Math.round(sec / 60)),
      distanceM: dist,
      name: activity.name,
      startAt: activity.start_at ?? "",
    };
    const prevDay = byDate.get(day);
    if (!prevDay) {
      byDate.set(day, {
        seconds: sec,
        distanceM: dist,
        count: 1,
        dominantSport: sport,
        longestSec: sec,
        sessions: [sessionSlice],
      });
    } else {
      prevDay.seconds += sec;
      prevDay.distanceM += dist;
      prevDay.count += 1;
      prevDay.sessions.push(sessionSlice);
      if (sec >= prevDay.longestSec) {
        prevDay.longestSec = sec;
        prevDay.dominantSport = sport;
      }
    }

    const sportRow = bySportMap.get(sport) ?? { count: 0, durationSec: 0, distanceM: 0 };
    sportRow.count += 1;
    sportRow.durationSec += sec;
    sportRow.distanceM += dist;
    bySportMap.set(sport, sportRow);

    if (
      sec > 0 &&
      (!longestSession || sec > (longestSession.durationSec ?? 0))
    ) {
      longestSession = {
        id: activity.id,
        name: activity.name,
        sport,
        durationSec: sec,
        distanceM: dist > 0 ? dist : null,
        date: day,
      };
    }
  }

  // Fallback to recorded-volume daily minutes if a day has volume minutes without activity rows.
  for (const row of volume) {
    if (row.date < start || row.date > end) continue;
    if (row.minutes == null || !Number.isFinite(row.minutes) || row.minutes <= 0) continue;
    if (!byDate.has(row.date)) {
      const sec = row.minutes * 60;
      byDate.set(row.date, {
        seconds: sec,
        distanceM: 0,
        count: 1,
        dominantSport: "other",
        longestSec: sec,
        sessions: [
          {
            sport: "other",
            minutes: Math.max(1, Math.round(row.minutes)),
            distanceM: 0,
            name: null,
            startAt: "",
          },
        ],
      });
      durationSum += sec;
      hasDuration = true;
      count += 1;
    }
  }

  return {
    totals: {
      totalDurationSec: hasDuration ? durationSum : null,
      totalDistanceM: hasDistance ? distanceSum : null,
      activityCount: count,
      activeDays: byDate.size,
      avgRpe: rpeCount > 0 ? Math.round((rpeSum / rpeCount) * 10) / 10 : null,
    },
    byDate,
    bySportMap,
    longestSession,
  };
}

function percentDelta(current: number | null, previous: number | null): number | null {
  if (current == null || previous == null || previous <= 0) return null;
  return ((current - previous) / previous) * 100;
}

export function buildPeriodSummary(
  kind: PeriodKind,
  today: string,
  offset: number,
  activities: Activity[],
  volume: DailyLoadPoint[],
  locale: string,
): PeriodSummaryModel {
  const bounds = getPeriodBounds(kind, today, offset);
  const current = summarizeWindow(bounds.start, bounds.end, activities, volume);
  const prev = summarizeWindow(bounds.prevStart, bounds.prevEnd, activities, volume);

  const days: PeriodDayPoint[] = [];
  for (let i = 0; i < bounds.days; i += 1) {
    const date = isoDayOffset(bounds.start, i);
    const utc = new Date(date + "T12:00:00Z");
    const weekdayIndex = (utc.getUTCDay() + 6) % 7;
    const agg = current.byDate.get(date);
    const sessions: DaySessionSlice[] = agg
      ? [...agg.sessions]
          .sort((a, b) => a.startAt.localeCompare(b.startAt))
          .map(({ sport, minutes, distanceM, name }) => ({ sport, minutes, distanceM, name }))
      : [];
    days.push({
      date,
      weekdayShort: weekdayShort(date, locale),
      dayOfMonth: utc.getUTCDate(),
      weekdayIndex,
      minutes: agg ? Math.round(agg.seconds / 60) : 0,
      distanceM: agg ? agg.distanceM : 0,
      count: agg ? agg.count : 0,
      dominantSport: agg ? agg.dominantSport : null,
      sessions,
      isToday: date === today,
    });
  }

  // Compute streaks inside the period
  let bestStreak = 0;
  let running = 0;
  for (const day of days) {
    if (day.count > 0 || day.minutes > 0) {
      running += 1;
      if (running > bestStreak) bestStreak = running;
    } else {
      running = 0;
    }
  }
  const streakCap = bounds.end < today ? bounds.end : today;
  let currentStreak = 0;
  for (let i = days.length - 1; i >= 0; i -= 1) {
    const day = days[i];
    if (day.date > streakCap) continue;
    if (day.count > 0 || day.minutes > 0) {
      currentStreak += 1;
    } else {
      break;
    }
  }

  // Group into ISO weeks for month / 90d bar charts
  const weekBucketsMap = new Map<
    string,
    { minutes: number; distanceM: number; count: number; sportSec: Map<SportGroup, number> }
  >();
  for (const day of days) {
    const ws = weekStartIso(day.date);
    const bucket = weekBucketsMap.get(ws) ?? {
      minutes: 0,
      distanceM: 0,
      count: 0,
      sportSec: new Map<SportGroup, number>(),
    };
    bucket.minutes += day.minutes;
    bucket.distanceM += day.distanceM;
    bucket.count += day.count;
    if (day.dominantSport && day.minutes > 0) {
      bucket.sportSec.set(
        day.dominantSport,
        (bucket.sportSec.get(day.dominantSport) ?? 0) + day.minutes,
      );
    }
    weekBucketsMap.set(ws, bucket);
  }
  const lang = locale.startsWith("en") ? "en-US" : "ru-RU";
  const shortDayFmt = new Intl.DateTimeFormat(lang, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const weeks: PeriodWeekBucket[] = Array.from(weekBucketsMap.entries()).map(([weekStart, b]) => {
    let dominantSport: SportGroup | null = null;
    let bestMin = 0;
    for (const [sport, mins] of b.sportSec.entries()) {
      if (mins > bestMin) {
        bestMin = mins;
        dominantSport = sport;
      }
    }
    return {
      weekStart,
      label: shortDayFmt.format(new Date(weekStart + "T12:00:00Z")).replace(".", ""),
      minutes: b.minutes,
      distanceM: b.distanceM,
      count: b.count,
      dominantSport,
    };
  });

  // Sport breakdown sorted by duration (fallback count)
  const totalSportSec = Array.from(current.bySportMap.values()).reduce(
    (sum, item) => sum + item.durationSec,
    0,
  );
  const totalSportCount = Array.from(current.bySportMap.values()).reduce(
    (sum, item) => sum + item.count,
    0,
  );
  const bySport: SportBreakdownRow[] = Array.from(current.bySportMap.entries())
    .map(([sport, item]) => ({
      sport,
      count: item.count,
      durationSec: item.durationSec,
      distanceM: item.distanceM,
      sharePct:
        totalSportSec > 0
          ? Math.round((item.durationSec / totalSportSec) * 100)
          : totalSportCount > 0
            ? Math.round((item.count / totalSportCount) * 100)
            : 0,
    }))
    .sort((a, b) => b.durationSec - a.durationSec || b.count - a.count);

  const rangeLabel = formatPeriodRangeLabel(bounds, locale);

  return {
    kind,
    bounds,
    rangeLabel,
    shortBadgeLabel: rangeLabel.toUpperCase(),
    totals: current.totals,
    previous: prev.totals,
    deltaDurationPct: percentDelta(current.totals.totalDurationSec, prev.totals.totalDurationSec),
    deltaDistancePct: percentDelta(current.totals.totalDistanceM, prev.totals.totalDistanceM),
    deltaCount:
      prev.totals.activityCount > 0
        ? current.totals.activityCount - prev.totals.activityCount
        : null,
    bestStreakDays: bestStreak,
    currentStreakDays: currentStreak,
    bySport,
    days,
    weeks,
    longestSession: current.longestSession,
    hasData: current.totals.activityCount > 0 || (current.totals.totalDurationSec ?? 0) > 0,
  };
}
