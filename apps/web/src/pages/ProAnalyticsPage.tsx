import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { buildLoadGuide, buildWeekOverview } from "../analyticsCards";
import {
  apiRequest,
  type Activity,
  type PowerPeaks,
  type PublicCard,
  type ThresholdVersion,
} from "../api";
import { ZONE_COLORS } from "../analytics";
import { ActivityContextForm } from "../components/ActivityContextForm";
import {
  KeyMetricsCard,
  LoadGuideCard,
  PowerProfileCard,
  WeekOverviewCard,
} from "../components/AnalyticsCards";
import { ChartFrame, MultiLineChart, RouteMap, ZoneBars } from "../components/charts";
import { TrainingLoadChart, type DailyLoadPoint } from "../components/TrainingLoadChart";
import { isDemoSession } from "../authSession";
import { formatDistance, formatPace, journalDate, journalDuration, todayIso } from "../format";
import { Link } from "../router";
import { INPUT, MUTED } from "../styles";

type DailyVolume = DailyLoadPoint;
type Performance = {
  windows_sec: number[]; pace_sec_km: Array<number | null>; zones_seconds: number[] | null;
  score: number | null; drift_pct: number | null; samples: number; threshold_date: string | null;
};

export function ProAnalyticsPage({ hasSession }: { hasSession: boolean }) {
  const { t, i18n } = useTranslation();
  const [loaded, setLoaded] = useState(false);
  const noData = t("common.noData");
  const [activities, setActivities] = useState<Activity[]>([]);
  const [volume, setVolume] = useState<DailyVolume[]>([]);
  const [thresholds, setThresholds] = useState<ThresholdVersion[]>([]);
  const requested = new URLSearchParams(window.location.search).get("activity");
  const [selected, setSelected] = useState("");
  const [result, setResult] = useState<Performance | null>(null);
  const [failed, setFailed] = useState(false);
  const [resultFailed, setResultFailed] = useState(false);
  const [unmergeNotice, setUnmergeNotice] = useState<string | null>(null);
  const [unmergeBusy, setUnmergeBusy] = useState(false);
  const [cards, setCards] = useState<PublicCard[]>([]);
  const [peaks, setPeaks] = useState<PowerPeaks | null>(null);
  const today = todayIso();
  const locale = i18n.language;

  useEffect(() => {
    if (!hasSession) return;
    const abort = new AbortController();
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const range = new URLSearchParams({ end: today, timezone: zone, days: "126" });
    void Promise.allSettled([
      apiRequest<{ items: Activity[] }>("/activities?limit=200", { signal: abort.signal }).then(data => {
        if (abort.signal.aborted) return;
        setActivities(data.items);
        setSelected(data.items.find(a => a.id === requested)?.id ?? data.items[0]?.id ?? "");
      }),
      apiRequest<DailyVolume[]>("/activities/summary/recorded-volume?" + range, { signal: abort.signal }).then(data => {
        if (!abort.signal.aborted) setVolume(Array.isArray(data) ? data : []);
      }),
      apiRequest<PublicCard[]>("/social/cards", { signal: abort.signal }).then(data => {
        if (!abort.signal.aborted) setCards(Array.isArray(data) ? data : []);
      }),
      apiRequest<PowerPeaks>("/activities/summary/power-peaks?days=90", { signal: abort.signal }).then(data => {
        if (!abort.signal.aborted) setPeaks(data);
      }),
      apiRequest<{ thresholds: ThresholdVersion[] }>("/thresholds", { signal: abort.signal })
        .then(data => {
          if (!abort.signal.aborted) setThresholds(Array.isArray(data?.thresholds) ? data.thresholds : []);
        })
        .catch(() => {
          if (!abort.signal.aborted) setThresholds([]);
        }),
    ]).then(rows => {
      if (abort.signal.aborted) return;
      setFailed(rows.slice(0, 4).some(row => row.status === "rejected"));
      setLoaded(true);
    });
    return () => abort.abort();
  }, [hasSession, requested, today]);

  useEffect(() => {
    setResult(null);
    setResultFailed(false);
    setUnmergeNotice(null);
    if (!selected || !hasSession) return;
    const abort = new AbortController();
    void apiRequest<Performance>(`/activities/${selected}/performance`, { signal: abort.signal })
      .then(data => { if (!abort.signal.aborted) setResult(data); })
      .catch(() => { if (!abort.signal.aborted) setResultFailed(true); });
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
      const refreshed = await apiRequest<{ items: Activity[] }>("/activities?limit=200");
      setActivities(refreshed.items);
    } catch {
      setUnmergeNotice(t("common.error"));
    } finally {
      setUnmergeBusy(false);
    }
  }

  const date = (iso: string | null) => journalDate(iso, i18n.language);
  const powerPoints =
    peaks === null
      ? []
      : peaks.power_watts.flatMap((watts, index) =>
          watts === null ? [] : [{ x: peaks.windows_sec[index] / 60, y: watts }],
        );
  const pacePoints = result?.pace_sec_km.flatMap((v, i) => v === null ? [] : [{ x: result.windows_sec[i] / 60, y: v }]) ?? [];
  const zones = result?.zones_seconds?.flatMap((seconds, i) => seconds > 0 ? [{ zone: "Z" + (i+1), seconds }] : []) ?? [];
  const located = cards.find(card => card.activity_id === selected)?.clipped_track ?? [];
  const weekModel = buildWeekOverview(today, volume, activities, locale);
  const loadModel = buildLoadGuide(today, volume);

  const activity = activities.find(a => a.id === selected);

  const overview = <>
      <div className="analytics-cards">
        <WeekOverviewCard model={weekModel} locale={locale} />
        <LoadGuideCard model={loadModel}>
          <TrainingLoadChart volume={volume} emptyLabel={noData} formatDate={date} />
        </LoadGuideCard>
        <KeyMetricsCard thresholds={thresholds} onDate={today} locale={locale} />
        <PowerProfileCard peaks={peaks} locale={locale} />
      </div>
      {powerPoints.length > 1 && <details className="journal-fold analytics-more">
        <summary>{t("pro.mmpTitle")}</summary>
        <ChartFrame id="mmp" title={t("pro.mmpTitle")} note={t("pro.mmpNote")}>
          <MultiLineChart series={[{ label: "MMP", color: "var(--eh-chart-accent)", points: powerPoints }]}
            emptyLabel={noData} formatY={v => Math.round(v) + " " + t("pro.watt")} />
        </ChartFrame>
      </details>}
  </>;

  return (
    <main className="journal-page journal-trends">
      <h2>{t("pro.title")}</h2>
      {!hasSession && <p className={MUTED}>{t("pro.loginRequired")}</p>}
      {hasSession && !loaded && <p role="status">{t("common.loading")}</p>}
      {(failed || resultFailed) && <p className={MUTED} role="alert">{t("common.error")}</p>}
      {loaded && !failed && !activities.length && volume.length < 2 && powerPoints.length < 2 && !thresholds.length &&
        <p>{t("settings.activitiesEmpty")} <Link className="journal-link" to="/settings">{t("today.import")}</Link></p>}
      {!requested && hasSession && overview}
      {loaded && requested && !activities.some(a => a.id === requested) &&
        <p role="status">{t("pro.notFound")}</p>}
      {activity && <section className="trend-session">
        <label>{t("pro.chooseWorkout")}
          <select className={INPUT} value={selected} onChange={e => setSelected(e.target.value)}>
            {activities.map(a => <option key={a.id} value={a.id}>
              {date(a.start_at)} · {a.name || t("sport." + a.sport)}
            </option>)}
          </select>
        </label>
        <dl>
          <div><dt>{t("pro.duration")}</dt><dd>{journalDuration(activity.duration_sec,
            { hour: t("unit.hour"), minute: t("unit.minute"), sec: t("unit.sec") })}</dd></div>
          {activity.distance_m != null && <div><dt>{t("pro.distance")}</dt>
            <dd>{formatDistance(activity.distance_m, noData, t("unit.km"), t("unit.m"))}</dd></div>}
          {result?.score != null && <div><dt>{t("pro.sessionScore")}</dt><dd>{result.score.toFixed(1)}</dd></div>}
          {result?.drift_pct != null && <div><dt>{t("pro.drift")}</dt><dd>{result.drift_pct.toFixed(1)}%</dd></div>}
        </dl>
        {!result && !resultFailed && <p role="status">{t("common.loading")}</p>}
        {result && result.samples === 0 && <p>{t("pro.noSamples")} <a className="journal-link" href="/settings#device-files">{t("pro.upload")}</a></p>}
        {result && result.samples > 0 && <p>{t("pro.measurementBasis", { count: result.samples, date: date(result.threshold_date) })}</p>}
        <ActivityContextForm activity={activity} readOnly={isDemoSession()}
          onSaved={row => setActivities(items => items.map(item => item.id === row.id ? row : item))} />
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
        <details className="journal-fold">
          <summary>{t("pro.requirements")}</summary>
          <p>{t("pro.powerHelp")}</p>
          <p>{t("pro.paceHelp")}</p>
          <p>{t("pro.routeHelp")}</p>
          <Link to="/calendar?tool=thresholds" className="journal-link">{t("planner.tool_thresholds")}</Link>
        </details>
      </section>}
      {pacePoints.length > 1 && <ChartFrame id="mmpace" title={t("pro.mmpaceTitle")} note={t("pro.mmpaceNote")}>
        <MultiLineChart series={[{ label: "MMPace", color: "var(--eh-salmon)", points: pacePoints }]}
          emptyLabel={noData} invertY={false} formatY={v => formatPace(v, noData, t("unit.perKm"))} />
      </ChartFrame>}
      {zones.length > 0 && <ChartFrame id="zones" title={t("pro.zonesTitle")} note={t("pro.zonesNote")}>
        <ZoneBars emptyLabel={noData} rows={zones.map(slice => ({
          label: slice.zone, seconds: slice.seconds, color: ZONE_COLORS[slice.zone] ?? "var(--eh-ink-3)",
        }))} />
        <ul className="trend-key">{zones.map(s => <li key={s.zone}>
          <span style={{borderColor: ZONE_COLORS[s.zone]}} />{s.zone} · {journalDuration(s.seconds, { hour: t("unit.hour"), minute: t("unit.minute"), sec: t("unit.sec") })}
        </li>)}</ul>
      </ChartFrame>}
      {located.some(p => p.lat != null && p.lon != null) && <ChartFrame id="route" title={t("pro.routeTitle")}>
        <RouteMap points={located} emptyLabel={noData} />
      </ChartFrame>}
      {requested && hasSession && overview}
    </main>
  );
}
