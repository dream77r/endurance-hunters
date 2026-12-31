import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { apiRequest, type Activity, type PeriodRecoverySummary } from "../api";
import type { SportGroup } from "../analyticsCards";
import { isDemoSession } from "../authSession";
import { formatDistance, journalDate } from "../format";
import {
  buildPeriodSummary,
  formatDeltaPct,
  formatPeriodShortDuration,
  type PeriodKind,
} from "../periodStats";
import { Link } from "../router";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";
import { ShareCardModal, type ShareModalMode } from "./LazyShareCardModal";
import { KpiIcon, RecoveryIcon, SportIcon } from "./StatsIcons";
import type { DailyLoadPoint } from "./TrainingLoadChart";

const RANK_TONES = [
  "var(--eh-salmon)",
  "var(--eh-ink)",
  "var(--eh-ink-2)",
  "var(--eh-ink-3)",
  "var(--eh-border-strong)",
] as const;

function rankTone(index: number): string {
  return RANK_TONES[Math.min(index, RANK_TONES.length - 1)];
}

function sessionTone(sessionIndex: number, isToday: boolean): string {
  if (isToday) {
    return sessionIndex === 0 ? "var(--eh-salmon)" : "var(--eh-blush-border)";
  }
  return sessionIndex === 0
    ? "var(--eh-ink)"
    : sessionIndex === 1
      ? "var(--eh-ink-2)"
      : "var(--eh-ink-3)";
}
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

function formatSleepMinutes(minutes: number | null | undefined, hourUnit: string, minUnit: string): string {
  if (minutes == null || !Number.isFinite(minutes) || minutes <= 0) return "—";
  const total = Math.round(minutes);
  return `${Math.floor(total / 60)} ${hourUnit} ${total % 60} ${minUnit}`;
}

function formatCompactMinutes(minutes: number, hourUnit: string, minUnit: string): string {
  if (minutes >= 60) {
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m > 0 ? `${h}${hourUnit} ${m}${minUnit}` : `${h}${hourUnit}`;
  }
  return `${minutes}${minUnit}`;
}

function markerPositionPct(
  value: number | null | undefined,
  minVal: number | null | undefined,
  maxVal: number | null | undefined,
): number | null {
  if (value == null || minVal == null || maxVal == null) return null;
  if (maxVal <= minVal) return 50;
  return Math.max(8, Math.min(92, Math.round(((value - minVal) / (maxVal - minVal)) * 100)));
}

export function PeriodStatsView({
  activities,
  volume,
  today,
  locale,
  hasSession,
}: {
  activities: Activity[];
  volume: DailyLoadPoint[];
  today: string;
  locale: string;
  hasSession: boolean;
}) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<PeriodKind>("week");
  const [offset, setOffset] = useState(0);
  const [monthView, setMonthView] = useState<"calendar" | "bars">("calendar");
  const [recovery, setRecovery] = useState<PeriodRecoverySummary | null>(null);
  const [shareState, setShareState] = useState<{ mode: ShareModalMode; offset: number } | null>(null);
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

  const units = { hour: t("unit.hour"), minute: t("unit.minute") };
  const noData = t("common.noData");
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
    () => Math.max(30, ...summary.days.map((d) => d.minutes)),
    [summary.days],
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

  const sleepVal = recovery?.sleep_minutes_median ?? recovery?.sleep_minutes_avg ?? null;
  const hrvVal = recovery?.hrv_ms_median ?? recovery?.hrv_ms_avg ?? null;
  const rhrVal = recovery?.resting_hr_median ?? recovery?.resting_hr_avg ?? null;
  const stressVal = recovery?.stress_median ?? recovery?.stress_avg ?? null;

  const recoveryCards = [
    {
      key: "sleep" as const,
      label: t("stats.recSleep"),
      value: formatSleepMinutes(sleepVal, t("unit.hour"), t("unit.minute")),
      range:
        recovery?.sleep_minutes_min != null && recovery?.sleep_minutes_max != null
          ? `${formatCompactMinutes(Math.round(recovery.sleep_minutes_min), t("unit.hour"), t("unit.minute"))} – ${formatCompactMinutes(Math.round(recovery.sleep_minutes_max), t("unit.hour"), t("unit.minute"))}`
          : null,
      pos: markerPositionPct(sleepVal, recovery?.sleep_minutes_min, recovery?.sleep_minutes_max),
      days: recovery?.sleep_days ?? 0,
    },
    {
      key: "hrv" as const,
      label: t("stats.recHrv"),
      value: hrvVal != null ? `${Math.round(hrvVal)} ${t("unit.ms")}` : "—",
      range:
        recovery?.hrv_ms_min != null && recovery?.hrv_ms_max != null
          ? `${Math.round(recovery.hrv_ms_min)}–${Math.round(recovery.hrv_ms_max)} ${t("unit.ms")}`
          : null,
      pos: markerPositionPct(hrvVal, recovery?.hrv_ms_min, recovery?.hrv_ms_max),
      days: recovery?.hrv_days ?? 0,
    },
    {
      key: "rhr" as const,
      label: t("stats.recRhr"),
      value: rhrVal != null ? `${Math.round(rhrVal)} ${t("unit.bpm")}` : "—",
      range:
        recovery?.resting_hr_min != null && recovery?.resting_hr_max != null
          ? `${Math.round(recovery.resting_hr_min)}–${Math.round(recovery.resting_hr_max)} ${t("unit.bpm")}`
          : null,
      pos: markerPositionPct(rhrVal, recovery?.resting_hr_min, recovery?.resting_hr_max),
      days: recovery?.resting_hr_days ?? 0,
    },
    {
      key: "stress" as const,
      label: t("stats.recStress"),
      value: stressVal != null ? String(Math.round(stressVal)) : "—",
      range:
        recovery?.stress_min != null && recovery?.stress_max != null
          ? `${Math.round(recovery.stress_min)}–${Math.round(recovery.stress_max)}`
          : null,
      pos: markerPositionPct(stressVal, recovery?.stress_min, recovery?.stress_max),
      days: recovery?.stress_days ?? 0,
    },
  ];

  return (
    <section className="stats-summary" aria-label={t("stats.tabSummary")}>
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

      {/* KPI Strip with integrated Plan vs Fact progress & icons */}
      <div className="stats-kpi-grid">
        <article className="stats-card stats-kpi">
          <div className="stats-kpi-top">
            <span className="stats-icon-chip">
              <KpiIcon kind="duration" size={15} />
            </span>
            <p className="stats-kpi-label">{t("stats.kpiDuration")}</p>
            {durationPlanPct != null && (
              <span className="stats-plan-pill" title={t("stats.planFactTitle")}>
                {durationPlanPct}%
              </span>
            )}
          </div>
          <strong className="stats-kpi-value">
            {formatPeriodShortDuration(summary.totals.totalDurationSec, units)}
          </strong>
          {durationPlanPct != null && plannedSec != null && (
            <div className="stats-kpi-progress">
              <div className="stats-kpi-track" aria-hidden="true">
                <span style={{ width: `${Math.min(100, Math.max(0, durationPlanPct))}%` }} />
              </div>
              <small>
                {t("stats.ofPlan", { value: formatPeriodShortDuration(plannedSec, units) })}
              </small>
            </div>
          )}
          <p className="stats-kpi-meta">
            {durationDelta ? `${durationDelta} ${prevLabel}` : t("stats.noComparison")}
          </p>
        </article>

        <article className="stats-card stats-kpi">
          <div className="stats-kpi-top">
            <span className="stats-icon-chip">
              <KpiIcon kind="distance" size={15} />
            </span>
            <p className="stats-kpi-label">{t("stats.kpiDistance")}</p>
            {distancePlanPct != null && (
              <span className="stats-plan-pill">{distancePlanPct}%</span>
            )}
          </div>
          <strong className="stats-kpi-value">
            {summary.totals.totalDistanceM != null
              ? formatDistance(summary.totals.totalDistanceM, noData, t("unit.km"), t("unit.m"))
              : "—"}
          </strong>
          {distancePlanPct != null && plannedDist != null && (
            <div className="stats-kpi-progress">
              <div className="stats-kpi-track" aria-hidden="true">
                <span style={{ width: `${Math.min(100, Math.max(0, distancePlanPct))}%` }} />
              </div>
              <small>
                {t("stats.ofPlan", {
                  value: formatDistance(plannedDist, noData, t("unit.km"), t("unit.m")),
                })}
              </small>
            </div>
          )}
          <p className="stats-kpi-meta">
            {distanceDelta ? `${distanceDelta} ${prevLabel}` : t("stats.distanceHint")}
          </p>
        </article>

        <article className="stats-card stats-kpi">
          <div className="stats-kpi-top">
            <span className="stats-icon-chip">
              <KpiIcon kind="workouts" size={15} />
            </span>
            <p className="stats-kpi-label">{t("stats.kpiWorkouts")}</p>
            {sessionsPlanPct != null && (
              <span className="stats-plan-pill">{sessionsPlanPct}%</span>
            )}
          </div>
          <strong className="stats-kpi-value">
            {summary.totals.activityCount}
            {plannedSessions > 0 && <span className="stats-kpi-sub">/{plannedSessions}</span>}
          </strong>
          {sessionsPlanPct != null && (
            <div className="stats-kpi-progress">
              <div className="stats-kpi-track" aria-hidden="true">
                <span style={{ width: `${Math.min(100, Math.max(0, sessionsPlanPct))}%` }} />
              </div>
              <small>
                {t("stats.planSessionsDone", { done: completedPlanned, total: plannedSessions })}
              </small>
            </div>
          )}
          <p className="stats-kpi-meta">
            {summary.totals.avgRpe != null
              ? t("stats.avgRpe", { value: summary.totals.avgRpe.toFixed(1) })
              : summary.deltaCount != null
                ? `${summary.deltaCount >= 0 ? "+" : "−"}${Math.abs(summary.deltaCount)} ${prevLabel}`
                : t("stats.noComparison")}
          </p>
        </article>

        <article className="stats-card stats-kpi">
          <div className="stats-kpi-top">
            <span className="stats-icon-chip">
              <KpiIcon kind="streak" size={15} />
            </span>
            <p className="stats-kpi-label">{t("stats.kpiActiveDays")}</p>
          </div>
          <strong className="stats-kpi-value">
            {summary.totals.activeDays}
            <span className="stats-kpi-sub">/{summary.bounds.days}</span>
          </strong>
          <div className="stats-kpi-progress">
            <div className="stats-kpi-track" aria-hidden="true">
              <span style={{ width: `${Math.min(100, Math.max(0, activeDaysPct))}%` }} />
            </div>
            <small>{t("stats.activeShare", { pct: activeDaysPct })}</small>
          </div>
          <p className="stats-kpi-meta">
            {summary.bestStreakDays > 1
              ? t("stats.bestStreak", { count: summary.bestStreakDays })
              : t("stats.restBalance")}
          </p>
        </article>
      </div>

      {/* Main two-column visual row: Rhythm + Sports Breakdown */}
      <div className="stats-main-grid">
        <article className="stats-card">
          <div className="stats-card-head">
            <div>
              <h3>{t("stats.rhythmTitle")}</h3>
              <p className="stats-card-sub">{summary.rangeLabel}</p>
            </div>
            {kind === "month" && (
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
            )}
          </div>

          {kind === "week" && (
            <div className="stats-bars" role="list" aria-label={t("stats.rhythmTitle")}>
              {summary.days.map((day) => {
                const heightPct =
                  day.minutes > 0 ? Math.max(14, Math.round((day.minutes / maxDayMinutes) * 100)) : 0;
                const sessionDetails = day.sessions
                  .map((s) => `${s.name || t(SPORT_LABEL_KEY[s.sport])} (${s.minutes} ${t("unit.minute")})`)
                  .join(" + ");
                const totalSessionMin = Math.max(
                  1,
                  day.sessions.reduce((sum, s) => sum + s.minutes, 0),
                );
                return (
                  <div
                    key={day.date}
                    role="listitem"
                    className={`stats-bar-col${day.isToday ? " is-today" : ""}`}
                    title={`${day.date}: ${sessionDetails || noData}`}
                  >
                    <span className="stats-bar-val">
                      {day.minutes > 0 ? formatCompactMinutes(day.minutes, t("unit.hour"), t("unit.minute")) : ""}
                    </span>
                    <div className="stats-bar-track">
                      {heightPct > 0 && (
                        <div className="stats-bar-stack" style={{ height: `${heightPct}%` }}>
                          {day.sessions.map((session, sIdx) => (
                            <div
                              key={sIdx}
                              className="stats-bar-seg"
                              style={{
                                flexGrow: Math.max(1, session.minutes),
                                minHeight: `${Math.max(16, Math.round((session.minutes / totalSessionMin) * 100))}%`,
                                backgroundColor: sessionTone(sIdx, day.isToday),
                              }}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                    <span className="stats-bar-day">{day.weekdayShort}</span>
                    <div className="stats-bar-icons" aria-hidden="true">
                      {day.sessions.slice(0, 2).map((session, sIdx) => (
                        <span
                          key={sIdx}
                          className={`stats-mini-sport-badge${day.isToday ? " is-accent" : ""}`}
                        >
                          <SportIcon sport={session.sport} size={12} />
                        </span>
                      ))}
                      {day.count > 2 && <span className="stats-mini-more">+{day.count - 2}</span>}
                    </div>
                  </div>
                );
              })}
            </div>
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
                          <span
                            className="stats-cal-count"
                            aria-label={t("stats.sessionsCount", { count: day.count })}
                          >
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
                  bucket.minutes > 0
                    ? Math.max(10, Math.round((bucket.minutes / maxWeekMinutes) * 100))
                    : 0;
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

        <article className="stats-card">
          <div className="stats-card-head">
            <div>
              <h3>{t("stats.sportsTitle")}</h3>
              <p className="stats-card-sub">{t("stats.sportsSub")}</p>
            </div>
          </div>

          {summary.bySport.length === 0 ? (
            <p className="stats-empty">{t("stats.emptyPeriod")}</p>
          ) : (
            <>
              <div className="stats-sport-stack" aria-hidden="true">
                {summary.bySport.map((row, idx) => (
                  <span
                    key={row.sport}
                    style={{
                      width: `${Math.max(4, row.sharePct)}%`,
                      backgroundColor: rankTone(idx),
                    }}
                  />
                ))}
              </div>
              <ul className="stats-sport-list">
                {summary.bySport.map((row, idx) => (
                  <li key={row.sport}>
                    <span
                      className={`stats-sport-icon-box${idx === 0 ? " is-accent" : ""}`}
                    >
                      <SportIcon sport={row.sport} size={16} />
                    </span>
                    <div className="stats-sport-mid">
                      <div className="stats-sport-name">
                        <span>{t(SPORT_LABEL_KEY[row.sport])}</span>
                        <small>{row.sharePct}%</small>
                      </div>
                      <div className="stats-sport-bar" aria-hidden="true">
                        <span
                          style={{
                            width: `${Math.max(5, row.sharePct)}%`,
                            backgroundColor: rankTone(idx),
                          }}
                        />
                      </div>
                    </div>
                    <span className="stats-sport-nums">
                      <strong>{formatPeriodShortDuration(row.durationSec, units)}</strong>
                      <small>
                        {[
                          row.distanceM > 0
                            ? formatDistance(row.distanceM, noData, t("unit.km"), t("unit.m"))
                            : null,
                          t("stats.sessionsCount", { count: row.count }),
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </article>
      </div>

      {/* Bottom two-column row: Recovery Median + Range & Highlights */}
      <div className="stats-main-grid">
        <article className="stats-card">
          <div className="stats-card-head">
            <div>
              <h3>{t("stats.recoveryTitle")}</h3>
              <p className="stats-card-sub">{t("stats.recoverySub")}</p>
            </div>
          </div>
          <dl className="stats-recovery-grid">
            {recoveryCards.map((item) => (
              <div key={item.key} className="stats-rec-cell">
                <dt className="stats-rec-head">
                  <span className="stats-icon-chip stats-icon-chip-sm">
                    <RecoveryIcon kind={item.key} size={14} />
                  </span>
                  <span>{item.label}</span>
                </dt>
                <dd>{item.value}</dd>
                {item.pos != null && (
                  <div className="stats-range-bar" aria-hidden="true">
                    <span className="stats-range-dot" style={{ left: `${item.pos}%` }} />
                  </div>
                )}
                <small>
                  {item.range
                    ? `${item.range}${recovery ? ` · ${t("stats.daysMeasured", { count: item.days, total: recovery.days_total })}` : ""}`
                    : item.days > 0 && recovery
                      ? t("stats.daysMeasured", { count: item.days, total: recovery.days_total })
                      : noData}
                </small>
              </div>
            ))}
          </dl>
        </article>

        <article className="stats-card stats-highlight-card">
          <div className="stats-card-head">
            <div>
              <h3>{t("stats.highlightTitle")}</h3>
              <p className="stats-card-sub">{t("stats.highlightSub")}</p>
            </div>
          </div>

          {summary.longestSession ? (
            <div className="stats-highlight-box">
              <div className="stats-highlight-meta">
                <span className="stats-sport-icon-box stats-sport-icon-sm is-accent">
                  <SportIcon sport={summary.longestSession.sport} size={14} />
                </span>
                <span>{t(SPORT_LABEL_KEY[summary.longestSession.sport])}</span>
                <span>·</span>
                <span>{journalDate(summary.longestSession.date, locale)}</span>
              </div>
              <strong className="stats-highlight-name">
                {summary.longestSession.name || t(SPORT_LABEL_KEY[summary.longestSession.sport])}
              </strong>
              <p className="stats-highlight-nums">
                {[
                  formatPeriodShortDuration(summary.longestSession.durationSec, units),
                  summary.longestSession.distanceM != null
                    ? formatDistance(summary.longestSession.distanceM, noData, t("unit.km"), t("unit.m"))
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <Link
                className="journal-link text-xs"
                to={`/pro?activity=${encodeURIComponent(summary.longestSession.id)}`}
              >
                {t("stats.inspectInPro")}
              </Link>
            </div>
          ) : (
            <p className="stats-empty">{t("stats.emptyPeriod")}</p>
          )}

          {!demo && (
            <div className="stats-share-row">
              <button
                type="button"
                className={SECONDARY_BUTTON}
                onClick={() =>
                  setShareState({ mode: "week", offset: kind === "week" ? offset : 0 })
                }
              >
                {t("stats.shareWeek")}
              </button>
              <button
                type="button"
                className={SECONDARY_BUTTON}
                onClick={() =>
                  setShareState({ mode: "month", offset: kind === "month" ? offset : 0 })
                }
              >
                {t("stats.shareMonth")}
              </button>
            </div>
          )}
        </article>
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
