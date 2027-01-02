import { YearReview } from "../components/YearReview";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { buildLoadGuide, latestThresholds, normalizeSport } from "../analyticsCards";
import {
  apiRequest,
  type Activity,
  type EfTrendSummary,
  type FtpTteSummary,
  type PowerPeaks,
  type PublicCard,
  type ThresholdVersion,
  type WeeklyZonesSummary,
} from "../api";
import { ZONE_COLORS } from "../analytics";
import { ActivityContextForm } from "../components/ActivityContextForm";
import {
  KeyMetricsCard,
  LoadGuideCard,
  PowerProfileCard,
} from "../components/AnalyticsCards";
import {
  EfTrendCard,
  FtpTteCard,
  PowerCurveComparisonCard,
  PowerUnitToggle,
  ZoneDistributionCard,
  type PowerUnit,
} from "../components/ProAnalyticsPanels";
import { PeriodStatsView } from "../components/PeriodStatsView";
import { ConsistencyHeatmapCard } from "../components/ConsistencyHeatmapCard";
import {
  IntervalBreakdownCard,
  type IntervalBreakdown,
} from "../components/IntervalBreakdownCard";
import { PersonalRecordsCard } from "../components/PersonalRecordsCard";
import { RacePredictionCard } from "../components/RacePredictionCard";
import { SportIcon } from "../components/StatsIcons";
import { buildConsistencyHeatmap } from "../lib/consistencyHeatmap";
import { computePersonalRecords, type PrScope } from "../lib/personalRecords";
import { computeRacePredictions } from "../lib/racePrediction";
import { ChartFrame, MultiLineChart, RouteMap, ZoneBars } from "../components/charts";
import { TrainingLoadChart, type DailyLoadPoint } from "../components/TrainingLoadChart";
import { isDemoSession } from "../authSession";
import { formatDistance, formatPace, journalDate, journalDuration, todayIso } from "../format";
import { onRovingTabKeyDown, rovingTabIndex } from "../lib/rovingTabs";
import { Link, navigate } from "../router";
import { INPUT, MUTED, SECONDARY_BUTTON } from "../styles";

type DailyVolume = DailyLoadPoint;
type StatsTab = "summary" | "analytics" | "session";
type Performance = {
  windows_sec: number[];
  extended_windows_sec?: number[];
  extended_power_watts?: Array<number | null>;
  pace_sec_km: Array<number | null>;
  zones_seconds: number[] | null;
  power_zones_sec?: number[] | null;
  hr_zones_sec?: number[] | null;
  hr_zone_basis?: string | null;
  ef?: number | null;
  score: number | null;
  drift_pct: number | null;
  samples: number;
  threshold_date: string | null;
  analytics_threshold_date?: string | null;
  exclude_from_analytics?: boolean;
  warnings?: string[];
  interval_breakdown?: IntervalBreakdown | null;
};

const WARNING_KEYS: Record<string, string> = {
  excluded_from_analytics: "pro.warnExcluded",
  gaps_in_stream: "pro.warnGaps",
  missing_power: "pro.warnMissingPower",
  missing_hr: "pro.warnMissingHr",
  missing_ftp: "pro.warnMissingFtp",
  missing_hr_threshold: "pro.warnMissingHrThreshold",
};

export function ProAnalyticsPage({
  hasSession,
  initialTab = "analytics",
}: {
  hasSession: boolean;
  initialTab?: "summary" | "analytics" | "session";
}) {
  const { t, i18n } = useTranslation();
  const [loaded, setLoaded] = useState(false);
  const noData = t("common.noData");
  const [activities, setActivities] = useState<Activity[]>([]);
  const [volume, setVolume] = useState<DailyVolume[]>([]);
  const [thresholds, setThresholds] = useState<ThresholdVersion[]>([]);
  const params = new URLSearchParams(window.location.search);
  const requested = params.get("activity");
  const sessionView = !!requested || params.get("view") === "session";
  const [tab, setTab] = useState<StatsTab>(sessionView ? "session" : initialTab);
  const [selected, setSelected] = useState("");
  const [result, setResult] = useState<Performance | null>(null);
  const [failed, setFailed] = useState(false);
  const [resultFailed, setResultFailed] = useState(false);
  const [unmergeNotice, setUnmergeNotice] = useState<string | null>(null);
  const [unmergeBusy, setUnmergeBusy] = useState(false);
  const [hygieneBusy, setHygieneBusy] = useState(false);
  const [hygieneNotice, setHygieneNotice] = useState<string | null>(null);
  const [cards, setCards] = useState<PublicCard[]>([]);
  const [peaks, setPeaks] = useState<PowerPeaks | null>(null);
  const [weeklyZones, setWeeklyZones] = useState<WeeklyZonesSummary | null>(null);
  const [efTrend, setEfTrend] = useState<EfTrendSummary | null>(null);
  const [ftpSummary, setFtpSummary] = useState<FtpTteSummary | null>(null);
  const [powerUnit, setPowerUnit] = useState<PowerUnit>("w");
  const [prScope, setPrScope] = useState<PrScope>("season");
  const [showPowerPanels, setShowPowerPanels] = useState(false);
  const today = todayIso();
  const locale = i18n.language;

  useEffect(() => {
    setTab(sessionView ? "session" : initialTab);
  }, [initialTab, sessionView, requested]);

  // Summary and workout links reuse this page. Drop the previous selection
  // while resolving a new deep link, including workouts outside the first page.
  useEffect(() => {
    if (requested) {
      setSelected("");
      setLoaded(false);
    }
  }, [requested]);

  function switchTab(next: StatsTab) {
    setTab(next);
    if (next === "summary") {
      if (window.location.pathname !== "/stats" || window.location.search) {
        navigate("/stats");
      }
    } else if (next === "analytics") {
      if (window.location.pathname !== "/pro" || window.location.search) {
        navigate("/pro");
      }
    } else if (next === "session") {
      const target = selected ? `/pro?activity=${encodeURIComponent(selected)}` : "/pro?view=session";
      if (window.location.pathname + window.location.search !== target) {
        navigate(target);
      }
    }
  }

  const refreshSummaries = useCallback(async (signal?: AbortSignal) => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const range = new URLSearchParams({ end: today, timezone: zone, days: "126" });
    const zoneRange = new URLSearchParams({ end: today, timezone: zone, days: "84" });
    const rows = await Promise.allSettled([
      apiRequest<{ items: Activity[] }>("/activities?limit=500", { signal }).then(async (data) => {
        // A first medal may predate the newest page. Never substitute another workout.
        if (requested && !data.items.some(a => a.id === requested)) {
          const historic = await apiRequest<Activity>("/activities/" + encodeURIComponent(requested), { signal });
          if (historic.id === requested) data.items.push(historic);
        }
        if (signal?.aborted) return;
        setActivities(data.items);
        setSelected((prev) =>
          prev && data.items.some((a) => a.id === prev)
            ? prev
            : requested
              ? data.items.find((a) => a.id === requested)?.id ?? ""
              : data.items[0]?.id ?? "",
        );
      }),
      apiRequest<DailyVolume[]>("/activities/summary/recorded-volume?" + range, { signal }).then((data) => {
        if (!signal?.aborted) setVolume(Array.isArray(data) ? data : []);
      }),
      apiRequest<PublicCard[]>("/social/cards", { signal }).then((data) => {
        if (!signal?.aborted) setCards(Array.isArray(data) ? data : []);
      }),
      apiRequest<PowerPeaks>("/activities/summary/power-peaks?days=90", { signal }).then((data) => {
        if (!signal?.aborted) setPeaks(data);
      }),
      apiRequest<{ thresholds: ThresholdVersion[] }>("/thresholds", { signal })
        .then((data) => {
          if (!signal?.aborted) setThresholds(Array.isArray(data?.thresholds) ? data.thresholds : []);
        })
        .catch(() => {
          if (!signal?.aborted) setThresholds([]);
        }),
      apiRequest<WeeklyZonesSummary>("/activities/summary/zones?" + zoneRange, { signal })
        .then((data) => {
          if (!signal?.aborted && data && Array.isArray(data.weeks)) setWeeklyZones(data);
        })
        .catch(() => {
          if (!signal?.aborted) setWeeklyZones(null);
        }),
      apiRequest<EfTrendSummary>(`/activities/summary/ef-trend?end=${today}&days=84`, { signal })
        .then((data) => {
          if (!signal?.aborted && data && typeof data.verdict === "string") setEfTrend(data);
        })
        .catch(() => {
          if (!signal?.aborted) setEfTrend(null);
        }),
      apiRequest<FtpTteSummary>(`/activities/summary/ftp-estimate?end=${today}&days=84`, { signal })
        .then((data) => {
          if (!signal?.aborted && data && typeof data.basis === "string") setFtpSummary(data);
        })
        .catch(() => {
          if (!signal?.aborted) setFtpSummary(null);
        }),
    ]);
    if (signal?.aborted) return;
    setFailed(rows.slice(0, 4).some((row) => row.status === "rejected"));
    setLoaded(true);
  }, [requested, today]);

  useEffect(() => {
    if (!hasSession) return;
    const abort = new AbortController();
    void refreshSummaries(abort.signal);
    return () => abort.abort();
  }, [hasSession, refreshSummaries]);

  useEffect(() => {
    setResult(null);
    setResultFailed(false);
    setUnmergeNotice(null);
    setHygieneNotice(null);
    if (!selected || !hasSession) return;
    const abort = new AbortController();
    void apiRequest<Performance>(`/activities/${selected}/performance`, { signal: abort.signal })
      .then((data) => {
        if (!abort.signal.aborted) setResult(data);
      })
      .catch(() => {
        if (!abort.signal.aborted) setResultFailed(true);
      });
    return () => abort.abort();
  }, [selected, hasSession]);

  async function unmerge(id: string) {
    setUnmergeBusy(true);
    setUnmergeNotice(null);
    try {
      const data = await apiRequest<{ unmerged: string[] }>(`/activities/${id}/unmerge`, {
        method: "POST",
      });
      setUnmergeNotice(t("settings.unmerged", { count: data.unmerged.length }));
      const refreshed = await apiRequest<{ items: Activity[] }>("/activities?limit=500");
      setActivities(refreshed.items);
    } catch {
      setUnmergeNotice(t("common.error"));
    } finally {
      setUnmergeBusy(false);
    }
  }

  async function toggleExclude(id: string, exclude: boolean) {
    setHygieneBusy(true);
    setHygieneNotice(null);
    try {
      const updated = await apiRequest<Activity>(`/activities/${id}/analytics`, {
        method: "PATCH",
        body: { exclude_from_analytics: exclude },
      });
      setActivities((items) => items.map((item) => (item.id === updated.id ? updated : item)));
      const perf = await apiRequest<Performance>(`/activities/${id}/performance`);
      setResult(perf);
      await refreshSummaries();
      setHygieneNotice(t("pro.hygieneUpdated"));
    } catch {
      setHygieneNotice(t("common.error"));
    } finally {
      setHygieneBusy(false);
    }
  }

  async function recalculate(id: string, reset = false) {
    setHygieneBusy(true);
    setHygieneNotice(null);
    try {
      const perf = await apiRequest<Performance>(`/activities/${id}/recalculate`, {
        method: "POST",
        body: reset ? { reset: true } : { threshold_date: today },
      });
      setResult(perf);
      await refreshSummaries();
      setHygieneNotice(
        t("pro.hygieneRecalcNotice", { date: date(perf.threshold_date) }),
      );
    } catch {
      setHygieneNotice(t("common.error"));
    } finally {
      setHygieneBusy(false);
    }
  }

  const date = (iso: string | null) => journalDate(iso, i18n.language);
  const pacePoints = result?.pace_sec_km.flatMap((v, i) => (v === null ? [] : [{ x: result.windows_sec[i] / 60, y: v }])) ?? [];
  const zones = result?.zones_seconds?.flatMap((seconds, i) => (seconds > 0 ? [{ zone: "Z" + (i + 1), seconds }] : [])) ?? [];
  const located = cards.find((card) => card.activity_id === selected)?.clipped_track ?? [];
  const loadModel = buildLoadGuide(today, volume);
  const latestMap = latestThresholds(thresholds, today);
  const weightKg = ftpSummary?.weight_kg ?? peaks?.weight_kg ?? latestMap.weight_kg?.value ?? null;

  const activity = activities.find((a) => a.id === selected);
  const excluded = Boolean(result?.exclude_from_analytics ?? activity?.exclude_from_analytics);
  const warnings = (result?.warnings ?? []).filter((code) => code in WARNING_KEYS);

  const hasPowerPeaks = Boolean(
    peaks &&
      ((peaks.extended_power_watts ?? peaks.power_watts).some((v) => v !== null && Number.isFinite(v))),
  );
  const hasPowerData = Boolean(
    hasPowerPeaks ||
      (efTrend?.points?.length ?? 0) > 0 ||
      ftpSummary?.confirmed_ftp_watts != null ||
      ftpSummary?.estimated_ftp_watts != null ||
      latestMap.ftp_watts != null,
  );
  const hasSessionRichZones = Boolean(
    (result?.power_zones_sec?.some((s) => s > 0) ?? false) ||
      (result?.hr_zones_sec?.some((s) => s > 0) ?? false),
  );
  const hasSessionPower = Boolean(
    result?.extended_power_watts?.some((v) => v !== null && Number.isFinite(v)),
  );
  const durUnits = { hour: t("unit.hour"), minute: t("unit.minute"), sec: t("unit.sec") };

  const headingTitle = t("stats.title");
  const headingSub =
    tab === "summary"
      ? t("stats.subtitle")
      : tab === "analytics"
        ? t("pro.subtitle")
        : t("stats.sessionSubtitle");

  return (
    <main className="journal-page journal-trends">
      <div className="stats-page-head">
        <div>
          <h2>{headingTitle}</h2>
          <p className="stats-page-sub">{headingSub}</p>
        </div>
        {hasSession && (
          <div className="stats-mode-tabs" role="tablist" aria-label={t("stats.title")}>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "summary"}
              tabIndex={rovingTabIndex(tab === "summary")}
              className={tab === "summary" ? "stats-tab active" : "stats-tab"}
              onClick={() => switchTab("summary")}
              onKeyDown={onRovingTabKeyDown}
            >
              {t("stats.tabSummary")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "analytics"}
              tabIndex={rovingTabIndex(tab === "analytics")}
              className={tab === "analytics" ? "stats-tab active" : "stats-tab"}
              onClick={() => switchTab("analytics")}
              onKeyDown={onRovingTabKeyDown}
            >
              {t("stats.tabPro")}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "session"}
              tabIndex={rovingTabIndex(tab === "session")}
              className={tab === "session" ? "stats-tab active" : "stats-tab"}
              onClick={() => switchTab("session")}
              onKeyDown={onRovingTabKeyDown}
            >
              {t("stats.tabSession")}
            </button>
          </div>
        )}
      </div>

      {!hasSession && <p className={MUTED}>{t("pro.loginRequired")}</p>}
      {hasSession && !loaded && <p role="status">{t("common.loading")}</p>}
      {(failed || resultFailed) && <p className={MUTED} role="alert">{t("common.error")}</p>}

      {hasSession && tab === "summary" && (
        <PeriodStatsView
          activities={activities}
          volume={volume}
          today={today}
          locale={locale}
          hasSession={hasSession}
          banner={<YearReview />}
        />
      )}

      {hasSession && tab === "analytics" && (
        <div className="trends-stack">
          {loaded && !failed && !activities.length && volume.length < 2 && !hasPowerData && !thresholds.length && (
            <div className="stats-card trends-empty-banner">
              <p>{t("settings.activitiesEmpty")}</p>
              <Link className="journal-link" to="/settings">{t("today.import")}</Link>
            </div>
          )}

          <div className="trends-toolbar">
            <div className="trends-toolbar-info">
              <strong>{t("pro.sectionFitness")}</strong>
              <span>{t("pro.trendsWindowNote")}</span>
            </div>
            <div className="trends-toolbar-controls">
              <PowerUnitToggle unit={powerUnit} onChange={setPowerUnit} />
              <Link to="/calendar?tool=thresholds" className={`${SECONDARY_BUTTON} !min-h-[34px] !px-3 !py-1 text-xs`}>
                {t("planner.tool_thresholds")}
              </Link>
            </div>
          </div>

          <div className="analytics-cards">
            <LoadGuideCard model={loadModel}>
              <TrainingLoadChart volume={volume} emptyLabel={noData} formatDate={date} />
            </LoadGuideCard>
            <KeyMetricsCard
              thresholds={thresholds}
              onDate={today}
              locale={locale}
              unit={powerUnit}
              onUnitChange={setPowerUnit}
              weightKg={weightKg}
              ftpEstimate={ftpSummary}
              hideUnitToggle
            />
          </div>

          <ZoneDistributionCard
            sessionPowerZones={result?.power_zones_sec ?? null}
            sessionHrZones={result?.hr_zones_sec ?? null}
            sessionHrBasis={result?.hr_zone_basis ?? null}
            weeklyZones={weeklyZones}
            locale={locale}
            defaultScope="weeks"
            lockedScope="weeks"
          />

          <ConsistencyHeatmapCard
            model={buildConsistencyHeatmap(activities, today)}
            locale={locale}
          />

          <PersonalRecordsCard
            records={computePersonalRecords(activities, peaks, today, prScope)}
            scope={prScope}
            onScopeChange={setPrScope}
            powerUnit={powerUnit}
            weightKg={weightKg}
            locale={locale}
          />

          <RacePredictionCard
            prediction={computeRacePredictions(activities, thresholds, today)}
            locale={locale}
          />

          <div className="trends-section-head">
            <div>
              <h3>{t("pro.sectionPower")}</h3>
              <p className="stats-card-sub">{t("pro.sectionPowerSub")}</p>
            </div>
            {!hasPowerData && showPowerPanels && (
              <button
                type="button"
                className="journal-link text-xs"
                onClick={() => setShowPowerPanels(false)}
              >
                {t("pro.hidePowerPanels")}
              </button>
            )}
          </div>

          {hasPowerData || showPowerPanels ? (
            <div className="analytics-cards">
              <EfTrendCard trend={efTrend} locale={locale} />
              <FtpTteCard
                summary={ftpSummary}
                unit={powerUnit}
                weightKg={weightKg}
                locale={locale}
                today={today}
                readOnly={isDemoSession()}
                onConfirmed={() => refreshSummaries()}
              />
              <PowerCurveComparisonCard
                peaks={peaks}
                sessionWindows={result?.extended_windows_sec ?? result?.windows_sec}
                sessionPower={result?.extended_power_watts}
                unit={powerUnit}
                weightKg={weightKg}
                onUnitChange={setPowerUnit}
                locale={locale}
                hideUnitToggle
              />
              <PowerProfileCard peaks={peaks} locale={locale} unit={powerUnit} weightKg={weightKg} />
            </div>
          ) : (
            <div className="stats-card trends-power-empty">
              <div className="min-w-0">
                <h4>{t("pro.powerEmptyTitle")}</h4>
                <p className="stats-card-sub">{t("pro.powerEmptyHint")}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  onClick={() => setShowPowerPanels(true)}
                >
                  {t("pro.showPowerPanels")}
                </button>
                <Link to="/calendar?tool=thresholds" className="journal-link text-xs">
                  {t("pro.metricsAdd")}
                </Link>
              </div>
            </div>
          )}

          {activities.length > 0 && (
            <div className="stats-card trends-session-cta">
              <div className="min-w-0">
                <h4>{t("pro.sessionCtaTitle")}</h4>
                <p className="stats-card-sub">{t("pro.sessionCtaHint")}</p>
              </div>
              <button
                type="button"
                className={SECONDARY_BUTTON}
                onClick={() => switchTab("session")}
              >
                {t("stats.tabSession")} →
              </button>
            </div>
          )}
        </div>
      )}

      {hasSession && tab === "session" && (
        <div className="trends-stack">
          {loaded && requested && !activities.some((a) => a.id === requested) && (
            <p role="status">{t("pro.notFound")}</p>
          )}
          {loaded && !activities.length && (
            <div className="stats-card trends-empty-banner">
              <p>{t("settings.activitiesEmpty")}</p>
              <Link className="journal-link" to="/settings">{t("today.import")}</Link>
            </div>
          )}
          {activity && (
            <>
              <section className="stats-card session-header-card">
                <div className="session-picker-row">
                  <span className="stats-sport-icon-box is-accent">
                    <SportIcon sport={normalizeSport(activity.sport)} size={18} />
                  </span>
                  <label className="session-picker-label">
                    <span>{t("pro.chooseWorkout")}</span>
                    <select
                      className={INPUT}
                      value={selected}
                      onChange={(e) => setSelected(e.target.value)}
                    >
                      {activities.map((a) => (
                        <option key={a.id} value={a.id}>
                          {date(a.start_at)} · {a.name || t("sport." + a.sport)}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <dl className="session-kpi-grid">
                  <div className="session-kpi-tile">
                    <dt>{t("pro.duration")}</dt>
                    <dd>{journalDuration(activity.duration_sec, durUnits)}</dd>
                  </div>
                  {activity.distance_m != null && (
                    <div className="session-kpi-tile">
                      <dt>{t("pro.distance")}</dt>
                      <dd>{formatDistance(activity.distance_m, noData, t("unit.km"), t("unit.m"))}</dd>
                    </div>
                  )}
                  {result?.score != null && (
                    <div className="session-kpi-tile">
                      <dt>{t("pro.sessionScore")}</dt>
                      <dd>{result.score.toFixed(1)}</dd>
                    </div>
                  )}
                  {result?.drift_pct != null && (
                    <div className="session-kpi-tile">
                      <dt>{t("pro.drift")}</dt>
                      <dd>{result.drift_pct.toFixed(1)}%</dd>
                    </div>
                  )}
                </dl>

                {!result && !resultFailed && <p role="status">{t("common.loading")}</p>}
                {result && result.samples === 0 && (
                  <p className="text-sm text-[var(--eh-ink-2)]">
                    {t("pro.noSamples")}{" "}
                    <a className="journal-link" href="/settings#device-files">{t("pro.upload")}</a>
                  </p>
                )}
                {result && result.samples > 0 && (
                  <p className="text-xs text-[var(--eh-ink-3)]">
                    {t("pro.measurementBasis", { count: result.samples, date: date(result.threshold_date) })}
                  </p>
                )}

                {warnings.length > 0 && (
                  <ul className="pro-warning-list" role="status">
                    {warnings.map((code) => (
                      <li key={code}>{t(WARNING_KEYS[code])}</li>
                    ))}
                  </ul>
                )}

                {!isDemoSession() && (
                  <div className="pro-hygiene-bar">
                    <button
                      type="button"
                      className="eh-btn-secondary rounded-xl px-3 py-1.5 text-xs font-semibold"
                      disabled={hygieneBusy}
                      onClick={() => void toggleExclude(activity.id, !excluded)}
                    >
                      {excluded ? t("pro.hygieneInclude") : t("pro.hygieneExclude")}
                    </button>
                    <button
                      type="button"
                      className="eh-btn-secondary rounded-xl px-3 py-1.5 text-xs font-semibold"
                      disabled={hygieneBusy}
                      onClick={() => void recalculate(activity.id, false)}
                    >
                      {t("pro.hygieneRecalcCurrent")}
                    </button>
                    {result?.analytics_threshold_date && (
                      <button
                        type="button"
                        className="journal-link text-xs"
                        disabled={hygieneBusy}
                        onClick={() => void recalculate(activity.id, true)}
                      >
                        {t("pro.hygieneRecalcReset")}
                      </button>
                    )}
                  </div>
                )}
                {hygieneNotice && <p className={MUTED} role="status">{hygieneNotice}</p>}

                <ActivityContextForm
                  activity={activity}
                  readOnly={isDemoSession()}
                  onSaved={(row) => setActivities((items) => items.map((item) => (item.id === row.id ? row : item)))}
                />

                {(activity.merged_activity_ids?.length ?? 0) > 0 && !isDemoSession() && (
                  <p className={MUTED}>
                    {t("settings.merged")}{" "}
                    <button
                      type="button"
                      className="journal-link"
                      disabled={unmergeBusy}
                      onClick={() => void unmerge(activity.id)}
                    >
                      {t("settings.unmerge")}
                    </button>
                  </p>
                )}
                {unmergeNotice && <p className={MUTED} role="status">{unmergeNotice}</p>}
              </section>

              {result?.interval_breakdown && (
                <IntervalBreakdownCard breakdown={result.interval_breakdown} />
              )}

              <div className="session-charts-grid">
                {hasSessionRichZones ? (
                  <ZoneDistributionCard
                    sessionPowerZones={result?.power_zones_sec ?? null}
                    sessionHrZones={result?.hr_zones_sec ?? null}
                    sessionHrBasis={result?.hr_zone_basis ?? null}
                    weeklyZones={weeklyZones}
                    locale={locale}
                    defaultScope="session"
                    lockedScope="session"
                  />
                ) : zones.length > 0 ? (
                  <ChartFrame id="zones" title={t("pro.zonesTitle")} note={t("pro.zonesNote")}>
                    <ZoneBars
                      emptyLabel={noData}
                      rows={zones.map((slice) => ({
                        label: slice.zone,
                        seconds: slice.seconds,
                        color: ZONE_COLORS[slice.zone] ?? "var(--eh-ink-3)",
                      }))}
                    />
                    <ul className="trend-key">
                      {zones.map((s) => (
                        <li key={s.zone}>
                          <span style={{ borderColor: ZONE_COLORS[s.zone] }} />
                          {s.zone} · {journalDuration(s.seconds, durUnits)}
                        </li>
                      ))}
                    </ul>
                  </ChartFrame>
                ) : null}

                {hasSessionPower && (
                  <PowerCurveComparisonCard
                    peaks={peaks}
                    sessionWindows={result?.extended_windows_sec ?? result?.windows_sec}
                    sessionPower={result?.extended_power_watts}
                    unit={powerUnit}
                    weightKg={weightKg}
                    onUnitChange={setPowerUnit}
                    locale={locale}
                  />
                )}

                {pacePoints.length > 1 && (
                  <ChartFrame id="mmpace" title={t("pro.mmpaceTitle")} note={t("pro.mmpaceNote")}>
                    <MultiLineChart
                      series={[{ label: "MMPace", color: "var(--eh-salmon)", points: pacePoints }]}
                      emptyLabel={noData}
                      invertY={false}
                      formatY={(v) => formatPace(v, noData, t("unit.perKm"))}
                    />
                  </ChartFrame>
                )}

                {located.some((p) => p.lat != null && p.lon != null) && (
                  <ChartFrame id="route" title={t("pro.routeTitle")}>
                    <RouteMap points={located} emptyLabel={noData} />
                  </ChartFrame>
                )}
              </div>

              <details className="journal-fold">
                <summary>{t("pro.requirements")}</summary>
                <p>{t("pro.powerHelp")}</p>
                <p>{t("pro.paceHelp")}</p>
                <p>{t("pro.routeHelp")}</p>
                <Link to="/calendar?tool=thresholds" className="journal-link">{t("planner.tool_thresholds")}</Link>
              </details>
            </>
          )}
        </div>
      )}
    </main>
  );
}
