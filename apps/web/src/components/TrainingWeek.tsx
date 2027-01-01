import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ShareCardModal } from "./LazyShareCardModal";
import { WeekPlanner, type UndoAction } from "./WeekPlanner";
import { apiRequest, type Proposal } from "../api";
import { isDemoSession } from "../authSession";
import { isoDayOffset, todayIso } from "../format";
import { INPUT, LABEL, MUTED, SECONDARY_BUTTON, SECTION_TITLE } from "../styles";

export type StepComplianceStatus = "hit" | "partial" | "missed" | "no_data";
export type ComplianceBand = "on_plan" | "partial" | "off_plan";
export type ComplianceChannel = "power" | "hr" | "pace" | "duration_only";

export type StepCompliance = {
  index: number;
  duration_sec: number;
  measured_sec: number;
  in_target_sec: number;
  in_target_pct: number | null;
  step_score_pct: number | null;
  mean_value: number | null;
  zone: number | null;
  is_work: boolean;
  status: StepComplianceStatus;
};

export type WorkoutCompliance = {
  overall_pct: number | null;
  duration_pct: number | null;
  target_pct: number | null;
  planned_duration_sec: number | null;
  actual_duration_sec: number | null;
  duration_delta_sec: number | null;
  work_intervals_total: number;
  work_intervals_hit: number | null;
  work_intervals_partial: number | null;
  alignment_shift_sec: number;
  band: ComplianceBand | null;
  channel: ComplianceChannel;
  steps: StepCompliance[];
};

export type CalendarActivity = {
  time?: string;
  id: string;
  name: string | null;
  sport: string;
  duration_sec: number | null;
  distance_m?: number | null;
};
type Session = CalendarActivity;
export type ScheduledSession = Session & {
  choice?: { mode: "auto" | "manual" | "unlinked"; revision: string | null; sport: string };
  status: string; dsl: string; version: string };
type Day = {
  date: string;
  garmin_events?: string[];
  actual: Session[];
  planned: ScheduledSession[];
  matches?: { workout_id: string; activity_id: string; manual?: boolean; compliance?: WorkoutCompliance }[];
};
export type Week = {
  owner: string;
  role: string;
  days: Day[];
  plan: { id: string; name: string; start?: string; end?: string; goal?: string; experience?: string } | null;
  blocks: { name: string; start: string; end: string }[];
};
type Athlete = { id: string; label: string; role: string };

export function TrainingWeek({ athlete, selectAthlete, planId, onChanged, createSeason, initialDate, review, revision = 0, hideRoster = false }: {
  athlete: string; selectAthlete: (id: string) => void; planId: string; onChanged: () => void;
  createSeason?: (day: string) => void; initialDate?: string; revision?: number; review?: (rows: Proposal[]) => void;
  hideRoster?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [day, setDay] = useState(() => initialDate || todayIso());
  const [loaded, setLoaded] = useState<{ path: string; week: Week } | null>(null);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [undo, setUndo] = useState<UndoAction | null>(null);
  const [pending, setPending] = useState(false);
  const [athletes, setAthletes] = useState<Athlete[]>([]);
  const [rosterError, setRosterError] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const demo = isDemoSession();
  useEffect(() => {
    if (hideRoster) return;
    const abort = new AbortController();
    void apiRequest<Athlete[]>("/calendar/athletes", { signal: abort.signal })
      .then(setAthletes).catch(() => { if (!abort.signal.aborted) setRosterError(true); });
    return () => abort.abort();
  }, [hideRoster]);
  const params = new URLSearchParams({ date: day, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
  if (athlete) params.set("athlete_id", athlete);
  else if (planId) params.set("plan_id", planId);
  const path = "/calendar/week?" + params;
  useEffect(() => {
    const abort = new AbortController();
    setError(false);
    void apiRequest<Week>(path, { signal: abort.signal }).then(week => {
      if (!abort.signal.aborted) setLoaded({ path, week });
    }).catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => abort.abort();
  }, [path, refresh, revision]);
  const week = loaded?.path === path ? loaded.week : null;
  const dateLabel = (value: string) => new Intl.DateTimeFormat(i18n.language, {
    month: "short", day: "numeric", timeZone: "UTC",
  }).format(new Date(value+"T12:00:00Z"));
  return (
    <section className="mt-4" aria-label={t("calendar.week")}>
      {!hideRoster && rosterError && <p className={MUTED}>{t("calendar.rosterError")}</p>}
      {!hideRoster && athletes.length > 0 && <label className="mb-3 grid max-w-xs gap-1">
        <span className={LABEL}>{t("calendar.athlete")}</span>
        <select disabled={pending} className={INPUT} value={athlete} onChange={e => selectAthlete(e.target.value)}>
          <option value="">{t("calendar.mine")}</option>
          {athletes.map(a => <option value={a.id} key={a.id}>{a.label}</option>)}
        </select>
      </label>}
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className={SECTION_TITLE}>{week ? dateLabel(week.days[0].date)+" – "+dateLabel(week.days[6].date) : t("calendar.week")}</h3>
        <div className="flex flex-wrap gap-1">
          {!athlete && !demo && (
            <button type="button" disabled={pending} className={SECONDARY_BUTTON} onClick={() => setShareOpen(true)}>
              {t("stats.shareWeek")}
            </button>
          )}
          <button type="button" disabled={pending} className={SECONDARY_BUTTON} aria-label={t("calendar.prevWeek")} onClick={() => setDay(isoDayOffset(day, -7))}>←</button>
          <button type="button" disabled={pending} className={SECONDARY_BUTTON} onClick={() => setDay(todayIso())}>{t("calendar.thisWeek")}</button>
          <button type="button" disabled={pending} className={SECONDARY_BUTTON} aria-label={t("calendar.nextWeek")} onClick={() => setDay(isoDayOffset(day, 7))}>→</button>
        </div>
      </div>
      {error ? <p role="alert" className={MUTED}>{t("common.error")} <button onClick={() => setRefresh(n => n+1)}>{t("planner.retry")}</button></p>
        : week ? <WeekPlanner review={athlete ? undefined : review} key={week.owner + (week.plan?.id ?? "") + week.days[0].date} week={week} refresh={() => { setRefresh(n => n+1); onChanged(); }}
          navigate={setDay} createSeason={createSeason} undo={undo?.path.startsWith(`/calendar/${week.owner}/plans/${week.plan?.id}/`) ? undo : null}
          setUndo={setUndo} pending={pending} setPending={setPending} /> : <p className={MUTED}>{t("common.loading")}</p>}
      {shareOpen && (
        <ShareCardModal
          activities={[]}
          initialMode="week"
          initialDate={day}
          onClose={() => setShareOpen(false)}
        />
      )}
    </section>
  );
}
