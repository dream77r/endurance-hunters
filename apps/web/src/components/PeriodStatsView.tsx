import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { apiRequest, type Activity, type PeriodRecoverySummary } from "../api";
import { normalizeSport, type SportGroup } from "../analyticsCards";
import { isDemoSession } from "../authSession";
import { formatDistance } from "../format";
import {
  buildPeriodSummary,
  formatDeltaPct,
  formatPeriodShortDuration,
  type DaySessionSlice,
  type PeriodKind,
} from "../periodStats";
import { onRovingTabKeyDown, rovingTabIndex } from "../lib/rovingTabs";
import { Link } from "../router";
import { PRIMARY_BUTTON } from "../styles";
import { ShareCardModal, type ShareModalMode } from "./LazyShareCardModal";
import {
  RecoveryDailyChart,
  SessionHrChart,
  Sparkline,
  type RecoveryChartPoint,
} from "./StatsCharts";
import { KpiIcon, SportIcon, SPORT_CSS_VAR } from "./StatsIcons";
import type { DailyLoadPoint } from "./TrainingLoadChart";
import type { Week } from "./TrainingWeek";
type RecoveryMetric = "sleep" | "hrv" | "rhr" | "stress";
type StatsView = "overview" | "workouts" | "recovery";

type SessionPerformance = {
  average_hr_bpm?: number | null;
  heart_rate_series?: Array<{ t: number; bpm: number }> | null;
  samples?: number;
};

type PeriodSession = DaySessionSlice & {
  date: string;
  weekdayShort: string;
  dayOfMonth: number;
};

const SPORT_LABEL_KEY: Record<SportGroup, string> = {
  run: "shareCard.sports.run",
  bike: "shareCard.sports.ride",
  swim: "shareCard.sports.swim",
  strength: "shareCard.sports.strength",
  nordic_ski: "shareCard.sports.nordic_ski",
  roller_ski: "shareCard.sports.roller_ski",
  ski_erg: "shareCard.sports.ski_erg",
  alpine_ski: "shareCard.sports.alpine_ski",
  backcountry_ski: "shareCard.sports.backcountry_ski",
  snowboard: "shareCard.sports.snowboard",
  hockey: "shareCard.sports.hockey",
  rowing: "shareCard.sports.rowing",
  crossfit: "shareCard.sports.crossfit",
  other: "shareCard.sports.other",
};

const RECOVERY_META: Array<{
  key: RecoveryMetric;
  labelKey: string;
  color: string;
  valueKey: keyof PeriodRecoverySummary;
  minKey: keyof PeriodRecoverySummary;
  maxKey: keyof PeriodRecoverySummary;
  daysKey: keyof PeriodRecoverySummary;
  dailyKey: "sleep_minutes" | "hrv_ms" | "resting_hr" | "stress";
}> = [
  {
    key: "sleep",
    labelKey: "stats.recSleep",
    color: "var(--eh-salmon)",
    valueKey: "sleep_minutes_median",
    minKey: "sleep_minutes_min",
    maxKey: "sleep_minutes_max",
    daysKey: "sleep_days",
    dailyKey: "sleep_minutes",
  },
  {
    key: "hrv",
    labelKey: "stats.recHrv",
    color: "var(--eh-chart-blue)",
    valueKey: "hrv_ms_median",
    minKey: "hrv_ms_min",
    maxKey: "hrv_ms_max",
    daysKey: "hrv_days",
    dailyKey: "hrv_ms",
  },
  {
    key: "rhr",
    labelKey: "stats.recRhr",
    color: "var(--eh-chart-purple)",
    valueKey: "resting_hr_median",
    minKey: "resting_hr_min",
    maxKey: "resting_hr_max",
    daysKey: "resting_hr_days",
    dailyKey: "resting_hr",
  },
  {
    key: "stress",
    labelKey: "stats.recStress",
    color: "var(--eh-mint)",
    valueKey: "stress_median",
    minKey: "stress_min",
    maxKey: "stress_max",
    daysKey: "stress_days",
    dailyKey: "stress",
  },
];

function clampPct(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function formatSleepMinutes(minutes: number | null | undefined, hourUnit: string, minUnit: string): string {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return "—";
  const total = Math.round(minutes);
  return `${Math.floor(total / 60)} ${hourUnit} ${total % 60} ${minUnit}`;
}

function formatClockMinutes(minutes: number): string {
  const total = Math.max(0, Math.round(minutes));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function formatShortSeconds(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds) || seconds <= 0) return "—";
  return formatClockMinutes(seconds / 60);
}

function formatRecoveryValue(
  metric: RecoveryMetric,
  value: number | null | undefined,
  t: (key: string) => string,
): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (metric === "sleep") return formatSleepMinutes(value, t("unit.hour"), t("unit.minute"));
  if (metric === "hrv") return `${Math.round(value)} ${t("unit.ms")}`;
  if (metric === "rhr") return `${Math.round(value)} ${t("unit.bpm")}`;
  return String(Math.round(value));
}

function formatRecoveryChartLabel(metric: RecoveryMetric, value: number): string {
  if (metric === "sleep") return formatClockMinutes(value);
  return String(Math.round(value));
}

function formatRecoveryRange(
  metric: RecoveryMetric,
  min: number | null | undefined,
  max: number | null | undefined,
  t: (key: string) => string,
): string | null {
  if (min == null || max == null) return null;
  if (metric === "sleep") {
    return `${formatClockMinutes(min)} – ${formatClockMinutes(max)}`;
  }
  if (metric === "hrv") return `${Math.round(min)}–${Math.round(max)} ${t("unit.ms")}`;
  if (metric === "rhr") return `${Math.round(min)}–${Math.round(max)} ${t("unit.bpm")}`;
  return `${Math.round(min)}–${Math.round(max)}`;
}

function formatPillDate(date: string, locale: string): string {
  const lang = locale.startsWith("en") ? "en-US" : "ru-RU";
  const formatted = new Intl.DateTimeFormat(lang, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(date + "T12:00:00Z"));
  const clean = formatted.replace(/\./g, "").replace(",", "");
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

export function PeriodStatsView({
  activities,
  volume,
  today,
  locale,
  hasSession,
  banner,
}: {
  activities: Activity[];
  volume: DailyLoadPoint[];
  today: string;
  locale: string;
  hasSession: boolean;
  banner?: ReactNode;
}) {
  const { t } = useTranslation();
  const [view, setView] = useState<StatsView>("overview");
  const [kind, setKind] = useState<PeriodKind>("week");
  const [offset, setOffset] = useState(0);
  const [monthView, setMonthView] = useState<"calendar" | "bars">("calendar");
  const [recovery, setRecovery] = useState<PeriodRecoverySummary | null>(null);
  const [shareState, setShareState] = useState<{ mode: ShareModalMode; offset: number } | null>(null);
  const [weekPlan, setWeekPlan] = useState<Week | null>(null);
  const [selectedDay, setSelectedDay] = useState(-1);
  const [pickId, setPickId] = useState("");
  const [metric, setMetric] = useState<RecoveryMetric>("sleep");
  const [performance, setPerformance] = useState<SessionPerformance | null>(null);
  const demo = isDemoSession();

  const summary = useMemo(
    () => buildPeriodSummary(kind, today, offset, activities, volume, locale),
    [activities, kind, locale, offset, today, volume],
  );

  useEffect(() => {
    if (!hasSession) {
      setRecovery(null);
      return;
    }
    const abort = new AbortController();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const params = new URLSearchParams({
      start: summary.bounds.start,
      end: summary.bounds.end,
      timezone: tz,
    });
    void apiRequest<PeriodRecoverySummary>("/state-window/summary?" + params, {
      signal: abort.signal,
    })
      .then((data) => {
        if (!abort.signal.aborted && data && typeof data.days_total === "number") {
          setRecovery(data);
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setRecovery(null);
      });
    return () => abort.abort();
  }, [hasSession, summary.bounds.end, summary.bounds.start]);

  useEffect(() => {
    if (!hasSession || kind !== "week") {
      setWeekPlan(null);
      return;
    }
    const abort = new AbortController();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const params = new URLSearchParams({
      date: summary.bounds.start,
      timezone: tz,
    });
    void apiRequest<Week>("/calendar/week?" + params, { signal: abort.signal })
      .then((data) => {
        if (abort.signal.aborted) return;
        setWeekPlan(data && Array.isArray(data.days) ? data : null);
      })
      .catch(() => {
        if (!abort.signal.aborted) setWeekPlan(null);
      });
    return () => abort.abort();
  }, [hasSession, kind, summary.bounds.start]);

  const planByDate = useMemo(() => {
    const map = new Map<
      string,
      { minutes: number | null; name: string; sport: SportGroup | null; plannedCount: number }
    >();
    for (const day of weekPlan?.days ?? []) {
      let seconds = 0;
      let hasDuration = false;
      const names: string[] = [];
      let sport: SportGroup | null = null;
      for (const planned of day.planned ?? []) {
        if (planned.name) names.push(planned.name);
        if (!sport && planned.sport) sport = normalizeSport(planned.sport);
        if (planned.duration_sec != null && planned.duration_sec > 0) {
          seconds += planned.duration_sec;
          hasDuration = true;
        }
      }
      map.set(day.date, {
        minutes: hasDuration ? Math.max(1, Math.round(seconds / 60)) : null,
        name: names.join(" + "),
        sport,
        plannedCount: (day.planned ?? []).length,
      });
    }
    return map;
  }, [weekPlan]);

  const periodKey = `${kind}:${offset}:${summary.bounds.start}:${summary.bounds.end}:${today}`;
  useEffect(() => {
    if (kind === "week" && summary.days.length) {
      const todayIndex = summary.days.findIndex((day) => day.isToday);
      const longestId = summary.longestSession?.id;
      const longestDayIndex = longestId
        ? summary.days.findIndex((day) => day.sessions.some((session) => session.id === longestId))
        : -1;
      let activeIndex = -1;
      for (let index = summary.days.length - 1; index >= 0; index -= 1) {
        if (summary.days[index].count > 0) {
          activeIndex = index;
          break;
        }
      }
      const defaultIndex =
        longestDayIndex >= 0
          ? longestDayIndex
          : todayIndex >= 0 && summary.days[todayIndex].count > 0
            ? todayIndex
            : activeIndex >= 0
              ? activeIndex
              : todayIndex >= 0
                ? todayIndex
                : 0;
      setSelectedDay(defaultIndex);
      const daySessions = summary.days[defaultIndex]?.sessions ?? [];
      const longestDay = [...daySessions].sort((a, b) => b.minutes - a.minutes)[0];
      setPickId(longestDay?.id ?? summary.longestSession?.id ?? "");
    } else {
      setSelectedDay(-1);
      setPickId(summary.longestSession?.id ?? "");
    }
    // Reset selection when the period changes or when activity rows arrive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [periodKey, summary.longestSession?.id, summary.totals.activityCount]);

  const sessionEntry = useMemo<PeriodSession | null>(() => {
    const all: PeriodSession[] = summary.days.flatMap((day) =>
      day.sessions.map((session) => ({
        ...session,
        date: day.date,
        weekdayShort: day.weekdayShort,
        dayOfMonth: day.dayOfMonth,
      })),
    );
    if (kind === "week" && selectedDay >= 0) {
      const day = summary.days[selectedDay];
      if (!day || day.count === 0) return null;
      const daySessions = all.filter((session) => session.date === day.date);
      return (
        daySessions.find((session) => session.id === pickId) ??
        [...daySessions].sort((a, b) => b.minutes - a.minutes)[0] ??
        null
      );
    }
    return (
      all.find((session) => session.id === pickId) ??
      all.find((session) => session.id === summary.longestSession?.id) ??
      [...all].sort((a, b) => b.minutes - a.minutes)[0] ??
      null
    );
  }, [kind, pickId, selectedDay, summary.days, summary.longestSession?.id]);

  const sessionActivity = useMemo(
    () => (sessionEntry ? activities.find((activity) => activity.id === sessionEntry.id) ?? null : null),
    [activities, sessionEntry],
  );

  useEffect(() => {
    setPerformance(null);
    if (!hasSession || !sessionEntry?.id) return;
    const abort = new AbortController();
    void apiRequest<SessionPerformance>(
      `/activities/${encodeURIComponent(sessionEntry.id)}/performance`,
      { signal: abort.signal },
    )
      .then((data) => {
        if (!abort.signal.aborted && data && typeof data === "object") setPerformance(data);
      })
      .catch(() => {
        if (!abort.signal.aborted) setPerformance(null);
      });
    return () => abort.abort();
  }, [hasSession, sessionEntry?.id]);

  const units = { hour: t("unit.hour"), minute: t("unit.minute") };
  const noData = t("common.noData");
  const formatKm = (meters: number) => {
    const text = formatDistance(meters, noData, t("unit.km"), t("unit.m"));
    return locale.startsWith("ru") ? text.replace(".", ",") : text;
  };
  const durationDelta = formatDeltaPct(summary.deltaDurationPct);
  const distanceDelta = formatDeltaPct(summary.deltaDistancePct);
  const prevLabel = t(
    kind === "week"
      ? "stats.vsPrevWeek"
      : kind === "month"
        ? "stats.vsPrevMonth"
        : "stats.vsPrev90",
  );

  const weekdaysShort = useMemo(() => {
    const lang = locale.startsWith("en") ? "en-US" : "ru-RU";
    return Array.from({ length: 7 }, (_, i) =>
      new Intl.DateTimeFormat(lang, { weekday: "short", timeZone: "UTC" })
        .format(new Date(Date.UTC(2026, 11, 21 + i)))
        .replace(".", ""),
    );
  }, [locale]);

  const maxDayMinutes = useMemo(
    () =>
      Math.max(
        30,
        ...summary.days.map((day) => day.minutes),
        ...Array.from(planByDate.values()).map((item) => item.minutes ?? 0),
      ),
    [planByDate, summary.days],
  );
  const maxWeekMinutes = useMemo(
    () => Math.max(60, ...summary.weeks.map((w) => w.minutes)),
    [summary.weeks],
  );
  const firstWeekdayOffset = summary.days[0]?.weekdayIndex ?? 0;

  const plannedSec = recovery?.planned_duration_sec ?? null;
  const plannedDist = recovery?.planned_distance_m ?? null;
  const plannedSessions = recovery?.planned_sessions ?? 0;
  const completedPlanned = recovery?.completed_planned_sessions ?? 0;

  const durationPlanPct =
    plannedSec != null && plannedSec > 0 && summary.totals.totalDurationSec != null
      ? Math.round((summary.totals.totalDurationSec / plannedSec) * 100)
      : null;
  const distancePlanPct =
    plannedDist != null && plannedDist > 0 && summary.totals.totalDistanceM != null
      ? Math.round((summary.totals.totalDistanceM / plannedDist) * 100)
      : null;
  const sessionsPlanPct =
    plannedSessions > 0 ? Math.round((completedPlanned / plannedSessions) * 100) : null;
  const activeDaysPct = Math.round((summary.totals.activeDays / Math.max(1, summary.bounds.days)) * 100);

  const recoveryMetrics = RECOVERY_META.map((meta) => {
    const medianRaw = recovery?.[meta.valueKey];
    const avgRaw = recovery?.[
      (meta.key === "sleep"
        ? "sleep_minutes_avg"
        : meta.key === "hrv"
          ? "hrv_ms_avg"
          : meta.key === "rhr"
            ? "resting_hr_avg"
            : "stress_avg") as keyof PeriodRecoverySummary
    ];
    const raw =
      typeof medianRaw === "number" && Number.isFinite(medianRaw)
        ? medianRaw
        : typeof avgRaw === "number" && Number.isFinite(avgRaw)
          ? avgRaw
          : null;
    const minRaw = recovery?.[meta.minKey];
    const maxRaw = recovery?.[meta.maxKey];
    const daysRaw = recovery?.[meta.daysKey];
    const days = typeof daysRaw === "number" ? daysRaw : 0;
    const range = formatRecoveryRange(
      meta.key,
      typeof minRaw === "number" ? minRaw : null,
      typeof maxRaw === "number" ? maxRaw : null,
      t,
    );
    const dailyByDate = new Map(
      (recovery?.days ?? []).map((day) => [day.date, day[meta.dailyKey]]),
    );
    const daily = summary.days.map((day) => {
      const value = dailyByDate.get(day.date);
      return typeof value === "number" && Number.isFinite(value) ? value : null;
    });
    const chartPoints: RecoveryChartPoint[] = summary.days.map((day, index) => ({
      value: daily[index],
      label: formatRecoveryChartLabel(meta.key, daily[index] ?? 0),
      axis:
        kind === "week"
          ? day.weekdayShort
          : kind === "month"
            ? String(day.dayOfMonth)
            : `${day.dayOfMonth}`,
    }));
    return {
      ...meta,
      value: formatRecoveryValue(meta.key, raw, t),
      raw,
      range,
      days,
      daily,
      chartPoints,
    };
  });

  const activeMetric = recoveryMetrics.find((item) => item.key === metric) ?? recoveryMetrics[0];
  const measuredDays = Math.max(
    ...recoveryMetrics.map((item) => item.days),
    0,
  );
  const recoveryTotalDays = recovery?.days_total ?? summary.bounds.days;

  const periodSessions = useMemo<PeriodSession[]>(
    () =>
      summary.days.flatMap((day) =>
        day.sessions.map((session) => ({
          ...session,
          date: day.date,
          weekdayShort: day.weekdayShort,
          dayOfMonth: day.dayOfMonth,
        })),
      ),
    [summary.days],
  );

  const selectedDayPoint =
    kind === "week" && selectedDay >= 0 ? summary.days[selectedDay] ?? null : null;
  const selectedPlan = selectedDayPoint ? planByDate.get(selectedDayPoint.date) : null;

  function selectDay(index: number) {
    setSelectedDay(index);
    const day = summary.days[index];
    if (day && day.sessions.length > 0) {
      const longest = [...day.sessions].sort((a, b) => b.minutes - a.minutes)[0];
      setPickId(longest.id);
    }
  }

  function selectSession(entry: PeriodSession) {
    setPickId(entry.id);
    if (kind === "week") {
      const index = summary.days.findIndex((day) => day.date === entry.date);
      if (index >= 0) setSelectedDay(index);
    }
  }

  const sportTotals = summary.bySport;
  const totalSportSeconds = sportTotals.reduce((sum, row) => sum + row.durationSec, 0);
  const totalDistance = summary.totals.totalDistanceM;
  const distanceSports = sportTotals.filter((row) => row.distanceM > 0);

  const sessionDuration = sessionEntry
    ? (sessionActivity?.duration_sec ?? sessionEntry.minutes * 60)
    : 0;
  const sessionDistance =
    sessionEntry && sessionEntry.distanceM > 0
      ? sessionEntry.distanceM
      : sessionActivity?.distance_m != null && sessionActivity.distance_m > 0
        ? sessionActivity.distance_m
        : null;
  const sessionName =
    sessionEntry?.name ||
    sessionActivity?.name ||
    (sessionEntry ? t(SPORT_LABEL_KEY[sessionEntry.sport]) : "");
  const sessionSport = sessionEntry
    ? sessionActivity
      ? normalizeSport(sessionActivity.sport)
      : sessionEntry.sport
    : null;
  const sessionSportLabel = sessionSport ? t(SPORT_LABEL_KEY[sessionSport]) : "";
  const sessionHr = performance?.average_hr_bpm ?? null;
  const hrSeries = Array.isArray(performance?.heart_rate_series)
    ? performance!.heart_rate_series!.filter(
        (point) => point && Number.isFinite(point.t) && Number.isFinite(point.bpm),
      )
    : [];

  const kpis = (
    <div className="stats-kpi-grid">
      <article className="stats-card stats-kpi" style={{ "--tone": "var(--eh-salmon)" } as CSSProperties}>
        <div className="stats-kpi-top">
          <span className="stats-kpi-icon">
            <KpiIcon kind="duration" size={16} />
          </span>
          <span className="stats-kpi-label">{t("stats.kpiDuration")}</span>
          {durationPlanPct != null && <b className="stats-kpi-pct">{durationPlanPct}%</b>}
        </div>
        <strong className="stats-kpi-value">
          {formatPeriodShortDuration(summary.totals.totalDurationSec, units)}
        </strong>
        {durationPlanPct != null && plannedSec != null && (
          <div className="stats-track" aria-hidden="true">
            <i style={{ width: `${clampPct(durationPlanPct)}%` }} />
          </div>
        )}
        {durationPlanPct != null && plannedSec != null && (
          <p className="stats-kpi-note">
            {t("stats.ofPlan", { value: formatPeriodShortDuration(plannedSec, units) })}
          </p>
        )}
        <p className="stats-kpi-meta">
          {durationDelta ? `${durationDelta} ${prevLabel}` : t("stats.noComparison")}
        </p>
      </article>

      <article className="stats-card stats-kpi" style={{ "--tone": "var(--eh-chart-blue)" } as CSSProperties}>
        <div className="stats-kpi-top">
          <span className="stats-kpi-icon">
            <KpiIcon kind="distance" size={16} />
          </span>
          <span className="stats-kpi-label">{t("stats.kpiDistance")}</span>
          {distancePlanPct != null && <b className="stats-kpi-pct">{distancePlanPct}%</b>}
        </div>
        <strong className="stats-kpi-value">
          {totalDistance != null ? formatKm(totalDistance) : "—"}
        </strong>
        {totalDistance != null ? (
          <div className="stats-track stats-track-segments" aria-hidden="true">
            {distanceSports.length > 0
              ? distanceSports.map((row) => (
                  <span
                    key={row.sport}
                    className="done"
                    style={{
                      flexGrow: row.distanceM,
                      background: SPORT_CSS_VAR[row.sport],
                    }}
                  />
                ))
              : distancePlanPct != null && <i style={{ width: `${clampPct(distancePlanPct)}%` }} />}
          </div>
        ) : null}
        <p className="stats-kpi-note">
          {totalDistance != null
            ? t("stats.workoutsCountNote", { count: summary.totals.activityCount })
            : t("stats.distanceNotRecorded")}
        </p>
        <p className="stats-kpi-meta">
          {distanceDelta ? `${distanceDelta} ${prevLabel}` : t("stats.distanceHint")}
        </p>
      </article>

      <article className="stats-card stats-kpi" style={{ "--tone": "var(--eh-chart-purple)" } as CSSProperties}>
        <div className="stats-kpi-top">
          <span className="stats-kpi-icon">
            <KpiIcon kind="workouts" size={16} />
          </span>
          <span className="stats-kpi-label">{t("stats.kpiWorkouts")}</span>
          {sessionsPlanPct != null && <b className="stats-kpi-pct">{sessionsPlanPct}%</b>}
        </div>
        <strong className="stats-kpi-value">
          {summary.totals.activityCount}
          {plannedSessions > 0 && <span className="stats-kpi-sub"> / {plannedSessions}</span>}
        </strong>
        {plannedSessions > 0 && (
          <div className="stats-track stats-track-segments" aria-hidden="true">
            {Array.from({ length: Math.min(plannedSessions, 12) }, (_, index) => (
              <span
                key={index}
                className={index < Math.min(completedPlanned, plannedSessions) ? "done" : ""}
              />
            ))}
          </div>
        )}
        <p className="stats-kpi-note">
          {plannedSessions > 0
            ? t("stats.planSessionsDone", { done: completedPlanned, total: plannedSessions })
            : t("stats.activeDaysOnly", { count: summary.totals.activeDays })}
        </p>
        <p className="stats-kpi-meta">
          {summary.totals.avgRpe != null
            ? t("stats.avgRpe", { value: summary.totals.avgRpe.toFixed(1) })
            : summary.deltaCount != null
              ? `${summary.deltaCount >= 0 ? "+" : "−"}${Math.abs(summary.deltaCount)} ${prevLabel}`
              : t("stats.noComparison")}
        </p>
      </article>

      <article className="stats-card stats-kpi" style={{ "--tone": "var(--eh-mint)" } as CSSProperties}>
        <div className="stats-kpi-top">
          <span className="stats-kpi-icon">
            <KpiIcon kind="streak" size={16} />
          </span>
          <span className="stats-kpi-label">{t("stats.kpiActiveDays")}</span>
        </div>
        <strong className="stats-kpi-value">
          {summary.totals.activeDays}
          <span className="stats-kpi-sub"> / {summary.bounds.days}</span>
        </strong>
        <div className="stats-track stats-track-segments" aria-hidden="true">
          {summary.bounds.days <= 14 ? (
            summary.days.map((day) => (
              <span key={day.date} className={day.count > 0 ? "done" : ""} />
            ))
          ) : (
            <i style={{ width: `${clampPct(activeDaysPct)}%` }} />
          )}
        </div>
        <p className="stats-kpi-note">{t("stats.activeShare", { pct: activeDaysPct })}</p>
        <p className="stats-kpi-meta">
          {summary.bestStreakDays > 1
            ? t("stats.bestStreak", { count: summary.bestStreakDays })
            : t("stats.restBalance")}
        </p>
      </article>
    </div>
  );

  const rhythm = (
    <article className="stats-card stats-rhythm">
      <div className="stats-card-head">
        <div>
          <h2>{t("stats.rhythmTitle")}</h2>
          <p className="stats-card-sub">{summary.rangeLabel}</p>
        </div>
        {kind === "week" ? (
          <div className="stats-legend">
            <span className="stats-chip">
              <i className="is-plan" />
              {t("stats.planLegend")}
            </span>
            <span className="stats-chip">
              <i />
              {t("stats.factLegend")}
            </span>
          </div>
        ) : (
          kind === "month" && (
            <div className="stats-mini-toggle" role="group" aria-label={t("shareCard.rhythmView")}>
              <button
                type="button"
                aria-pressed={monthView === "calendar"}
                className={monthView === "calendar" ? "active" : ""}
                onClick={() => setMonthView("calendar")}
              >
                {t("shareCard.rhythmCalendar")}
              </button>
              <button
                type="button"
                aria-pressed={monthView === "bars"}
                className={monthView === "bars" ? "active" : ""}
                onClick={() => setMonthView("bars")}
              >
                {t("shareCard.rhythmWeeks")}
              </button>
            </div>
          )
        )}
      </div>

      {kind === "week" && (
        <>
          <div className="stats-week-bars" role="group" aria-label={t("stats.rhythmTitle")}>
            {summary.days.map((day, index) => {
              const planned = planByDate.get(day.date);
              const planMinutes = planned?.minutes ?? null;
              const planPct = planMinutes ? (planMinutes / maxDayMinutes) * 100 : 0;
              const factPct = day.minutes > 0 ? (day.minutes / maxDayMinutes) * 100 : 0;
              const topValue =
                day.minutes > 0
                  ? formatClockMinutes(day.minutes)
                  : planMinutes
                    ? formatClockMinutes(planMinutes)
                    : "";
              const iconSport = day.dominantSport ?? planned?.sport ?? null;
              const description = [
                day.weekdayShort,
                day.minutes > 0
                  ? day.sessions
                      .map((session) => `${session.name || t(SPORT_LABEL_KEY[session.sport])} (${formatClockMinutes(session.minutes)})`)
                      .join(" + ")
                  : planMinutes
                    ? `${planned?.name || t("stats.dayPlanned")} (${formatClockMinutes(planMinutes)})`
                    : t("stats.dayRest"),
              ].join(": ");
              return (
                <button
                  key={day.date}
                  type="button"
                  data-day={index}
                  aria-pressed={selectedDay === index}
                  aria-label={description}
                  className={`stats-day${selectedDay === index ? " on" : ""}${day.isToday ? " is-today" : ""}`}
                  onClick={() => selectDay(index)}
                >
                  <strong>{topValue}</strong>
                  <span className="stats-day-pair" aria-hidden="true">
                    <i className="is-plan" style={{ height: `${planPct}%` }} />
                    <i className="is-fact" style={{ height: `${factPct}%` }} />
                  </span>
                  <span className="stats-day-name">{day.weekdayShort}</span>
                  <span className="stats-day-icon" aria-hidden="true">
                    {iconSport ? (
                      <SportIcon sport={iconSport} size={16} />
                    ) : (
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5Z" />
                      </svg>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
          {selectedDayPoint && (
            <div className="stats-day-detail">
              <strong>
                {selectedDayPoint.count > 0
                  ? selectedDayPoint.sessions
                      .map((session) => session.name || t(SPORT_LABEL_KEY[session.sport]))
                      .join(" + ")
                  : selectedPlan?.plannedCount
                    ? selectedPlan.name || selectedPlan.sport
                      ? t(SPORT_LABEL_KEY[selectedPlan.sport ?? "other"])
                      : t("stats.dayPlanned")
                    : t("stats.dayRest")}
              </strong>
              <span>
                {selectedDayPoint.count > 0
                  ? [
                      selectedPlan?.minutes
                        ? t("stats.planValue", { value: formatClockMinutes(selectedPlan.minutes) })
                        : null,
                      t("stats.factValue", { value: formatClockMinutes(selectedDayPoint.minutes) }),
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : selectedPlan?.minutes
                    ? `${t("stats.planValue", { value: formatClockMinutes(selectedPlan.minutes) })} · ${selectedDayPoint.date > today ? t("stats.ahead") : t("stats.noActivity")}`
                    : t("stats.noActivity")}
              </span>
            </div>
          )}
        </>
      )}

      {kind === "month" && monthView === "calendar" && (
        <div className="stats-cal-wrap" aria-label={t("stats.rhythmTitle")}>
          <div className="stats-cal-head">
            {weekdaysShort.map((label) => (
              <span key={label}>{label}</span>
            ))}
          </div>
          <div className="stats-cal-grid">
            {Array.from({ length: firstWeekdayOffset }, (_, i) => (
              <span key={`pad-${i}`} className="stats-cal-pad" aria-hidden="true" />
            ))}
            {summary.days.map((day) => {
              const active = day.sessions.length > 0;
              const sessionDetails = day.sessions
                .map((s) => `${s.name || t(SPORT_LABEL_KEY[s.sport])} (${s.minutes} ${t("unit.minute")})`)
                .join(" + ");
              return (
                <div
                  key={day.date}
                  className={`stats-cal-tile${active ? " is-active" : ""}${day.isToday ? " is-today" : ""}`}
                  title={`${day.date}: ${sessionDetails || noData}`}
                >
                  <div className="stats-cal-tile-top">
                    <span className="stats-cal-tile-num">{day.dayOfMonth}</span>
                    {day.count > 1 && (
                      <span className="stats-cal-count">
                        ×{day.count}
                      </span>
                    )}
                  </div>
                  <div className="stats-cal-tile-icons">
                    {day.sessions.slice(0, 2).map((session, sIdx) => (
                      <span
                        key={sIdx}
                        className={`stats-cal-sport-pill${day.isToday ? " is-accent" : ""}`}
                      >
                        <SportIcon sport={session.sport} size={13} />
                      </span>
                    ))}
                    {day.count > 2 && <span className="stats-mini-more">+{day.count - 2}</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {(kind === "days90" || (kind === "month" && monthView === "bars")) && (
        <div className="stats-bars stats-bars-weeks" role="list" aria-label={t("stats.rhythmTitle")}>
          {summary.weeks.map((bucket, idx) => {
            const heightPct =
              bucket.minutes > 0 ? Math.max(10, Math.round((bucket.minutes / maxWeekMinutes) * 100)) : 0;
            const isLatest = idx === summary.weeks.length - 1;
            const color = isLatest ? "var(--eh-salmon)" : "var(--eh-ink)";
            return (
              <div
                key={bucket.weekStart}
                role="listitem"
                className="stats-bar-col"
                title={`${bucket.label}: ${formatPeriodShortDuration(bucket.minutes * 60, units)}`}
              >
                <span className="stats-bar-val">
                  {bucket.minutes >= 60
                    ? `${(bucket.minutes / 60).toFixed(1)}${t("unit.hour")}`
                    : bucket.minutes > 0
                      ? `${bucket.minutes}${t("unit.minute")}`
                      : ""}
                </span>
                <div className="stats-bar-track">
                  {heightPct > 0 && (
                    <div
                      className="stats-bar-fill"
                      style={{ height: `${heightPct}%`, backgroundColor: color }}
                    />
                  )}
                </div>
                <span className="stats-bar-day">{bucket.label}</span>
              </div>
            );
          })}
        </div>
      )}
    </article>
  );

  const sports = (
    <article className="stats-card stats-sports">
      <div className="stats-card-head">
        <div>
          <h2>{t("stats.sportsTitle")}</h2>
        </div>
        {summary.bySport.length > 0 && (
          <span className="stats-pill">{t("stats.sportSharePill")}</span>
        )}
      </div>
      {summary.bySport.length === 0 ? (
        <p className="stats-empty">{t("stats.emptyPeriod")}</p>
      ) : (
        <div className="stats-sports-body">
          <div className="stats-ring-wrap">
            <div className="stats-ring">
              <svg viewBox="0 0 200 200" role="img" aria-label={t("stats.sportsTitle")}>
                {(() => {
                  let offset = 0;
                  return summary.bySport.map((row) => {
                    const share =
                      totalSportSeconds > 0
                        ? (row.durationSec / totalSportSeconds) * 100
                        : row.sharePct;
                    const dash = Math.max(0, share - 1.4);
                    const circle = (
                      <circle
                        key={row.sport}
                        cx="100"
                        cy="100"
                        r="84"
                        pathLength="100"
                        fill="none"
                        stroke={SPORT_CSS_VAR[row.sport]}
                        strokeWidth="21"
                        strokeLinecap="round"
                        strokeDasharray={`${dash} 100`}
                        strokeDashoffset={-offset}
                        transform="rotate(-90 100 100)"
                      />
                    );
                    offset += share;
                    return circle;
                  });
                })()}
              </svg>
              <div className="stats-ring-hole">
                <b>{formatClockMinutes((summary.totals.totalDurationSec ?? 0) / 60)}</b>
                <small>{t("stats.timeUnitShort")}</small>
              </div>
            </div>
          </div>
          <div className="stats-sport-breakdown">
            {summary.bySport.map((row) => (
              <div className="stats-sport-row" key={row.sport}>
                <div className="stats-sport-head">
                  <span className="stats-sport-dot" style={{ background: SPORT_CSS_VAR[row.sport] }} />
                  <strong>{t(SPORT_LABEL_KEY[row.sport])}</strong>
                  <b>{row.sharePct}%</b>
                </div>
                <p>
                  {[
                    formatPeriodShortDuration(row.durationSec, units),
                    row.distanceM > 0 ? formatKm(row.distanceM) : null,
                    t("stats.sportSessions", { count: row.count }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </article>
  );

  const recoveryCard = (
    <article className="stats-card stats-recovery">
      <div className="stats-card-head">
        <div>
          <h2>{t("stats.recoveryTitle")}</h2>
          <p className="stats-card-sub">{t("stats.recoverySub")}</p>
        </div>
        {recovery && (
          <span className="stats-pill">
            {t("stats.recoveryPill", { count: measuredDays, total: recoveryTotalDays })}
          </span>
        )}
      </div>
      <div className="stats-health-grid" role="group" aria-label={t("stats.recoveryTitle")}>
        {recoveryMetrics.map((item) => (
          <button
            key={item.key}
            type="button"
            data-m={item.key}
            aria-pressed={metric === item.key}
            className={`stats-measure${metric === item.key ? " on" : ""}`}
            onClick={() => setMetric(item.key)}
          >
            <small>{t(item.labelKey)}</small>
            <div className="stats-measure-main">
              <b>{item.value}</b>
              <Sparkline
                points={item.daily}
                color={item.color}
                label={t(item.labelKey)}
              />
            </div>
            {item.range && <span className="stats-measure-range">{item.range}</span>}
          </button>
        ))}
      </div>
      {view !== "workouts" && activeMetric && (
        <div className="stats-health-chart">
          <div className="stats-health-chart-head">
            <h3>{t(activeMetric.labelKey)}</h3>
            <small>
              {activeMetric.key === "sleep" ? t("stats.timeAxisLabel") : activeMetric.key === "hrv" ? t("unit.ms") : activeMetric.key === "rhr" ? t("unit.bpm") : ""}
            </small>
          </div>
          <RecoveryDailyChart
            points={activeMetric.chartPoints}
            color={activeMetric.color}
            formatLabel={(value) => formatRecoveryChartLabel(activeMetric.key, value)}
            ariaLabel={t(activeMetric.labelKey)}
            emptyLabel={t("stats.recoveryNoDaily")}
          />
        </div>
      )}
    </article>
  );

  const session = (() => {
    if (kind === "week" && selectedDayPoint && selectedDayPoint.count === 0) {
      const plannedLabel = selectedPlan?.plannedCount
        ? selectedPlan.name ||
          (selectedPlan.sport ? t(SPORT_LABEL_KEY[selectedPlan.sport]) : t("stats.dayPlanned"))
        : t("stats.dayRest");
      return (
        <article className="stats-card stats-session">
          <div className="stats-card-head">
            <div>
              <h2>{t("stats.selectedDay")}</h2>
            </div>
            <span className="stats-pill">
              {formatPillDate(selectedDayPoint.date, locale)}
            </span>
          </div>
          <div className="stats-day-placeholder">
            <h3>{plannedLabel}</h3>
            <p className="stats-day-detail-line">
              {selectedPlan?.minutes
                ? `${t("stats.planValue", { value: formatClockMinutes(selectedPlan.minutes) })} · ${selectedDayPoint.date > today ? t("stats.ahead") : t("stats.noActivity")}`
                : t("stats.noActivity")}
            </p>
            <p className="stats-card-sub">{t("stats.dayEmptyHint")}</p>
          </div>
        </article>
      );
    }
    if (!sessionEntry || !sessionSport) {
      return (
        <article className="stats-card stats-session">
          <div className="stats-card-head">
            <div>
              <h2>{view === "recovery" ? t("stats.keyWorkoutLongest") : t("stats.sessionReview")}</h2>
            </div>
          </div>
          <p className="stats-empty">{t("stats.dayEmptyHint")}</p>
        </article>
      );
    }
    const title =
      view === "recovery" ? t("stats.keyWorkoutLongest") : t("stats.sessionReview");
    return (
      <article className="stats-card stats-session">
        <div className="stats-card-head">
          <div>
            <h2>{title}</h2>
          </div>
          <span className="stats-pill">{formatPillDate(sessionEntry.date, locale)}</span>
        </div>
        <div className="stats-work">
          <span className="stats-sport-ico">
            <SportIcon sport={sessionSport} size={24} />
          </span>
          <div>
            <h3>{sessionName}</h3>
            <p className="stats-work-sub">{sessionSportLabel}</p>
          </div>
        </div>
        <dl className="stats-session-nums">
          <div>
            <dt>{t("stats.timeAxisLabel")}</dt>
            <dd>{formatShortSeconds(sessionDuration)}</dd>
          </div>
          {sessionDistance != null && (
            <div>
              <dt>{t("stats.distanceLabel")}</dt>
              <dd>{formatKm(sessionDistance)}</dd>
            </div>
          )}
          {sessionHr != null && (
            <div>
              <dt>{t("stats.avgHrLabel")}</dt>
              <dd>{`${Math.round(sessionHr)} ${t("unit.bpm")}`}</dd>
            </div>
          )}
        </dl>
        <div className="stats-session-trace">
          <div className="stats-trace-head">
            <small>{t("stats.hrSeriesLabel")}</small>
          </div>
          <SessionHrChart
            series={hrSeries}
            durationSec={sessionDuration}
            color="var(--eh-hot, var(--eh-salmon))"
            ariaLabel={t("stats.hrSeriesLabel")}
            emptyLabel={t("stats.hrSeriesMissing")}
            formatTime={(seconds) => formatClockMinutes(seconds / 60)}
          />
        </div>
        <div className="stats-session-foot">
          <Link
            className="journal-link text-xs"
            to={`/pro?activity=${encodeURIComponent(sessionEntry.id)}`}
          >
            {t("stats.openSession")}
          </Link>
        </div>
      </article>
    );
  })();

  const log = (
    <article className="stats-card stats-log">
      <div className="stats-card-head">
        <div>
          <h2>{t("stats.completedTitle")}</h2>
        </div>
      </div>
      {periodSessions.length === 0 ? (
        <p className="stats-empty">{t("stats.emptyPeriod")}</p>
      ) : (
        <div className="stats-pick-list">
          {periodSessions.map((entry) => {
            const selected = sessionEntry?.id === entry.id;
            return (
              <button
                key={entry.id}
                type="button"
                data-pick={entry.id}
                aria-pressed={selected}
                className={`stats-pick${selected ? " on" : ""}`}
                onClick={() => selectSession(entry)}
              >
                <small>{entry.weekdayShort}</small>
                <span className="stats-pick-ico">
                  <SportIcon sport={entry.sport} size={17} />
                </span>
                <span className="stats-pick-sport">{t(SPORT_LABEL_KEY[entry.sport])}</span>
                {entry.distanceM > 0 && (
                  <small className="km">
                    {formatKm(entry.distanceM)}
                  </small>
                )}
                <b>{formatClockMinutes(entry.minutes)}</b>
              </button>
            );
          })}
        </div>
      )}
      <p className="stats-card-sub stats-log-hint">{t("stats.completedHint")}</p>
    </article>
  );

  const nodes: Record<string, ReactNode> = {
    banner: banner ? <div className="stats-banner" key="banner">{banner}</div> : null,
    kpis: <div className="stats-kpis-wrap" key="kpis">{kpis}</div>,
    rhythm: <div className="stats-rhythm-wrap" key="rhythm">{rhythm}</div>,
    sports: <div className="stats-sports-wrap" key="sports">{sports}</div>,
    recovery: <div className="stats-recovery-wrap" key="recovery">{recoveryCard}</div>,
    session: <div className="stats-session-wrap" key="session">{session}</div>,
    log: <div className="stats-log-wrap" key="log">{log}</div>,
  };
  const orderByView: Record<StatsView, string[]> = {
    overview: ["banner", "kpis", "rhythm", "sports", "recovery", "session"],
    workouts: ["session", "log", "rhythm", "sports", "kpis", "recovery", "banner"],
    recovery: ["recovery", "kpis", "rhythm", "sports", "session", "banner"],
  };

  return (
    <section className="stats-summary" aria-label={t("stats.tabSummary")}>
      <div className="stats-view-tabs" role="tablist" aria-label={t("stats.viewLabel")}>
        {(["overview", "workouts", "recovery"] as const).map((item, index) => (
          <button
            key={item}
            id={`stats-view-tab-${item}`}
            type="button"
            role="tab"
            aria-selected={view === item}
            aria-controls="stats-view-panel"
            tabIndex={rovingTabIndex(view === item)}
            className={`stats-view-tab${view === item ? " active" : ""}`}
            onClick={() => setView(item)}
            onKeyDown={onRovingTabKeyDown}
          >
            <b aria-hidden="true">{["A", "B", "C"][index]}</b>{" "}
            {item === "overview"
              ? t("stats.viewOverview")
              : item === "workouts"
                ? t("stats.viewWorkouts")
                : t("stats.viewRecovery")}
          </button>
        ))}
      </div>

      <div className="stats-toolbar">
        <div className="stats-period-tabs" role="group" aria-label={t("stats.periodLabel")}>
          {(["week", "month", "days90"] as const).map((item) => (
            <button
              key={item}
              type="button"
              aria-pressed={kind === item}
              className={kind === item ? "stats-seg active" : "stats-seg"}
              onClick={() => {
                setKind(item);
                setOffset(0);
              }}
            >
              {t(`stats.period_${item}`)}
            </button>
          ))}
        </div>

        <div className="stats-stepper">
          <button
            type="button"
            className="stats-step-btn"
            aria-label={t("shareCard.prevPeriod")}
            onClick={() => setOffset((value) => value - 1)}
          >
            ←
          </button>
          <span className="stats-range-label">{summary.rangeLabel}</span>
          <button
            type="button"
            className="stats-step-btn"
            disabled={offset >= 0}
            aria-label={t("shareCard.nextPeriod")}
            onClick={() => setOffset((value) => Math.min(0, value + 1))}
          >
            →
          </button>
          {offset < 0 && (
            <button
              type="button"
              className="journal-link text-xs"
              onClick={() => setOffset(0)}
            >
              {t("stats.currentPeriod")}
            </button>
          )}
        </div>

        {!demo && (
          <button
            type="button"
            className={PRIMARY_BUTTON + " stats-share-cta"}
            onClick={() =>
              setShareState({
                mode: kind === "month" ? "month" : "week",
                offset: kind === "days90" ? 0 : offset,
              })
            }
          >
            {t(kind === "month" ? "stats.shareMonth" : "stats.shareWeek")}
          </button>
        )}
      </div>

      <div
        id="stats-view-panel"
        role="tabpanel"
        aria-labelledby={`stats-view-tab-${view}`}
        className={`stats-dashboard stats-view-${view}`}
      >
        {orderByView[view].map((key) => nodes[key])}
      </div>

      {shareState && (
        <ShareCardModal
          activities={activities}
          volume={volume}
          initialMode={shareState.mode}
          initialDate={today}
          initialOffset={shareState.offset}
          hasFullHistory
          onClose={() => setShareState(null)}
        />
      )}
    </section>
  );
}
