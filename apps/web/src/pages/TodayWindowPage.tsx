import { useWorkoutLibrary } from "../useWorkoutLibrary";
import { WorkoutPurpose } from "../components/WorkoutPurpose";
import { TodayChallenges } from "./community/TodayChallenges";
import { AchievementSummaryCard } from "../components/AchievementSummaryCard";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiError, apiRequest, type Activity, type Checkin, type StateWindow } from "../api";
import { isDemoSession, readSessionUserId } from "../authSession";
import { AvailabilityChange } from "../components/AvailabilityChange";
import { WeightJournal } from "../components/WeightJournal";
import { CHECKIN_TAGS } from "../contextTags";
import { calendarWeek, morningSessions, yesterdaySummary, type MorningSession } from "../morningCalendar";
import type { Week } from "../components/TrainingWeek";
import { dailyDetails } from "../dailyMeasurements";
import { formatDistance, formatDuration, isoDayOffset, todayIso, zoneOffset } from "../format";
import { GuestWelcome } from "../components/GuestWelcome";
import { HelpTip } from "../components/HelpTip";
import { RecoveryReading } from "../components/RecoveryReading";
import { SessionFeedback } from "../components/SessionFeedback";
import { ShareCardModal } from "../components/LazyShareCardModal";
import { TagPicker } from "../components/TagPicker";
import { SessionChange } from "../components/SessionChange";
import { WorkoutProfileBar } from "../components/WorkoutProfileBar";
import { WorkoutStructureStages, WorkoutStructureSummary, parseWorkoutStructure } from "../components/WorkoutStructure";
import { Link } from "../router";
import {
  BODY,
  INPUT,
  LABEL,
  MUTED,
  PRIMARY_BUTTON,
  SECONDARY_BUTTON,
} from "../styles";

const CHECKLIST_HIDDEN_KEY = "eh_today_checklist_hidden";

function freshnessSummary(data: StateWindow) {
  if (!data.freshness || data.date !== todayIso()) return null;
  const { sleep, hrv, rhr } = data.freshness;
  const readings = [
    ["today.sleep", sleep],
    ["morning.hrv", hrv],
    ["today.rhr", rhr],
  ] as const;
  const count = readings.filter(([, source]) => source && source.local_date === data.date).length;
  const providers = Array.from(
    new Set(readings.map(([, source]) => source?.provider).filter((p): p is string => Boolean(p))),
  );
  return { readings, count, providers };
}

export function TodayWindowPage({ hasSession, onSessionChange }: {
  hasSession: boolean;
  onSessionChange?: (authenticated: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const noData = t("common.noData");
  const demo = hasSession && isDemoSession();
  const day = todayIso();
  const [showPurpose, setShowPurpose] = useState(false);
  const [expandedSessions, setExpandedSessions] = useState<Record<string, boolean>>({});
  const { curated, science } = useWorkoutLibrary(showPurpose);
  const yesterday = isoDayOffset(day, -1);
  const [windowData, setWindowData] = useState<StateWindow | null>(null);
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const [previousDay, setPreviousDay] = useState<Week["days"][number]>();
  const [owner, setOwner] = useState(readSessionUserId);
  const generation = useRef(0);
  const [checkinState, setCheckinState] = useState<Checkin | null>(null);
  const [checklistHidden, setChecklistHidden] = useState(() => {
    try { return window.localStorage.getItem(CHECKLIST_HIDDEN_KEY) === "1"; }
    catch { return false; }
  });
  const [checklistData, setChecklistData] = useState({
    activePlan: false,
    hasActivity: false,
    connectedSource: false,
  });
  const [checkinOpen, setCheckinOpen] = useState(false);
  const [readinessOpen, setReadinessOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [rangeHelpOpen, setRangeHelpOpen] = useState(false);
  const [shareActivities, setShareActivities] = useState<Activity[]>([]);
  const [shareOpen, setShareOpen] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);
  const [moreMeasurementsOpen, setMoreMeasurementsOpen] = useState(false);
  const [fatigue, setFatigue] = useState(3);
  const [sleepQuality, setSleepQuality] = useState<number | null>(3);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState("");
  const [tags, setTags] = useState<string[]>([]);

  function editDraft(change: Partial<Checkin>) {
    const draft = { fatigue, sleep_quality: sleepQuality, note, tags, ...change };
    setFatigue(draft.fatigue);
    setSleepQuality(draft.sleep_quality);
    setNote(draft.note ?? "");
    setTags(draft.tags ?? []);
    if (owner) {
      try { sessionStorage.setItem(`morning-draft:${owner}:${day}`, JSON.stringify(draft)); }
      catch { /* The in-memory draft still works in private mode. */ }
    }
  }

  const [choices, setChoices] = useState<MorningSession[] | null>(null);
  const [choice, setChoice] = useState<MorningSession | null>(null);
  const [loadingChoices, setLoadingChoices] = useState(false);

  async function chooseSession() {
    setLoadingChoices(true);
    try {
      const rows = sessions ?? await morningSessions(day, timezone);
      if (!rows) throw Error();
      const editable = rows.filter(s => !s.done);
      setChoices(editable);
      setChoice(editable.length === 1 ? editable[0] : null);
    } catch {
      setError(true);
    } finally {
      setLoadingChoices(false);
    }
  }

  const [sessions, setSessions] = useState<MorningSession[] | null>(null);
  const [weightRevision, setWeightRevision] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState("");
  const [needsConnection, setNeedsConnection] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);

  const load = useCallback(async (keepDraft = false) => {
    if (!hasSession) return false;
    const request = ++generation.current;
    const windowPath = (date: string) =>
      `/state-window?date=${date}&morning=true&zone_offset=${encodeURIComponent(zoneOffset())}`;
    try {
      const [current, previous, schedule, plansResponse, activitiesResponse, integrationStatus] = await Promise.all([
        apiRequest<StateWindow>(windowPath(day)),
        calendarWeek(yesterday, timezone),
        morningSessions(day, timezone),
        demo
          ? Promise.resolve(null)
          : apiRequest<{ plans: Array<{ start_date: string; end_date: string }> }>("/plans").catch(() => null),
        demo
          ? Promise.resolve(null)
          : apiRequest<{ items: Activity[] }>("/activities?limit=5").catch(() => null),
        demo
          ? Promise.resolve(null)
          : apiRequest<{
              personal?: boolean;
              saved_key?: boolean;
              connected?: boolean;
              cloud_connected?: boolean;
            }>("/integrations/garmin/status").catch(() => null),
      ]);
      if (request !== generation.current) return false;
      if (!current?.load || !current.metrics) {
        setError(true);
        return false;
      }
      const athlete = previous?.owner ?? schedule?.[0]?.owner ?? readSessionUserId();
      setOwner(athlete);
      setWindowData(current);
      setPreviousDay(previous?.days?.find(d => d.date === yesterday));
      setCheckinState(current.checkin);
      const plans = plansResponse?.plans;
      const activityItems = activitiesResponse?.items;
      setShareActivities(
        Array.isArray(activityItems)
          ? activityItems.filter((item): item is Activity => Boolean(item && typeof item.id === "string" && typeof item.sport === "string"))
          : [],
      );
      setChecklistData({
        activePlan: Array.isArray(plans)
          && plans.some(plan => plan.start_date <= day && plan.end_date >= day),
        hasActivity: (Array.isArray(activityItems) && activityItems.length > 0)
          || current.load?.day?.actual_seconds != null,
        connectedSource: Boolean(integrationStatus && (
          (integrationStatus.personal && integrationStatus.saved_key)
          || integrationStatus.connected
          || integrationStatus.cloud_connected
        )),
      });
      setSessions(schedule);
      if (!keepDraft) {
        let draft = current.checkin;
        let hasSavedDraft = false;
        if (athlete && !demo) {
          try {
            const raw = sessionStorage.getItem(`morning-draft:${athlete}:${day}`);
            if (raw) {
              draft = JSON.parse(raw);
              hasSavedDraft = true;
            }
          } catch { /* Fall back to the saved check-in. */ }
        }
        setFatigue(draft?.fatigue ?? 3);
        setSleepQuality(draft ? draft.sleep_quality : 3);
        setNote(draft?.note ?? "");
        setTags(draft?.tags ?? []);
        setCheckinOpen(!demo && (!current.checkin || hasSavedDraft));
      }
      setError(false);
      return true;
    } catch {
      if (request === generation.current) setError(true);
      return false;
    }
  }, [hasSession, day, yesterday, timezone, demo]);

  useEffect(() => {
    void load();
    return () => { ++generation.current; };
  }, [load]);
  const reload = useCallback(() => load(true), [load]);

  async function refreshMorning() {
    if (refreshing || demo) return;
    setRefreshing(true);
    setRefreshFailed(false);
    setNeedsConnection(false);
    setRefreshMessage("");
    let personal = false;
    try {
      const [status, intervals] = await Promise.all([
        apiRequest<{
          personal: boolean; saved_key: boolean; connected: boolean;
          cloud_connected: boolean; catalog_error: boolean;
        }>("/integrations/garmin/status").catch(() => null),
        apiRequest<{configured: boolean}>("/integrations/intervals/config").catch(() => null),
      ]);
      personal = Boolean(status?.personal && status.saved_key);
      const wearables = personal || status?.cloud_connected || status?.connected;
      const body = { oldest: yesterday, newest: day };
      type SyncCounts = { created: number; updated: number };
      type SyncReport = SyncCounts & {
        rate_limited?: boolean; hrv_unavailable?: boolean; unavailable?: string[];
      };
      const [device, history] = await Promise.allSettled([
        wearables ? apiRequest<SyncReport>(
          personal ? "/integrations/garmin/personal" : "/integrations/open-wearables/sync",
          { body }
        ) : null,
        intervals?.configured ? apiRequest<{wellness: SyncCounts}>("/integrations/intervals/import", {
          body: { ...body, include_wellness: true, include_activities: false },
        }) : null,
      ]);
      const result = device.status === "fulfilled" ? device.value : null;
      const wellness = history.status === "fulfilled" ? history.value?.wellness : null;
      let resultKey = "morning.checked";
      if (result || wellness) setWeightRevision(n => n + 1);
      if (device.status === "rejected" && !wellness) throw device.reason;
      if (result?.rate_limited) {
        resultKey = "garmin.rateLimit";
        setRefreshFailed(true);
      } else if (device.status === "rejected" || history.status === "rejected" ||
          !status || !intervals || (!wearables && status.catalog_error)) {
        resultKey = result || wellness ? "morning.partialSync" : "morning.refreshError";
        setRefreshFailed(true);
      } else if (result?.hrv_unavailable || result?.unavailable?.length) {
        resultKey = "morning.partialSync";
      } else if (wellness && (wellness.created || wellness.updated)) {
        resultKey = "morning.syncedMeasurements";
      } else if (result?.created || result?.updated) {
        resultKey = personal ? "morning.imported" : "morning.cloudChecked";
      } else if (result || wellness) {
        resultKey = "morning.unchanged";
      } else {
        setNeedsConnection(true);
      }
      if (await load(true)) {
        setRefreshMessage(resultKey);
      } else {
        setRefreshFailed(true);
        setRefreshMessage("morning.refreshError");
      }
    } catch (err) {
      const code = err instanceof ApiError ? err.status : 0;
      const reconnect = code === 403 || code === 409;
      setNeedsConnection(reconnect);
      setRefreshFailed(true);
      setRefreshMessage(code === 429 ? (personal ? "garmin.rateLimit" : "morning.cloudLimit")
        : reconnect ? "morning.keyError" : "morning.refreshError");
    } finally {
      setRefreshing(false);
    }
  }

  async function submitCheckin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasSession || demo || !windowData || saving) return;
    setSaving(true);
    try {
      const row = await apiRequest<Checkin>("/state-window/checkin", {
        method: "PUT",
        body: { date: day, fatigue, sleep_quality: sleepQuality, note: note || null, tags },
      });
      setCheckinState(row);
      setSaved(true);
      setCheckinOpen(false);
      setError(false);
      try { sessionStorage.removeItem(`morning-draft:${owner}:${day}`); } catch { /* Storage unavailable. */ }
      await reload();
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  const loadDay = windowData?.load.day;
  const sleep = windowData?.metrics.sleep_duration_minutes ?? null;
  const hrvKey = windowData?.metrics.hrv_rmssd_ms ? "hrv_rmssd_ms" : "hrv_sdnn_ms";
  const hrv = windowData?.metrics[hrvKey] ?? null;
  const rhr = windowData?.metrics.resting_heart_rate_bpm ?? null;
  const stress = windowData?.metrics.daytime_stress ?? null;
  const verdict = windowData?.verdict;

  const duration = (seconds: number | null | undefined) =>
    formatDuration(seconds, noData, t("unit.hour"), t("unit.minute"));

  function readingRow(key: string, label: string, display: string, variant: "tile" | "row" = "tile") {
    const reading = windowData?.metrics[key];
    if (!reading) return null;
    const formatBound = (n: number) => key === "sleep_duration_minutes"
      ? duration(Math.round(n) * 60)
      : n.toLocaleString(i18n.language, { maximumFractionDigits: 2 });
    return <RecoveryReading key={key} label={label} value={reading.value} display={display}
      range={windowData?.personal_ranges?.[key]} formatBound={formatBound} minDays={windowData?.range_min_days}
      variant={variant} />;
  }

  const summary = previousDay && yesterdaySummary(previousDay);
  let yesterdaySentence = t("availability.yesterdayUnknown");
  if (previousDay && summary) {
    const actual = duration(summary.actual), planned = duration(summary.planned);
    const hadPlan = previousDay.planned.some(s => s.status !== "skipped");
    yesterdaySentence = previousDay.actual.length
      ? hadPlan ? t("availability.yesterdayBoth", { actual, planned }) : t("morning.yesterdayActual", { duration: actual })
      : hadPlan ? t("morning.yesterdayPlanned", { duration: planned }) : t("today.analysisYesterdayEmpty");
  }

  const hasSignals = (verdict?.signals_used ?? 0) > 0;
  const planned = formatDuration(loadDay?.planned_seconds, noData, t("unit.hour"), t("unit.minute"));
  const hasSource = Object.values(windowData?.freshness ?? {}).some(Boolean);
  const hasMeasurements = Object.values(windowData?.metrics ?? {}).some(reading => reading != null);
  const hasCoreMeasurements = Boolean(sleep || hrv || rhr || stress);
  const garminEvents = demo ? [] : windowData?.garmin_events ?? [];
  const hasPlan = garminEvents.length > 0 || loadDay?.planned_seconds != null || !!sessions?.length;
  const actualSeconds = loadDay?.actual_seconds;
  const plannedSeconds = loadDay?.planned_seconds;
  const deltaMinutes = actualSeconds != null && plannedSeconds != null
    ? Math.round(actualSeconds / 60) - Math.round(plannedSeconds / 60) : null;
  const recordings = shareActivities.filter(activity => {
    if (!activity.start_at || activity.merged_into_id) return false;
    const date = new Date(activity.start_at);
    return Number.isFinite(date.getTime())
      && new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 10) === day;
  });
  const recordingById = new Map(recordings.map(activity => [activity.id, activity]));
  const matchedActivityIds = new Set(
    (sessions ?? [])
      .map(session => session.matched_activity?.id)
      .filter((id): id is string => Boolean(id)),
  );
  const unmatchedRecordings = recordings.filter(activity => !matchedActivityIds.has(activity.id));
  const hasWorkouts = hasPlan || loadDay?.actual_seconds != null || recordings.length > 0;
  const firstStep = !demo && Boolean(windowData) && !hasMeasurements && !hasSource && !hasWorkouts;
  const fresh = windowData ? freshnessSummary(windowData) : null;

  const readinessCompactNums = [
    sleep && `${t("today.shortSleep")} ${duration(Math.round(sleep.value) * 60)}`,
    hrv && `${t("today.shortHrv")} ${Math.round(hrv.value)}`,
    rhr && `${t("today.shortRhr")} ${Math.round(rhr.value)}`,
  ].filter(Boolean).join(" · ");

  function sessionView(session: MorningSession) {
    const isDone = Boolean(session.done);
    const comp = session.compliance ?? null;
    const matched = session.matched_activity ?? null;
    const fullRec = matched ? recordingById.get(matched.id) : undefined;
    const plannedSec = comp?.planned_duration_sec ?? session.duration_sec ?? null;
    const actualSec = comp?.actual_duration_sec ?? matched?.duration_sec ?? fullRec?.duration_sec ?? null;

    let overallPct: number | null = comp?.overall_pct != null ? Math.round(comp.overall_pct) : null;
    let durationPct: number | null = comp?.duration_pct != null ? Math.round(comp.duration_pct) : null;
    let deltaSec: number | null = comp?.duration_delta_sec ?? null;
    if (isDone && durationPct == null && plannedSec && actualSec != null) {
      deltaSec = actualSec - plannedSec;
      durationPct = Math.round(Math.max(0, 1 - Math.abs(deltaSec) / plannedSec) * 100);
      if (overallPct == null) overallPct = durationPct;
    }

    type CardState = "planned" | "done" | "partial" | "off_plan";
    let state: CardState = "planned";
    if (isDone) {
      if (comp?.band === "on_plan") state = "done";
      else if (comp?.band === "partial") state = "partial";
      else if (comp?.band === "off_plan") state = "off_plan";
      else if (overallPct != null) state = overallPct >= 85 ? "done" : overallPct >= 55 ? "partial" : "off_plan";
      else state = "done";
    }

    let badge = t("today.statusPlanned");
    if (state === "done") {
      badge = overallPct != null
        ? `✓ ${t("today.statusDonePct", { pct: overallPct })}`
        : `✓ ${t("today.statusDone")}`;
    } else if (state === "partial") {
      badge = overallPct != null
        ? t("today.statusPartialPct", { pct: overallPct })
        : `✓ ${t("today.statusDone")}`;
    } else if (state === "off_plan") {
      badge = overallPct != null
        ? t("today.statusOffPlanPct", { pct: overallPct })
        : `✓ ${t("today.statusDone")}`;
    }

    const startTime = matched?.time ?? (fullRec?.start_at
      ? new Date(fullRec.start_at).toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" })
      : null);
    const distanceM = matched?.distance_m ?? fullRec?.distance_m ?? null;

    return {
      isDone,
      state,
      badge,
      comp,
      overallPct,
      durationPct,
      deltaSec,
      plannedSec,
      actualSec,
      matchedSport: matched?.sport ?? fullRec?.sport ?? session.sport,
      startTime,
      distanceM,
      hasFact: Boolean(matched || fullRec || actualSec != null),
    };
  }

  const sessionViews = (sessions ?? []).map(session => ({ session, view: sessionView(session) }));
  const allPlannedDone = sessionViews.length > 0 && sessionViews.every(({ view }) => view.isDone);
  const anyPartialOrOff = sessionViews.some(({ view }) => view.state === "partial" || view.state === "off_plan");
  const workoutKicker = allPlannedDone
    ? t(anyPartialOrOff ? "today.workoutKickerPartial" : "today.workoutKickerDone")
    : sessionViews.length === 0 && unmatchedRecordings.length > 0
      ? t("today.workoutKickerUnplanned")
      : t("today.planTitle");

  const checklistSteps = [
    {
      key: "plan",
      label: t("today.checklistPlan"),
      done: checklistData.activePlan,
      to: "/coach?onboarding=1",
    },
    {
      key: "data",
      label: t("today.checklistData"),
      done: checklistData.hasActivity || checklistData.connectedSource,
      to: "/settings",
    },
    {
      key: "checkin",
      label: t("today.checklistCheckin"),
      done: Boolean(checkinState),
      to: null,
    },
  ];
  const checklistDone = checklistSteps.filter(step => step.done).length;
  const showChecklist = hasSession && !demo && Boolean(windowData)
    && !checklistHidden && checklistDone < checklistSteps.length;

  function hideChecklist() {
    setChecklistHidden(true);
    try { window.localStorage.setItem(CHECKLIST_HIDDEN_KEY, "1"); }
    catch { /* The checklist still hides for this session. */ }
  }

  let headline = t("morning.recovery");
  let todaySentence: string | null = t("today.analysisTodayEmpty");
  let verdictTone: "ready" | "caution" | "recover" | "neutral" = "neutral";
  if (hasSignals && verdict) {
    headline = t(!hasPlan && verdict.code === "ready" ? "today.usualLoad" : `verdict.${verdict.code}`);
    if (verdict.code === "ready") verdictTone = "ready";
    else if (verdict.code === "caution") verdictTone = "caution";
    else if (verdict.code === "recover") verdictTone = "recover";
    if (hasPlan) {
      todaySentence = t(loadDay?.planned_seconds == null ? "today.intensityOnly" : "today.intensityWithPlan", {
        planned, intensity: t(`intensity.${verdict.intensity}`),
      });
    } else if (verdict.code === "ready") {
      todaySentence = t("today.usualLoadExplain");
    } else if (verdict.code === "caution") {
      todaySentence = t("today.cautionExplain");
    } else if (verdict.code === "recover") {
      todaySentence = t("today.recoverExplain");
    } else {
      todaySentence = null;
    }
  }

  const visibleReasons = hasSignals && verdict?.reasons?.length
    ? verdict.reasons.filter(reason => i18n.exists(`reasons.${reason}`))
    : [];

  if (!hasSession) return <GuestWelcome onSessionChange={onSessionChange} />;

  return (
    <main className="journal-page journal-today">
      <header className="today-header">
        <div>
          <p className="today-date">
            {new Date(day + "T12:00:00").toLocaleDateString(i18n.language, {
              weekday: "long", day: "numeric", month: "long",
            })}
          </p>
          <h2>{t("morning.title")}</h2>
        </div>
      </header>

      {(refreshMessage || needsConnection) && (
        <div className="today-banner" data-tone={refreshFailed ? "error" : "info"}>
          {refreshMessage && <p role={refreshFailed ? "alert" : "status"}>{t(refreshMessage)}</p>}
          {needsConnection && (
            <a className="today-banner-link" href="/settings#garmin">{t("morning.connect")}</a>
          )}
        </div>
      )}

      <div className="today-layout">
        {windowData && (
          <section className="today-hero-card" data-tone={verdictTone} aria-label={t("morning.recovery")}>
            <h3 className="sr-only">{t("today.stateTitle")}</h3>
            <button
              type="button"
              className="today-readiness-toggle"
              aria-expanded={readinessOpen}
              aria-controls="today-readiness-drawer"
              onClick={() => setReadinessOpen(open => !open)}
            >
              <span className="today-readiness-summary">
                <span className="today-tone-dot" data-tone={verdictTone} aria-hidden="true" />
                <h4 className="today-verdict">{headline}</h4>
                {readinessCompactNums ? (
                  <span className="today-readiness-nums">{readinessCompactNums}</span>
                ) : fresh ? (
                  <span className="today-readiness-nums">
                    {t("today.readinessCount", { count: fresh.count })}
                  </span>
                ) : null}
              </span>
              <span className="today-readiness-chevron" aria-hidden="true">▾</span>
            </button>

            {todaySentence && !readinessOpen && (verdictTone === "caution" || verdictTone === "recover") && (
              <p data-sentence="today" className="today-readiness-sub">{todaySentence}</p>
            )}

            <div id="today-readiness-drawer" className="today-readiness-drawer" hidden={!readinessOpen}>
              {todaySentence && (readinessOpen || (verdictTone !== "caution" && verdictTone !== "recover")) && (
                <p data-sentence="today" className="today-verdict-explain">{todaySentence}</p>
              )}
              {visibleReasons.length > 0 && (
                <ul className="today-reasons" aria-label={t("verdict.label")}>
                  {visibleReasons.map(reason => (
                    <li key={reason} className="today-reason-chip">{t(`reasons.${reason}`)}</li>
                  ))}
                </ul>
              )}

              <div className="today-sync-bar">
                {fresh ? (
                  <button
                    type="button"
                    className="today-fresh-pill"
                    data-state={fresh.count === 3 ? "ok" : fresh.count > 0 ? "partial" : "empty"}
                    aria-expanded={sourcesOpen}
                    aria-controls="today-sources-panel"
                    onClick={() => setSourcesOpen(open => !open)}
                  >
                    <span className="today-fresh-dot" aria-hidden="true" />
                    <span>
                      {t(fresh.count === 0 ? "morning.noneToday" : fresh.count === 3 ? "morning.complete" : "morning.partial", {
                        total: fresh.count,
                      })}
                    </span>
                  </button>
                ) : (
                  <span className="today-fresh-unknown">{t("morning.freshnessUnknown")}</span>
                )}
                {!demo && (
                  <div className="today-sync-actions">
                    <button
                      type="button"
                      className="today-btn-secondary"
                      disabled={refreshing}
                      onClick={() => void refreshMorning()}
                    >
                      {t(refreshing ? "morning.refreshing" : "morning.refresh")}
                    </button>
                  </div>
                )}
              </div>

              {fresh && sourcesOpen && (
                <div id="today-sources-panel" className="today-sources-panel">
                  <ul className="today-sources-list">
                    {fresh.readings.map(([labelKey, source]) => (
                      <li key={labelKey}>
                        {t(labelKey)} · {source ? t(source.local_date === windowData?.date ? "morning.current" : "morning.previous", {
                          provider: source.provider,
                          date: new Date(source.local_date + "T12:00:00").toLocaleDateString(i18n.language),
                        }) : t("common.noData")}
                      </li>
                    ))}
                  </ul>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                    {!demo && fresh.count < 3 && <p className="text-xs text-[var(--eh-ink-2)]">{t("morning.retryHint")}</p>}
                    {!demo && (
                      <Link to="/settings#garmin" className="today-card-link">
                        {t("morning.manageSync")}
                      </Link>
                    )}
                  </div>
                </div>
              )}

              {hasCoreMeasurements ? (
                <div className="today-metrics-block">
                  <ul className="today-metrics-grid">
                    {sleep && readingRow("sleep_duration_minutes", t("today.sleep"), duration(Math.round(sleep.value) * 60))}
                    {hrv && readingRow(hrvKey, t("morning.hrv"), Math.round(hrv.value) + " " + t("unit.ms"))}
                    {rhr && readingRow("resting_heart_rate_bpm", t("today.rhr"), Math.round(rhr.value) + " " + t("unit.bpm"))}
                    {stress && readingRow("daytime_stress", t("today.stress"), String(Math.round(stress.value)))}
                  </ul>

                  <div className="today-metrics-footer">
                    {Boolean(windowData.range_days) && Object.keys(windowData.personal_ranges ?? {}).length > 0 && (
                      <button
                        type="button"
                        className="today-inline-toggle"
                        aria-expanded={rangeHelpOpen}
                        onClick={() => setRangeHelpOpen(open => !open)}
                      >
                        {t("morning.rangeWindow", { days: windowData.range_days })}
                      </button>
                    )}
                    {dailyDetails.some(key => windowData.metrics[key] != null) && (
                      <button
                        type="button"
                        className="today-inline-toggle"
                        aria-expanded={moreMeasurementsOpen}
                        aria-controls="today-more-measurements"
                        onClick={() => setMoreMeasurementsOpen(open => !open)}
                      >
                        {t("today.measurementDetails")}
                      </button>
                    )}
                  </div>

                  {rangeHelpOpen && Boolean(windowData.range_days) && (
                    <p className="today-range-help">{t("morning.rangeHelp", { min: windowData.range_min_days })}</p>
                  )}

                  {dailyDetails.some(key => windowData.metrics[key] != null) && (
                    <ul
                      id="today-more-measurements"
                      className="today-extra-metrics divide-y divide-[var(--eh-border)]"
                      hidden={!moreMeasurementsOpen}
                    >
                      {dailyDetails.map(key => {
                        const reading = windowData.metrics[key];
                        return reading && readingRow(key, t("garmin." + key), String(reading.value), "row");
                      })}
                    </ul>
                  )}
                </div>
              ) : (
                <div className="today-empty-metrics">
                  <p className={BODY}>{t("morning.noMeasurements")}</p>
                  {!demo && !firstStep && !hasSource && !needsConnection && (
                    <Link to="/settings#garmin" className="journal-link mt-1">{t("today.import")}</Link>
                  )}
                </div>
              )}
            </div>
          </section>
        )}

        <section className="today-card today-plan-card" aria-label={t("today.planTitle")}>
          <div className="today-card-head">
            <h3 className="today-section-kicker">{workoutKicker}</h3>
            {windowData && (demo || hasPlan || sessions == null) && (
              <Link to="/calendar" className="today-card-link">
                {t(sessions?.length ? "today.openWorkout" : "morning.openCalendar")}
              </Link>
            )}
          </div>

          {sessionViews.length > 0 && (
            <div className="today-sessions-list">
              {sessionViews.map(({ session, view }) => {
                const sportLabel = t(`sport.${session.sport}`, { defaultValue: session.sport });
                const factSportLabel = t(`sport.${view.matchedSport}`, { defaultValue: view.matchedSport });
                const absDeltaMin = view.deltaSec != null ? Math.round(Math.abs(view.deltaSec) / 60) : 0;
                const complianceTitle = absDeltaMin >= 2 && view.deltaSec != null
                  ? t(view.deltaSec < 0 ? "today.complianceShorter" : "today.complianceLonger", {
                      delta: duration(absDeltaMin * 60),
                    })
                  : t("today.complianceLabel");
                const complianceSummary = view.overallPct != null
                  ? t(
                      view.state === "done"
                        ? "today.complianceOnPlan"
                        : view.state === "partial"
                          ? "today.compliancePartial"
                          : "today.complianceOffPlan",
                      { pct: view.overallPct },
                    )
                  : null;
                const targetChannelLabel = view.comp && view.comp.channel !== "duration_only"
                  ? t(`today.complianceChannel_${view.comp.channel}`)
                  : null;
                const open = Boolean(expandedSessions[session.id]);
                const bodyId = `today-session-${session.id.replace(/[^a-zA-Z0-9_-]/g, "")}-body`;
                const structure = parseWorkoutStructure(session.dsl, session.sport);
                const toggleSession = () => {
                  setExpandedSessions(previous => ({ ...previous, [session.id]: !previous[session.id] }));
                  if (!open) setShowPurpose(true);
                };
                return (
                  <article key={session.id} className="today-session-item" data-state={view.state}>
                    <div className="today-session-summary" onClick={toggleSession}>
                      <span className="today-session-head">
                        <span className="today-session-title-col">
                          <span className="today-session-name">{session.name}</span>
                          <span className="today-session-meta">
                            {[
                              sportLabel,
                              view.plannedSec != null
                                ? t("today.plannedLabel", { duration: duration(view.plannedSec) })
                                : t("today.durationMissing"),
                            ].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <span className="today-status-badge" data-state={view.state}>
                          {view.badge}
                        </span>
                      </span>

                      <WorkoutStructureSummary structure={structure} />

                      {view.isDone && view.overallPct != null && (
                        <span className="today-compliance-block">
                          <span className="today-compliance-row">
                            <span>{complianceTitle}</span>
                            {complianceSummary && <strong>{complianceSummary}</strong>}
                          </span>
                          <span className="today-compliance-track" aria-hidden="true">
                            <span
                              className="today-compliance-fill"
                              data-band={view.state}
                              style={{ width: `${Math.min(100, Math.max(0, view.overallPct))}%` }}
                            />
                          </span>
                          {view.comp?.steps?.length ? (
                            <WorkoutProfileBar
                              dsl={session.dsl}
                              complianceSteps={view.comp.steps}
                              as="span"
                            />
                          ) : null}
                          <span className="today-compliance-chips">
                            {view.durationPct != null && (
                              <span className="today-compliance-chip">
                                {t("today.complianceDurationChip", { pct: view.durationPct })}
                                {view.actualSec != null && view.plannedSec != null
                                  ? ` (${duration(view.actualSec)} / ${duration(view.plannedSec)})`
                                  : ""}
                              </span>
                            )}
                            {view.comp && view.comp.work_intervals_total > 0 && view.comp.work_intervals_hit != null && (
                              <span className="today-compliance-chip">
                                {t("today.complianceIntervalsChip", {
                                  hit: view.comp.work_intervals_hit,
                                  total: view.comp.work_intervals_total,
                                })}
                              </span>
                            )}
                            {view.comp?.target_pct != null && (
                              <span className="today-compliance-chip">
                                {t("today.complianceTargetChip", { pct: Math.round(view.comp.target_pct) })}
                                {targetChannelLabel ? ` · ${targetChannelLabel}` : ""}
                              </span>
                            )}
                          </span>
                        </span>
                      )}

                      <button
                        type="button"
                        className="today-session-toggle inline-flex min-h-9 items-center justify-center gap-1.5 self-start rounded-lg border border-[var(--eh-salmon)] bg-[var(--eh-blush)] px-3 py-1.5 text-xs font-semibold text-[var(--eh-salmon-deep)]"
                        aria-expanded={open}
                        aria-controls={bodyId}
                        onClick={event => { event.stopPropagation(); toggleSession(); }}
                      >
                        {open ? t("today.structureHide") : t("today.structureShow")}
                        <span aria-hidden="true">{open ? "▴" : "▾"}</span>
                      </button>

                      <span className="today-session-fact">
                        {view.isDone && view.hasFact ? (
                          <>
                            <span>
                              {t("today.recordedSession")}: <strong>{factSportLabel}</strong>
                              {view.startTime ? ` · ${view.startTime}` : ""}
                            </span>
                            <strong>
                              {[
                                view.distanceM != null && formatDistance(view.distanceM, noData, t("unit.km"), t("unit.m")),
                                view.actualSec != null && duration(view.actualSec),
                              ].filter(Boolean).join(" · ")}
                            </strong>
                          </>
                        ) : !view.isDone ? (
                          <>
                            <span>{t("today.notDoneYet")}</span>
                            <span>{t("today.awaitingRecording")}</span>
                          </>
                        ) : null}
                      </span>
                    </div>
                    <div id={bodyId} className="today-session-body" hidden={!open}>
                      <div className="mb-3">
                        <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--eh-ink-2)]">
                          {t("today.structureStages")}
                        </p>
                        <WorkoutStructureStages structure={structure} />
                      </div>
                      <div className="mb-3 text-xs text-[var(--eh-ink-2)]">
                        <span className="font-semibold">{t("today.structureRawText")}:</span>{" "}
                        <code className="whitespace-pre-line [overflow-wrap:anywhere]">{session.dsl || t("common.noData")}</code>
                      </div>
                      <WorkoutPurpose item={session} day={day} week={session.week} templates={curated} science={science} embedded />
                      <SessionFeedback
                        path={`/calendar/${session.owner}/plans/${session.plan_id}/workouts/${session.id}/feedback`}
                        athlete
                        readOnly={demo}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {unmatchedRecordings.length > 0 && (
            <div className="today-sessions-list">
              {unmatchedRecordings.map(activity => (
                <div className="today-session-item" data-state="unplanned" key={activity.id}>
                  <div className="today-session-summary">
                    <span className="today-session-head">
                      <span className="today-session-title-col">
                        <span className="today-session-name">
                          {activity.name || t(`sport.${activity.sport}`, { defaultValue: activity.sport })}
                        </span>
                        <span className="today-session-meta">
                          {[
                            t(`sport.${activity.sport}`, { defaultValue: activity.sport }),
                            activity.start_at && new Date(activity.start_at).toLocaleTimeString(i18n.language, { hour: "2-digit", minute: "2-digit" }),
                            activity.distance_m != null && formatDistance(activity.distance_m, noData, t("unit.km"), t("unit.m")),
                            activity.duration_sec != null && duration(activity.duration_sec),
                          ].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      <span className="today-status-badge" data-state="unplanned">
                        ✓ {t("today.statusUnplanned")}
                      </span>
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}

            {garminEvents.map((title, index) => (
              <div className="today-garmin-plan" key={index}>
                <strong className="today-session-name">{title}</strong>
                <span className="today-session-meta">{t("garminFeed.source")}</span>
              </div>
            ))}

            {windowData && (
              (sessionViews.length === 0 && (garminEvents.length > 0 || actualSeconds != null && unmatchedRecordings.length === 0))
              || (sessionViews.length > 1 && plannedSeconds != null && actualSeconds != null)
            ) && (
              <div className="today-volume">
                {sessionViews.length > 1 && plannedSeconds != null && actualSeconds != null ? (
                  <p className="today-meta-line">
                    {t("today.dayTotalSummary", { actual: duration(actualSeconds), planned })}
                  </p>
                ) : (
                  <>
                    <div className="today-volume-grid">
                      {hasPlan && (
                        <div>
                          <p className={LABEL}>{t("balance.plan")}</p>
                          {plannedSeconds == null
                            ? <span className="today-session-meta">{t("today.durationMissing")}</span>
                            : <strong>{planned}</strong>}
                        </div>
                      )}
                      <div>
                        <p className={LABEL}>{t("morning.recorded")}</p>
                        {actualSeconds == null
                          ? <span className="today-session-meta">{t("today.noRecordedDuration")}</span>
                          : <strong>{duration(actualSeconds)}</strong>}
                      </div>
                    </div>
                    {deltaMinutes != null && (
                      <p className="today-meta-line">
                        {deltaMinutes === 0 ? t("today.sameDuration")
                          : t(deltaMinutes > 0 ? "today.abovePlan" : "today.belowPlan",
                            { delta: duration(Math.abs(deltaMinutes) * 60) })}
                      </p>
                    )}
                  </>
                )}
              </div>
            )}
            {!demo && windowData && (
              <div className="mt-2 flex flex-wrap items-center gap-4">
                <button type="button" className="today-card-link" onClick={() => setShareOpen(true)}>
                  {t("shareCard.openButton")}
                </button>
                <Link className="today-card-link" to="/stats">
                  {t("stats.openFromToday")}
                </Link>
              </div>
            )}

            {sessions?.length === 0 && !garminEvents.length && unmatchedRecordings.length === 0 && (
              <div className="today-empty-plan">
                <p className="today-empty-plan-title">{t("morning.noSessions")}</p>
                {!demo && windowData && loadDay?.planned_seconds == null && (
                  <>
                    <p className="text-sm text-[var(--eh-ink-2)]">{t("morning.planHint")}</p>
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <Link className={verdict?.intensity === "rest" ? "journal-link" : "journal-action"} to="/calendar?add=today">
                        {t("planner.quick")}
                      </Link>
                      <Link className="today-card-link" to="/calendar">
                        {t("morning.openCalendar")}
                      </Link>
                    </div>
                  </>
                )}
              </div>
            )}

            {sessions === null && (windowData || !error) && (
              <p className={MUTED}>{t(windowData ? "morning.scheduleUnknown" : "common.loading")}</p>
            )}

            {!demo && owner && windowData && (
              <AvailabilityChange
                key={owner + day}
                owner={owner}
                date={day}
                timezone={timezone}
                sessions={sessions}
                reload={reload}
              />
            )}

            {!demo && !choices && !!loadDay?.planned_seconds && (verdict?.intensity === "rest" || verdict?.intensity === "reduce") && (
              <button className={PRIMARY_BUTTON + " mt-3"} disabled={loadingChoices} onClick={() => void chooseSession()}>
                {t(verdict.intensity === "rest" ? "calendar.restToday" : "calendar.adjustToday")}
              </button>
            )}
            {choices && !choice && (
              <div className="my-3 flex flex-wrap gap-2">
                {!choices.length && <p className={MUTED}>{t("calendar.noSessions")}</p>}
                {choices.map(s => <button key={s.id} className={PRIMARY_BUTTON} onClick={() => setChoice(s)}>{s.name}</button>)}
                <button className={PRIMARY_BUTTON} onClick={() => setChoices(null)}>{t("common.close")}</button>
              </div>
            )}
            {choice && (
              <SessionChange
                sport={choice.sport}
                key={choice.id}
                name={choice.name}
                day={day}
                dsl={choice.dsl}
                base={`/calendar/${choice.owner}/plans/${choice.plan_id}/workouts/${choice.id}`}
                version={choice.version}
                rest={verdict?.intensity === "rest"}
                onChanged={() => void reload()}
                onClose={() => { setChoices(null); setChoice(null); }}
              />
            )}

            {windowData && (!previousDay || previousDay.actual.length > 0 || previousDay.planned.some(s => s.status !== "skipped")) && (
              <div className="today-yesterday-strip">
                <p data-sentence="yesterday" className="text-sm text-[var(--eh-ink-2)]">
                  {yesterdaySentence}
                  {summary?.unmatched && (
                    <>{" "}<Link className="font-semibold text-[var(--eh-salmon-deep)] underline underline-offset-4" to={`/calendar?date=${yesterday}`}>
                      {t("availability.review")}
                    </Link></>
                  )}
                </p>
              </div>
            )}
        </section>

        {(windowData && (!demo || checkinState) || showChecklist || firstStep || (windowData && !demo)) && (
          <div className="today-side-col">
            {windowData && (!demo || checkinState) && (
              <section className="today-card today-checkin-card" aria-label={t("today.feelingTitle")}>
            <div className="today-card-head">
              <div>
                <div className="today-title-with-tip">
                  <h3 className="today-section-kicker">{t("today.feelingTitle")}</h3>
                  <HelpTip text={t("helpTip.today")} />
                </div>
                {!checkinState && (
                  <p className="mt-0.5 text-xs text-[var(--eh-ink-3)]">{t("checkin.dayHint")}</p>
                )}
                {checkinState && !checkinOpen && (
                  <p className="mt-0.5 text-xs font-semibold text-[var(--eh-salmon-deep)]">{t("checkin.saved")}</p>
                )}
              </div>
              {checkinState && (
                <button
                  type="button"
                  className="today-card-link"
                  aria-expanded={checkinOpen}
                  onClick={() => setCheckinOpen(open => !open)}
                >
                  {t(checkinOpen ? "common.close" : demo ? "morning.feeling" : "planner.edit")}
                </button>
              )}
            </div>

            {checkinState && !checkinOpen && (
              <dl className="today-checkin-summary">
                <div>
                  <dt>{t("checkin.fatigue")}</dt>
                  <dd>{checkinState.fatigue} · {t("checkin.fatigue_" + checkinState.fatigue)}</dd>
                </div>
                <div>
                  <dt>{t("checkin.sleepQuality")}</dt>
                  <dd>
                    {checkinState.sleep_quality != null
                      ? `${checkinState.sleep_quality} · ${t("checkin.sleep_" + checkinState.sleep_quality)}`
                      : noData}
                  </dd>
                </div>
                {checkinState.note && (
                  <div className="today-checkin-note">
                    <dt>{t("checkin.note")}</dt>
                    <dd>{checkinState.note}</dd>
                  </div>
                )}
                {checkinState.tags && checkinState.tags.length > 0 && (
                  <div className="today-checkin-tags">
                    {checkinState.tags.map(tag => (
                      <span key={tag} className="today-reason-chip">{t("contextTags." + tag)}</span>
                    ))}
                  </div>
                )}
              </dl>
            )}

            {checkinOpen && (
              <form className="today-checkin-form" onSubmit={submitCheckin}>
                <div className="today-scale-field">
                  <label className="today-scale-head">
                    <span className={LABEL}>{t("checkin.fatigue")}</span>
                    <select
                      className="today-compact-select"
                      aria-label={t("checkin.fatigue")}
                      disabled={demo || saving}
                      value={fatigue}
                      onChange={(event) => editDraft({ fatigue: Number(event.target.value) })}
                    >
                      {[1, 2, 3, 4, 5].map((value) => (
                        <option key={value} value={value}>
                          {value} · {t("checkin.fatigue_" + value)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="today-scale-pills" data-scale="fatigue">
                    {[1, 2, 3, 4, 5].map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={fatigue === value ? "today-scale-pill is-active" : "today-scale-pill"}
                        aria-pressed={fatigue === value}
                        aria-label={`${t("checkin.fatigue")}: ${value} · ${t("checkin.fatigue_" + value)}`}
                        disabled={demo || saving}
                        onClick={() => editDraft({ fatigue: value })}
                      >
                        {value}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="today-scale-field">
                  <label className="today-scale-head">
                    <span className={LABEL}>{t("checkin.sleepQuality")}</span>
                    <select
                      className="today-compact-select"
                      aria-label={t("checkin.sleepQuality")}
                      disabled={demo || saving}
                      value={sleepQuality ?? ""}
                      onChange={(event) => editDraft({ sleep_quality: event.target.value === "" ? null : Number(event.target.value) })}
                    >
                      <option value="">{t("common.noData")}</option>
                      {[1, 2, 3, 4, 5].map((value) => (
                        <option key={value} value={value}>
                          {value} · {t("checkin.sleep_" + value)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="today-scale-pills" data-scale="sleep">
                    {[1, 2, 3, 4, 5].map((value) => (
                      <button
                        key={value}
                        type="button"
                        className={sleepQuality === value ? "today-scale-pill is-active" : "today-scale-pill"}
                        aria-pressed={sleepQuality === value}
                        aria-label={`${t("checkin.sleepQuality")}: ${value} · ${t("checkin.sleep_" + value)}`}
                        disabled={demo || saving}
                        onClick={() => editDraft({ sleep_quality: sleepQuality === value ? null : value })}
                      >
                        {value}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="block space-y-1">
                  <span className={LABEL}>
                    {t("checkin.note")} · {t("common.optional")}
                  </span>
                  <textarea
                    rows={2}
                    className={INPUT}
                    aria-label={t("checkin.note")}
                    placeholder={t("checkin.notePlaceholder")}
                    maxLength={280}
                    disabled={demo || saving}
                    value={note}
                    onChange={(event) => editDraft({ note: event.target.value })}
                  />
                </label>
                <div>
                  <TagPicker
                    tags={tags}
                    options={CHECKIN_TAGS}
                    onChange={(value) => { editDraft({ tags: value }); setSaved(false); }}
                    disabled={demo || saving}
                    label={t("contextTags.checkinTitle")}
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <button type="submit" className={PRIMARY_BUTTON} disabled={demo || saving}>
                    {t("checkin.submit")}
                  </button>
                  {saved ? <span className="text-xs text-[var(--eh-ink-2)]">{t("common.saved")}</span> : null}
                </div>
              </form>
            )}
          </section>
        )}

        {(showChecklist || firstStep || (windowData && !demo)) && (
          <aside className="today-aux">
            {showChecklist && (
              <section className="today-card" aria-label={t("today.checklistTitle")}>
                <div className="today-card-head">
                  <h3 className="today-section-kicker">{t("today.checklistTitle")}</h3>
                  <button type="button" className="today-card-link" onClick={hideChecklist}>
                    {t("today.checklistHide")}
                  </button>
                </div>
                <p className="text-xs text-[var(--eh-ink-2)]">
                  {t("today.checklistProgress", { done: checklistDone, total: checklistSteps.length })}
                </p>
                <div
                  role="progressbar"
                  aria-label={t("today.checklistProgress", { done: checklistDone, total: checklistSteps.length })}
                  aria-valuemin={0}
                  aria-valuemax={checklistSteps.length}
                  aria-valuenow={checklistDone}
                  className="mt-2 h-1.5 overflow-hidden rounded-full bg-[var(--eh-border)]"
                >
                  <div
                    className="h-full rounded-full bg-[var(--eh-salmon)] transition-all"
                    style={{ width: `${(checklistDone / checklistSteps.length) * 100}%` }}
                  />
                </div>
                <ul className="mt-3 space-y-2">
                  {checklistSteps.map(step => (
                    <li key={step.key} className="flex items-start gap-2 text-sm leading-snug">
                      <span
                        aria-label={step.done ? t("today.checklistDone") : t("today.checklistTodo")}
                        className={step.done ? "mt-0.5 text-[var(--eh-salmon)]" : "mt-0.5 text-[var(--eh-ink-3)]"}
                      >
                        {step.done ? "✓" : "○"}
                      </span>
                      {step.to ? (
                        <Link
                          to={step.to}
                          className={step.done ? "text-[var(--eh-ink-3)] line-through" : "text-[var(--eh-ink)] underline underline-offset-4"}
                        >
                          {step.label}
                        </Link>
                      ) : (
                        <span className={step.done ? "text-[var(--eh-ink-3)] line-through" : "text-[var(--eh-ink)]"}>
                          {step.label}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {firstStep && (
              <section className="today-first-card" aria-label={t("today.firstStepTitle")}>
                <h3>{t("today.firstStepTitle")}</h3>
                <p className="mt-1 text-sm text-[var(--eh-ink-2)]">{t("today.firstStepBody")}</p>
                <Link className="journal-action mt-3" to="/settings#device-files">
                  {t("today.firstStepAction")}
                </Link>
              </section>
            )}
            {windowData && !demo && <AchievementSummaryCard />}
            {windowData && !demo && <TodayChallenges key={"goals-" + owner} />}
            {windowData && !demo && <WeightJournal key={owner} revision={weightRevision} />}
          </aside>
        )}
          </div>
        )}
      </div>

      {error ? (
        <div role="alert" className="mt-4 text-sm text-[var(--eh-error)]">
          {t("common.error")}
          {!windowData && <button className={SECONDARY_BUTTON + " ml-2"} onClick={() => void load()}>{t("morning.refresh")}</button>}
        </div>
      ) : null}
      {shareOpen && (
        <ShareCardModal
          activities={shareActivities}
          initialMode={shareActivities.length > 0 ? "workout" : "week"}
          initialDate={day}
          onClose={() => setShareOpen(false)}
        />
      )}
    </main>
  );
}
