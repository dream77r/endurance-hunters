import type { Activity, PowerPeaks, ThresholdVersion } from "./api";
import type { DailyLoadPoint } from "./components/TrainingLoadChart";
import { isoDayOffset } from "./format";

export type SportGroup =
  | "run"
  | "bike"
  | "swim"
  | "strength"
  | "nordic_ski"
  | "roller_ski"
  | "ski_erg"
  | "alpine_ski"
  | "backcountry_ski"
  | "snowboard"
  | "hockey"
  | "rowing"
  | "crossfit"
  | "other";

export type WeekDayModel = {
  date: string;
  weekdayShort: string;
  minutes: number | null;
  sport: SportGroup | null;
  activityName: string | null;
  activityCount: number;
  isToday: boolean;
  isRest: boolean;
};

export type WeekOverviewModel = {
  startDate: string;
  endDate: string;
  rangeLabel: string;
  days: WeekDayModel[];
  totalMinutes: number | null;
  hasData: boolean;
};

export type LoadZoneKey = "warmup" | "underload" | "optimal" | "elevated" | "overload";

export type LoadGuideWeek = {
  weekStart: string;
  totalMinutes: number | null;
  rollingLoad: number | null;
  labelType: "weeksAgo" | "lastWeek" | "thisWeek";
  weeksAgo: number;
  isCurrent: boolean;
};

export type LoadGuideBand = {
  key: "underload" | "optimal" | "elevated" | "overload";
  from: number;
  to: number;
};

export type LoadGuideModel = {
  weeks: LoadGuideWeek[];
  currentLoad: number | null;
  zone: LoadZoneKey;
  ratio: number | null;
  baseline: number | null;
  hasFullBase: boolean;
  yMax: number;
  bands: LoadGuideBand[];
};

export type PowerProfileAxis = {
  windowSec: number;
  watts: number;
  relative: number;
};

export type PowerProfileModel = {
  axes: PowerProfileAxis[];
  strongestIndex: number;
  maxWatts: number;
};

const FULL_BASE_DAYS = 42;
const MIN_BASE_FOR_RATIO = 5;

export function normalizeSport(value: string | null | undefined): SportGroup {
  const sport = (value ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (["run", "running", "trail_run", "trail"].includes(sport)) return "run";
  if (["bike", "cycling", "ride", "virtual_ride", "virtualride"].includes(sport)) return "bike";
  if (["swim", "swimming"].includes(sport)) return "swim";
  if (["strength", "weight_training", "workout", "strength_training", "gym"].includes(sport)) return "strength";
  if (["nordic_ski", "nordicski", "nordic_skiing", "cross_country_skiing", "cross_country_ski",
    "crosscountryskiing", "xc_ski", "xcski", "xc_skiing", "xc_classic_ski", "xc_skate_ski",
    "classic_xc_skiing", "freestyle_xc_skiing", "classic_skiing", "skate_skiing", "skiing"].includes(sport)) {
    return "nordic_ski";
  }
  if (["roller_ski", "roller_skiing", "rollerski", "rollerskiing"].includes(sport)) return "roller_ski";
  if (["ski_erg", "skierg", "ski_ergometer", "skiergometer"].includes(sport)) return "ski_erg";
  if (["alpine_ski", "alpineski", "alpine_skiing", "downhill_ski", "downhill_skiing",
    "resort_skiing", "ski_resort"].includes(sport)) return "alpine_ski";
  if (["backcountry_ski", "backcountryski", "backcountry_skiing", "ski_touring", "skitouring",
    "ski_mountaineering", "skimountaineering", "skimo"].includes(sport)) return "backcountry_ski";
  if (["snowboard", "snowboarding"].includes(sport)) return "snowboard";
  if (["hockey", "ice_hockey", "icehockey", "field_hockey", "fieldhockey"].includes(sport)) return "hockey";
  if (["rowing", "row", "row_erg", "rowerg", "indoor_rowing", "indoor_rower"].includes(sport)) return "rowing";
  if (["crossfit", "functional_fitness", "hybrid_fitness"].includes(sport)) return "crossfit";
  return "other";
}

/** Local calendar date for an ISO timestamp, matching the browser timezone. */
export function localDateKey(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function weekStartIso(iso: string): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const offset = (date.getUTCDay() + 6) % 7;
  return isoDayOffset(iso, -offset);
}

function weekdayShort(date: string, locale: string): string {
  const label = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    timeZone: "UTC",
  }).format(new Date(date + "T12:00:00Z"));
  return label.replace(".", "");
}

function weekRangeLabel(start: string, end: string, locale: string): string {
  const first = new Date(start + "T12:00:00Z");
  const last = new Date(end + "T12:00:00Z");
  const sameMonth = first.getUTCFullYear() === last.getUTCFullYear()
    && first.getUTCMonth() === last.getUTCMonth();
  const month = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  if (sameMonth) {
    return `${first.getUTCDate()}–${last.getUTCDate()} ${month.format(last)}`;
  }
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" });
  return `${day.format(first)} — ${day.format(last)}`;
}

export function buildWeekOverview(
  today: string,
  volume: DailyLoadPoint[],
  activities: Activity[],
  locale: string,
): WeekOverviewModel {
  const startDate = weekStartIso(today);
  const endDate = isoDayOffset(startDate, 6);
  const weekDates = Array.from({ length: 7 }, (_, index) => isoDayOffset(startDate, index));
  const dateSet = new Set(weekDates);
  const volumeByDate = new Map<string, number | null>();
  for (const row of volume) {
    if (!dateSet.has(row.date)) continue;
    volumeByDate.set(
      row.date,
      row.minutes === null || row.minutes === undefined || !Number.isFinite(row.minutes)
        ? null
        : Math.max(0, row.minutes),
    );
  }

  type ActivityAggregate = {
    sport: SportGroup;
    seconds: number;
    count: number;
    name: string | null;
    longest: number;
  };
  const byDate = new Map<string, ActivityAggregate>();
  for (const activity of activities) {
    const date = localDateKey(activity.start_at);
    if (!date || !dateSet.has(date)) continue;
    const seconds = Math.max(0, activity.duration_sec ?? 0);
    const sport = normalizeSport(activity.sport);
    const previous = byDate.get(date);
    if (!previous) {
      byDate.set(date, {
        sport,
        seconds,
        count: 1,
        name: activity.name,
        longest: seconds,
      });
      continue;
    }
    previous.count += 1;
    previous.seconds += seconds;
    if (seconds >= previous.longest) {
      previous.longest = seconds;
      previous.sport = sport;
      previous.name = activity.name;
    }
  }

  let hasData = false;
  const days: WeekDayModel[] = weekDates.map((date) => {
    const recorded = volumeByDate.get(date);
    const aggregate = byDate.get(date);
    if (recorded !== undefined || aggregate) hasData = true;
    let minutes = recorded ?? null;
    if (minutes === null && aggregate && aggregate.seconds > 0) {
      minutes = aggregate.seconds / 60;
    }
    const hasActivity = Boolean(aggregate);
    const positive = minutes !== null && minutes > 0;
    return {
      date,
      weekdayShort: weekdayShort(date, locale),
      minutes: minutes !== null && Number.isFinite(minutes) ? Math.max(0, minutes) : null,
      sport: aggregate?.sport ?? null,
      activityName: aggregate?.name ?? null,
      activityCount: aggregate?.count ?? 0,
      isToday: date === today,
      isRest: !positive && !hasActivity,
    };
  });

  const known = days.flatMap((day) => day.minutes === null ? [] : [day.minutes]);
  return {
    startDate,
    endDate,
    rangeLabel: weekRangeLabel(startDate, endDate, locale),
    days,
    totalMinutes: known.length ? known.reduce((sum, value) => sum + value, 0) : null,
    hasData,
  };
}

function niceMax(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 60;
  const rough = value * 1.12;
  const step = rough <= 60 ? 15 : rough <= 150 ? 30 : rough <= 300 ? 50 : rough <= 600 ? 100 : rough <= 1200 ? 200 : 300;
  return Math.ceil(rough / step) * step;
}

function classifyRatio(ratio: number | null): LoadZoneKey {
  if (ratio === null) return "warmup";
  if (ratio < 0.8) return "underload";
  if (ratio <= 1.3) return "optimal";
  if (ratio <= 1.5) return "elevated";
  return "overload";
}

export function buildLoadGuide(today: string, volume: DailyLoadPoint[]): LoadGuideModel {
  const ordered = [...volume].sort((a, b) => a.date.localeCompare(b.date));
  const latest = ordered[ordered.length - 1];
  const byDate = new Map(ordered.map((row) => [row.date, row]));
  const currentWeekStart = weekStartIso(today);

  const weeks: LoadGuideWeek[] = [];
  for (let slot = 5; slot >= 0; slot -= 1) {
    const weekStart = isoDayOffset(currentWeekStart, -slot * 7);
    const dates = Array.from({ length: 7 }, (_, index) => isoDayOffset(weekStart, index));
    const entries = dates.flatMap((date) => {
      const row = byDate.get(date);
      return row ? [row] : [];
    });
    const known = entries.flatMap((row) => row.minutes === null || row.minutes === undefined ? [] : [row.minutes]);
    const last = entries[entries.length - 1];
    const totalMinutes = known.length ? known.reduce((sum, value) => sum + value, 0) : null;
    const rollingLoad = last?.atl !== null && last?.atl !== undefined && Number.isFinite(last.atl)
      ? last.atl * 7
      : null;
    weeks.push({
      weekStart,
      totalMinutes,
      rollingLoad,
      labelType: slot >= 2 ? "weeksAgo" : slot === 1 ? "lastWeek" : "thisWeek",
      weeksAgo: slot >= 2 ? slot : 0,
      isCurrent: slot === 0,
    });
  }

  const hasFullBase = ordered.length >= FULL_BASE_DAYS
    && latest?.ctl !== null && latest?.ctl !== undefined
    && latest.ctl >= MIN_BASE_FOR_RATIO;
  const ratio = hasFullBase && latest && latest.ctl !== null && latest.atl !== null
    ? latest.atl / latest.ctl
    : null;
  const zone = hasFullBase ? classifyRatio(ratio) : "warmup";
  const baseline = hasFullBase && latest?.ctl !== null && latest?.ctl !== undefined
    ? latest.ctl * 7
    : null;

  let currentLoad: number | null = null;
  if (latest) {
    const from = isoDayOffset(latest.date, -6);
    const known = ordered.flatMap((row) =>
      row.date >= from && row.date <= latest.date && row.minutes !== null && row.minutes !== undefined
        ? [row.minutes]
        : [],
    );
    currentLoad = known.length ? known.reduce((sum, value) => sum + value, 0) : null;
  }

  const bands: LoadGuideBand[] = [];
  if (hasFullBase && baseline !== null && baseline > 0) {
    bands.push(
      { key: "underload", from: 0, to: baseline * 0.8 },
      { key: "optimal", from: baseline * 0.8, to: baseline * 1.3 },
      { key: "elevated", from: baseline * 1.3, to: baseline * 1.5 },
      { key: "overload", from: baseline * 1.5, to: Number.POSITIVE_INFINITY },
    );
  }
  const candidates = [
    ...weeks.flatMap((week) => [
      ...(week.totalMinutes !== null ? [week.totalMinutes] : []),
      ...(week.rollingLoad !== null ? [week.rollingLoad] : []),
    ]),
    ...(baseline !== null ? [baseline * 1.6] : []),
    60,
  ];
  return {
    weeks,
    currentLoad,
    zone,
    ratio,
    baseline,
    hasFullBase,
    yMax: niceMax(Math.max(...candidates)),
    bands,
  };
}

/** Latest threshold version per metric effective on or before the chosen date. */
export function latestThresholds(
  thresholds: ThresholdVersion[],
  onDate: string,
): Record<string, ThresholdVersion> {
  const latest: Record<string, ThresholdVersion> = {};
  for (const row of thresholds) {
    if (row.effective_from > onDate) continue;
    const previous = latest[row.metric];
    if (!previous || row.effective_from > previous.effective_from
      || (row.effective_from === previous.effective_from && row.created_at > previous.created_at)) {
      latest[row.metric] = row;
    }
  }
  return latest;
}

export function thresholdHistory(
  thresholds: ThresholdVersion[],
  metric: string,
  onDate: string,
  limit = 8,
): number[] {
  return thresholds
    .filter((row) => row.metric === metric && row.effective_from <= onDate && Number.isFinite(row.value))
    .sort((a, b) => a.effective_from.localeCompare(b.effective_from) || a.created_at.localeCompare(b.created_at))
    .slice(-limit)
    .map((row) => row.value);
}

export function buildPowerProfile(peaks: PowerPeaks | null): PowerProfileModel | null {
  if (!peaks || !Array.isArray(peaks.windows_sec) || !Array.isArray(peaks.power_watts)) return null;
  const axes = peaks.windows_sec.flatMap((windowSec, index) => {
    const watts = peaks.power_watts[index];
    if (!Number.isFinite(windowSec) || windowSec <= 0 || watts === null || watts === undefined || !Number.isFinite(watts) || watts <= 0) {
      return [];
    }
    return [{ windowSec, watts }];
  }).sort((a, b) => a.windowSec - b.windowSec);
  if (axes.length < 3) return null;
  const maxWatts = Math.max(...axes.map((axis) => axis.watts));
  let strongestIndex = 0;
  axes.forEach((axis, index) => {
    if (axis.watts >= axes[strongestIndex].watts) strongestIndex = index;
  });
  return {
    axes: axes.map((axis) => ({ ...axis, relative: (axis.watts / maxWatts) * 10 })),
    strongestIndex,
    maxWatts,
  };
}
