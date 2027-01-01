import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  API_PREFIX,
  ApiError,
  apiRequest,
  guardrailViolations,
  type Compatibility,
  type Navigator,
  type Plan,
  type PreviewDevice,
  type Proposal,
  type TargetPreferences,
  type ThresholdVersion,
  type UserProfile,
  type Workout,
} from "../api";
import { isDemoSession, readSessionToken } from "../authSession";
import { formatDuration, formatPace, isoDayOffset, journalDate, todayIso } from "../format";
import { Link } from "../router";
import { TrainingWeek } from "../components/TrainingWeek";
import { ThresholdsGuide } from "../components/ThresholdsGuide";
import { HelpTip } from "../components/HelpTip";
import { MethodologyCatalogue } from "./MethodologyPage";
import {
  BODY,
  CARD,
  INPUT,
  LABEL,
  MUTED,
  PRIMARY_BUTTON,
  QUIET_PANEL,
  SECONDARY_BUTTON,
  SECTION_TITLE,
  SUBTLE_CARD,
} from "../styles";

const SPORTS = ["running", "cycling", "swimming", "strength"] as const;
const DEVICES = ["garmin", "wahoo", "coros", "suunto", "apple_watch"] as const;
const FORMATS = ["fit", "zwo", "erg", "mrc", "ics"] as const;
const GOALS = ["endurance", "speed", "strength_power"] as const;
type SeasonPreset = {
  slug: string;
  sport: string;
  weeks: number;
  sessions_per_week: number;
  experience: string;
  title: string;
  summary: string;
};

const EXPERIENCES = ["beginner_lt_1y", "amateur_1_3y", "experienced_5y_plus"] as const;
const SEASONS = ["linear", "block", "reverse", "pyramid"] as const;
const DISTRIBUTIONS = ["polarized_80_20", "pyramidal", "sweet_spot", "norwegian_threshold"] as const;
const FOCI = ["endurance", "speed", "strength_power"] as const;
const AUTO_METHODOLOGY: Record<string, { season_structure: string; intensity_distribution: string }> = {
  endurance: { season_structure: "linear", intensity_distribution: "polarized_80_20" },
  speed: { season_structure: "pyramid", intensity_distribution: "pyramidal" },
  strength_power: { season_structure: "linear", intensity_distribution: "pyramidal" },
};

function autoMethodology(goal: string, experience: string) {
  const picked = AUTO_METHODOLOGY[goal] ?? AUTO_METHODOLOGY.endurance;
  let season_structure = picked.season_structure;
  let intensity_distribution = picked.intensity_distribution;
  if (experience === "beginner_lt_1y") {
    if (season_structure === "block") season_structure = "linear";
    if (intensity_distribution === "norwegian_threshold") intensity_distribution = "polarized_80_20";
  }
  return {
    season_structure,
    intensity_distribution,
    workout_focus: (GOALS as readonly string[]).includes(goal) ? goal : "endurance",
  };
}
const METRIC_GROUPS = [
  {
    groupKey: "sport.running",
    items: [
      "threshold_pace_sec_km",
      "running_cp_watts",
      "running_threshold_hr_bpm",
      "running_max_hr_bpm",
    ],
  },
  {
    groupKey: "sport.cycling",
    items: [
      "cycling_cp_watts",
      "ftp_watts",
      "cycling_threshold_hr_bpm",
      "cycling_max_hr_bpm",
    ],
  },
  {
    groupKey: "sport.swimming",
    items: [
      "swim_pace",
      "css_mps",
      "swimming_threshold_hr_bpm",
      "swimming_max_hr_bpm",
    ],
  },
  {
    groupKey: "thresholds.groupGeneral",
    items: [
      "threshold_hr_bpm",
      "max_hr_bpm",
    ],
  },
] as const;

const DEFAULT_TARGET_PREFS: TargetPreferences = {
  running: "auto",
  cycling: "auto",
  swimming: "auto",
};

const QUICK_BLOCKS = [
  { key: "workout.quickZ2", dsl: "15m Z2" },
  { key: "workout.quickIntervals", dsl: "5x (4m 105% FTP / 2m 55% FTP)" },
  { key: "workout.quickPaceHr", dsl: "30m Pace 4:30/km + HR 150" },
  { key: "workout.quickSwim", dsl: "8x (100m CSS-2s / 20s rest)" },
];

type ExportBlock = {
  message: string;
  requires_acknowledgement: boolean;
  compatibility: Compatibility;
};

type Athlete = { id: string; label: string; role: string };

function isExportBlock(value: unknown): value is ExportBlock {
  return (
    value !== null &&
    typeof value === "object" &&
    "requires_acknowledgement" in value &&
    "compatibility" in value
  );
}

function addDays(iso: string, days: number): string {
  return isoDayOffset(iso, days);
}

export function CalendarAndNavigatorPage({ hasSession, suggestion }: { hasSession: boolean; suggestion?: Navigator }) {
  const { t, i18n } = useTranslation();
  const [athlete, selectAthlete] = useState("");
  const [athletes, setAthletes] = useState<Athlete[]>([]);
  const [rosterError, setRosterError] = useState(false);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [presets, setPresets] = useState<SeasonPreset[]>([]);
  const [presetBusy, setPresetBusy] = useState<string | null>(null);
  const [plansStatus, setPlansStatus] = useState<"loading" | "loaded" | "error">("loading");
  const [creatingFirst, setCreatingFirst] = useState(false);
  const [planId, setPlanId] = useState("");
  const [updatingExperience, setUpdatingExperience] = useState(false);
  const [methodologyManual, setMethodologyManual] = useState(false);
  const [workouts, setWorkouts] = useState<Workout[]>([]);
  const [thresholds, setThresholds] = useState<ThresholdVersion[]>([]);
  const [targetPrefs, setTargetPrefs] = useState<TargetPreferences>(DEFAULT_TARGET_PREFS);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [confirmedProposal, setConfirmedProposal] = useState<Proposal | null>(null);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const seasonForm = useRef<HTMLDetailsElement>(null);
  const [initialDate, setInitialDate] = useState(() => {
    const today = todayIso();
    const date = new URLSearchParams(window.location.search).get("date");
    return date === isoDayOffset(today, -1) ? date : today;
  });
  const [weekRevision, setWeekRevision] = useState(0);
  const [planForm, setPlanForm] = useState({
    name: suggestion ? t(`goal.${suggestion.goal}`) : "",
    goal: suggestion?.goal ?? "endurance",
    experience: suggestion?.experience ?? "beginner_lt_1y",
    season_structure: "linear",
    intensity_distribution: "polarized_80_20",
    workout_focus: "endurance",
    ...suggestion?.recommended,
    start_date: todayIso(),
    end_date: addDays(todayIso(), 84),
  });

  useLayoutEffect(() => {
    if (suggestion && seasonForm.current) {
      seasonForm.current.open = true;
      seasonForm.current.querySelector("summary")?.focus();
    }
  }, [suggestion]);

  useLayoutEffect(() => {
    if (creatingFirst && seasonForm.current) {
      seasonForm.current.open = true;
      seasonForm.current.querySelector("input")?.focus();
    }
  }, [creatingFirst]);

  const [workoutForm, setWorkoutForm] = useState({
    sport: "running",
    scheduled_date: todayIso(),
    name: "",
    workout_dsl: "5x (4m 105% FTP / 2m 55% FTP)",
    device: "garmin",
  });
  const draftRequest = useRef<AbortController | null>(null);
  const [preview, setPreview] = useState<PreviewDevice | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const exportRequest = useRef<AbortController | null>(null);
  const [exportFormat, setExportFormat] = useState<string>("fit");
  const [confirmation, setConfirmation] = useState<(ExportBlock & { workoutId: string }) | null>(null);

  const [weeks, setWeeks] = useState(1);
  type ShiftChange = { workout_id: string; name?: string; from_date: string; to_date: string };
  const [shiftResult, setShiftResult] = useState<{ planId: string; weeks: number; changes: ShiftChange[] } | null>(null);
  const [shifting, setShifting] = useState(false);
  const shiftPreview = shiftResult?.planId === planId && shiftResult.weeks === weeks ? shiftResult.changes : null;
  useEffect(() => { setShiftResult(null); }, [planId, weeks, weekRevision, workouts]);

  const [thresholdForm, setThresholdForm] = useState({
    metric: new URLSearchParams(location.search).get("tool") === "thresholds" ? "threshold_pace_sec_km" : "ftp_watts",
    value: "",
    effective_from: todayIso(),
  });
  const [savingThreshold, setSavingThreshold] = useState(false);
  const [thresholdResult, setThresholdResult] = useState<{
    role: "status" | "alert";
    message: string;
  } | null>(null);
  const swimPace = thresholdForm.metric === "swim_pace";
  const paceInput = swimPace || thresholdForm.metric === "threshold_pace_sec_km";
  type PlanTool = "all" | "workout" | "thresholds" | "shift" | "proposals";
  const [activeTool, setActiveTool] = useState<PlanTool>(() =>
    new URLSearchParams(location.search).get("tool") === "thresholds" ? "thresholds" : "all",
  );
  const planSettingsRef = useRef<HTMLDetailsElement>(null);

  const locale = i18n.language.startsWith("en") ? "en" : "ru";
  const withLocale = useCallback((path: string) =>
    `${path}${path.includes("?") ? "&" : "?"}locale=${locale}`, [locale]);

  useLayoutEffect(() => {
    setPreview(null);
    setPreviewError(null);
    return () => draftRequest.current?.abort();
  }, [workoutForm.device, workoutForm.workout_dsl, workoutForm.sport, workoutForm.scheduled_date, locale]);

  // A confirmation belongs to exactly the settings and workout version previewed.
  useLayoutEffect(() => {
    setConfirmation(null);
    return () => exportRequest.current?.abort();
  }, [planId, workoutForm.device, exportFormat, workouts, locale, hasSession]);

  function openTool(id: Exclude<PlanTool, "all">) {
    setActiveTool(id);
    const tools = planSettingsRef.current ?? document.getElementById("tool-" + id)?.closest("details");
    if (tools) tools.open = true;
    const heading = document.getElementById("tool-" + id);
    if (heading) {
      heading.focus();
      heading.scrollIntoView?.({ block: "start" });
    }
  }
  useEffect(() => {
    const syncTool = () => {
      if (hasSession && new URLSearchParams(window.location.search).get("tool") === "thresholds") {
        openTool("thresholds");
      }
    };
    syncTool();
    window.addEventListener("popstate", syncTool);
    return () => window.removeEventListener("popstate", syncTool);
  }, [hasSession]);

  function fail(caught: unknown) {
    if (caught instanceof ApiError) {
      const localized = t(`errors.${caught.status}`, { defaultValue: "" });
      const violations = guardrailViolations(caught.detail).map((violation) =>
        typeof violation.message === "string" ? violation.message : String(violation.code ?? ""),
      );
      setError(violations.length > 0 ? violations.join(" ") : localized || t("errors.default"));
      return;
    }
    setError(t("errors.default"));
  }

  const loadWorkouts = useCallback(
    async (id: string) => {
      if (!id) {
        setWorkouts([]);
        return;
      }
      try {
        const data = await apiRequest<{ workouts: Workout[] }>(`/plans/${id}/workouts`);
        setWorkouts(Array.isArray(data?.workouts) ? data.workouts : []);
      } catch (caught) {
        fail(caught);
      }
    },
    [],
  );

  useEffect(() => {
    if (!hasSession) return;
    const abort = new AbortController();
    void apiRequest<{ plans: Plan[] }>("/plans", { signal: abort.signal })
      .then((data) => {
        if (abort.signal.aborted) return;
        setPlans(data.plans);
        const active = data.plans.filter(p => p.start_date <= initialDate && p.end_date >= initialDate)
          .sort((a, b) => b.start_date.localeCompare(a.start_date));
        setPlanId(current => current || active[0]?.id || "");
        if (data.plans.length === 0 && new URLSearchParams(window.location.search).get("add") === "today") {
          const url = new URL(window.location.href);
          url.searchParams.delete("add");
          window.history.replaceState(window.history.state, "", url);
          const today = todayIso();
          setInitialDate(today);
          setPlanForm((current) => ({ ...current, start_date: today, end_date: addDays(today, 84) }));
          setCreatingFirst(true);
        }
        setPlansStatus("loaded");
      })
      .catch((caught) => {
        if (abort.signal.aborted) return;
        fail(caught);
        setPlansStatus("error");
      });
    void apiRequest<Athlete[]>("/calendar/athletes", { signal: abort.signal })
      .then((data) => { if (!abort.signal.aborted) setAthletes(Array.isArray(data) ? data : []); })
      .catch(() => { if (!abort.signal.aborted) setRosterError(true); });
    void apiRequest<{ thresholds: ThresholdVersion[] }>("/thresholds", { signal: abort.signal })
      .then((data) => { if (!abort.signal.aborted && Array.isArray(data?.thresholds)) setThresholds(data.thresholds); })
      .catch((caught) => { if (!abort.signal.aborted) fail(caught); });
    if (!isDemoSession()) {
      void apiRequest<UserProfile>("/profile", { signal: abort.signal })
        .then((data) => {
          if (!abort.signal.aborted && data?.target_preferences) {
            setTargetPrefs({ ...DEFAULT_TARGET_PREFS, ...data.target_preferences });
          }
        })
        .catch(() => { /* optional profile preference fetch */ });
    }
    void apiRequest<{ proposals: Proposal[] }>("/ai/proposals", { signal: abort.signal })
      .then((data) => {
        if (!abort.signal.aborted && Array.isArray(data?.proposals)) {
          setProposals(current => current.length ? current : data.proposals);
        }
      })
      .catch((caught) => { if (!abort.signal.aborted) fail(caught); });
    return () => abort.abort();
  }, [hasSession]);

  useEffect(() => {
    void loadWorkouts(planId);
  }, [planId, loadWorkouts]);

  async function updateTargetPref<K extends keyof TargetPreferences>(
    sport: K,
    value: TargetPreferences[K],
  ) {
    if (!hasSession || isDemoSession() || savingPrefs) return;
    const prev = targetPrefs;
    const next = { ...targetPrefs, [sport]: value };
    setTargetPrefs(next);
    setSavingPrefs(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiRequest<UserProfile>("/profile", {
        method: "PATCH",
        body: { target_preferences: { [sport]: value } },
      });
      if (updated?.target_preferences) {
        setTargetPrefs({ ...DEFAULT_TARGET_PREFS, ...updated.target_preferences });
      }
      setNotice(t("thresholds.prefsSaved"));
      setWeekRevision((r) => r + 1);
      await loadWorkouts(planId);
    } catch (caught) {
      setTargetPrefs(prev);
      fail(caught);
    } finally {
      setSavingPrefs(false);
    }
  }

  function updateGoal(goal: string) {
    setPlanForm((current) =>
      methodologyManual
        ? { ...current, goal }
        : { ...current, goal, ...autoMethodology(goal, current.experience) },
    );
  }

  function updateExperience(experience: string) {
    setPlanForm((current) =>
      methodologyManual
        ? { ...current, experience }
        : { ...current, experience, ...autoMethodology(current.goal, experience) },
    );
  }

  function updateMethodology(field: "season_structure" | "intensity_distribution" | "workout_focus", value: string) {
    setMethodologyManual(true);
    setPlanForm((current) => ({ ...current, [field]: value }));
  }

  useEffect(() => {
    const abort = new AbortController();
    void apiRequest<{ presets: SeasonPreset[] }>(withLocale("/methodology/presets"), { signal: abort.signal })
      .then((data) => {
        if (!abort.signal.aborted && Array.isArray(data?.presets)) setPresets(data.presets);
      })
      .catch(() => undefined);
    return () => abort.abort();
  }, [withLocale]);

  async function applyPreset(preset: SeasonPreset) {
    setError(null);
    setNotice(null);
    setPresetBusy(preset.slug);
    try {
      const created = await apiRequest<{ plan: Plan; workouts_created: number }>(
        withLocale("/plans/from-preset"),
        {
          body: {
            preset_slug: preset.slug,
            start_date: planForm.start_date,
          },
        },
      );
      setPlans((current) => [...current, created.plan]);
      setInitialDate(created.plan.start_date);
      setPlanId(created.plan.id);
      setCreatingFirst(false);
      if (seasonForm.current) seasonForm.current.open = false;
      setNotice(
        t("calendar.presetApplied", {
          title: preset.title,
          count: created.workouts_created,
        }),
      );
    } catch (caught) {
      fail(caught);
    } finally {
      setPresetBusy(null);
    }
  }

  async function createPlan(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const plan = await apiRequest<Plan>(withLocale("/plans"), { body: planForm });
      setPlans((current) => [...current, plan]);
      setInitialDate(planForm.start_date);
      setPlanId(plan.id);
      setCreatingFirst(false);
      if (seasonForm.current) seasonForm.current.open = false;
      setNotice(t("calendar.created"));
    } catch (caught) {
      fail(caught);
    }
  }

  async function updatePlanExperience(experience: string) {
    if (!planId || updatingExperience) return;
    setUpdatingExperience(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await apiRequest<Plan>(withLocale(`/plans/${planId}`), {
        method: "PATCH",
        body: { experience },
      });
      setPlans((current) =>
        current.map((item) => (item.id === updated.id ? updated : item)),
      );
      setWeekRevision((n) => n + 1);
      setNotice(t("calendar.experienceUpdated"));
    } catch (caught) {
      fail(caught);
    } finally {
      setUpdatingExperience(false);
    }
  }

  async function previewDevice(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    draftRequest.current?.abort();
    const request = new AbortController();
    draftRequest.current = request;
    setError(null);
    setPreviewError(null);
    try {
      const data = await apiRequest<PreviewDevice>(withLocale("/workouts/preview-device"), {
        signal: request.signal,
        body: {
          sport: workoutForm.sport,
          workout_dsl: workoutForm.workout_dsl,
          device: workoutForm.device,
          threshold_date: workoutForm.scheduled_date,
        },
      });
      if (!request.signal.aborted) setPreview(data);
    } catch (caught) {
      if (request.signal.aborted) return;
      setPreview(null);
      setPreviewError(
        caught instanceof ApiError && caught.status === 422
          ? t("errors.422")
          : t("errors.default"),
      );
    }
  }

  async function addWorkout() {
    if (!planId) {
      setError(t("workout.selectPlan"));
      return;
    }
    setError(null);
    try {
      const workout = await apiRequest<Workout>(withLocale(`/plans/${planId}/workouts`), {
        body: {
          scheduled_date: workoutForm.scheduled_date,
          sport: workoutForm.sport,
          name: workoutForm.name || t("workout.title"),
          workout_dsl: workoutForm.workout_dsl,
          override: false,
          override_reason: null,
        },
      });
      setWorkouts((current) => [...current, workout]);
      setWeekRevision(n => n+1);
      setNotice(t("workout.added"));
    } catch (caught) {
      fail(caught);
    }
  }

  async function beginExport(workout: Workout) {
    if (workout.plan_id !== planId) return;
    exportRequest.current?.abort();
    const request = new AbortController();
    exportRequest.current = request;
    setError(null);
    setConfirmation(null);
    setNotice(null);
    try {
      const data = await apiRequest<PreviewDevice>(withLocale("/workouts/preview-device"), {
        signal: request.signal,
        body: {
          sport: workout.sport,
          workout_dsl: workout.workout_dsl,
          device: workoutForm.device,
          threshold_date: workout.scheduled_date,
        },
      });
      if (request.signal.aborted) return;
      const compatibility = data.compatibility;
      if (!compatibility.compatible || compatibility.warnings.length > 0) {
        setConfirmation({
          workoutId: workout.id,
          message: t(compatibility.compatible ? "workout.compatible" : "workout.incompatible"),
          requires_acknowledgement: compatibility.compatible,
          compatibility,
        });
        return;
      }
      await exportWorkout(workout.id, false);
    } catch (caught) {
      if (request.signal.aborted) return;
      fail(caught);
    }
  }

  async function exportWorkout(workoutId: string, acknowledge: boolean) {
    const signal = exportRequest.current?.signal;
    if (!signal || signal.aborted) return;
    setConfirmation(null);
    setError(null);
    const token = readSessionToken();
    const query = new URLSearchParams({
      format: exportFormat,
      device: workoutForm.device,
      acknowledge_warnings: acknowledge ? "true" : "false",
      locale,
    });
    try {
      const response = await fetch(
        `${API_PREFIX}/plans/${planId}/workouts/${workoutId}/export?${query.toString()}`,
        {
          method: "POST",
          signal,
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        },
      );
      if (signal.aborted) return;
      if (response.status === 409) {
        const payload: unknown = await response.json().catch(() => null);
        const detail =
          payload !== null && typeof payload === "object" && "detail" in payload
            ? payload.detail
            : null;
        if (isExportBlock(detail)) {
          if (!signal.aborted) setConfirmation({ ...detail, workoutId });
          return;
        }
        setError(t("errors.409"));
        return;
      }
      if (!response.ok) {
        setError(t(`errors.${response.status}`, { defaultValue: t("errors.default") }));
        return;
      }
      const blob = await response.blob();
      if (signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${t("workout.title")}.${exportFormat}`;
      anchor.click();
      URL.revokeObjectURL(url);
      setNotice(t("common.saved"));
    } catch {
      if (!signal.aborted) setError(t("errors.default"));
    }
  }

  async function shift(mode: "preview" | "apply") {
    if (!planId || shifting || (mode === "apply" && !shiftPreview?.length)) return;
    setShifting(true);
    setShiftResult(null);
    setError(null);
    setNotice(null);
    try {
      const data = await apiRequest<{
        changes?: ShiftChange[];
        count?: number;
        restored?: number;
      }>(withLocale(`/plans/${planId}/${mode === "preview" ? "preview-shift" : "apply-shift"}`), {
        body: { weeks, override: false, override_reason: null },
      });
      if (mode === "preview") {
        setShiftResult({ planId, weeks, changes: data.changes ?? [] });
        setNotice(t("shift.previewed"));
      } else {
        setNotice(t("shift.applied"));
        await loadWorkouts(planId);
        setWeekRevision(n => n+1);
      }
    } catch (caught) {
      fail(caught);
    } finally {
      setShifting(false);
    }
  }

  async function undo() {
    if (!planId) return;
    setError(null);
    try {
      const data = await apiRequest<{ restored: number }>(`/plans/${planId}/undo`, {
        method: "POST",
      });
      setNotice(t("shift.restored", { count: data.restored }));
      await loadWorkouts(planId);
      setWeekRevision(n => n+1);
    } catch (caught) {
      fail(caught);
    }
  }

  async function addThreshold(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingThreshold) return;
    setSavingThreshold(true);
    setThresholdResult(null);
    setError(null);
    try {
      let value = Number(thresholdForm.value);
      if (paceInput) {
        const [minutes, seconds] = thresholdForm.value.split(":").map(Number);
        const total = minutes * 60 + seconds;
        value = swimPace ? 100 / total : total;
      }
      const row = await apiRequest<ThresholdVersion>("/thresholds", {
        body: {
          metric: swimPace ? "css_mps" : thresholdForm.metric,
          value,
          effective_from: thresholdForm.effective_from,
          recalculate_future: true,
        },
      });
      setThresholds((current) => [row, ...current]);
      setThresholdResult({
        role: "status",
        message: t("thresholds.recalculated", { count: row.recalculated_workouts ?? 0 }),
      });
    } catch (caught) {
      setThresholdResult({
        role: "alert",
        message: caught instanceof ApiError && caught.status === 409
          ? t("thresholds.duplicate")
          : caught instanceof ApiError && caught.status < 500
            ? t(`errors.${caught.status}`, { defaultValue: t("errors.default") })
            : t("thresholds.unconfirmed"),
      });
    } finally {
      setSavingThreshold(false);
    }
  }

  async function decideProposal(id: string, action: "apply" | "reject") {
    setConfirmedProposal(null);
    setError(null);
    try {
      await apiRequest<Proposal>(`/ai/proposals/${id}/${action}`, { method: "POST" });
      setProposals((current) =>
        current.map((item) =>
          item.id === id ? { ...item, status: action === "apply" ? "applied" : "rejected" } : item,
        ),
      );
      if (action === "apply" && planId) {
        await loadWorkouts(planId);
        setWeekRevision(n => n+1);
      }
    } catch (caught) {
      fail(caught);
    }
  }

  const emptyProfile = hasSession && !athlete && plansStatus === "loaded" && plans.length === 0;
  const activePlan = plans.find((p) => p.id === planId) ?? null;
  const showSeasonForm = plans.length > 0 || Boolean(suggestion) || creatingFirst;
  const beginnerSelected = planForm.experience === "beginner_lt_1y";

  return (
    <main className="calendar-page mx-auto max-w-7xl px-3 py-4 sm:px-6 sm:py-6">
      <header className="max-w-2xl">
        <div className="calendar-title-row">
          <h2 className="text-2xl font-medium tracking-tight">{t("calendar.title")}</h2>
          <HelpTip text={t("helpTip.calendar")} />
        </div>

        {!hasSession ? <p className={`mt-2 ${MUTED}`}>{t("common.loginRequired")}</p> : null}
      </header>

      {hasSession && !athlete ? (
        <p className={`calendar-garmin-hint mt-2 max-w-3xl text-sm ${MUTED}`}>
          {t("calendar.garminPlanHint")}{" "}
          <Link to="/settings#garmin" className="underline">
            {t("calendar.garminPlanHintLink")}
          </Link>
          <Link to="/library" className="ml-3 underline">{t("calendar.browse")}</Link>
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="mt-4 text-sm text-[var(--eh-error)]">
          {error}
        </p>
      ) : null}
      {notice ? <p className="mt-2 text-sm font-semibold text-[var(--eh-salmon-deep)]">{notice}</p> : null}

      {hasSession && (athletes.length > 0 || rosterError) ? (
        <div className="mt-3 max-w-xs">
          {rosterError ? <p className={MUTED}>{t("calendar.rosterError")}</p> : null}
          {athletes.length > 0 ? (
            <label className="grid gap-1">
              <span className={LABEL}>{t("calendar.athlete")}</span>
              <select className={INPUT} value={athlete} onChange={e => selectAthlete(e.target.value)}>
                <option value="">{t("calendar.mine")}</option>
                {athletes.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}
              </select>
            </label>
          ) : null}
        </div>
      ) : null}

      {hasSession && !athlete && showSeasonForm && <div className="calendar-plan-bar mt-4 flex flex-wrap items-center gap-2">
        {plans.length > 0 && <label className="flex flex-wrap items-center gap-2"><span className={LABEL}>{t("calendar.select")}</span><select className={INPUT + " max-w-full sm:max-w-[18rem]"} aria-label={t("calendar.select")} value={planId}
          onChange={e => {
            const selected = plans.find(p => p.id === e.target.value);
            if (selected) {
              const today = todayIso();
              setInitialDate(today >= selected.start_date && today <= selected.end_date ? today : selected.start_date);
            }
            setPlanId(e.target.value);
          }}>
          <option value="">{t("common.none")}</option>
          {plans.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>}
        {activePlan && (
          <label className="flex items-center gap-2 text-sm">
            <span className={LABEL}>{t("calendar.experience")}</span>
            <select
              className={INPUT + " w-auto max-w-[14rem]"}
              aria-label={t("calendar.planExperience")}
              value={activePlan.experience}
              disabled={updatingExperience}
              onChange={(event) => void updatePlanExperience(event.target.value)}
            >
              {EXPERIENCES.map((item) => (
                <option key={item} value={item}>
                  {t(`experience.${item}`)}
                </option>
              ))}
            </select>
          </label>
        )}
        <details ref={seasonForm} className="calendar-season group min-w-0">
          <summary className="cursor-pointer text-sm">{t("calendar.createTitle")}</summary>
          {presets.length > 0 && (
            <div className="mb-4 space-y-2 rounded-[14px] border border-[var(--eh-border)] bg-[var(--eh-subtle)]/35 p-3">
              <div className="text-xs font-semibold text-[var(--eh-ink)]">
                {t("calendar.presetsTitle")}
              </div>
              <p className="text-xs text-[var(--eh-ink-2)]">{t("calendar.presetsHint")}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {presets.map((preset) => (
                  <div
                    key={preset.slug}
                    className="flex flex-col justify-between gap-2 rounded-[12px] border border-[var(--eh-border)] bg-[var(--eh-surface)] p-3"
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="text-xs font-semibold text-[var(--eh-ink)]">{preset.title}</div>
                        <span className="rounded-full bg-[var(--eh-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--eh-ink-2)]">
                          {t(`experience.${preset.experience}`)}
                        </span>
                      </div>
                      <p className="text-[11px] leading-relaxed text-[var(--eh-ink-2)]">{preset.summary}</p>
                    </div>
                    <button
                      type="button"
                      className={SECONDARY_BUTTON + " self-start text-xs"}
                      disabled={isDemoSession() || presetBusy !== null}
                      onClick={() => void applyPreset(preset)}
                    >
                      {presetBusy === preset.slug ? t("common.saving") : t("calendar.presetApply")}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
          <form className="season-draft" onSubmit={createPlan}>
          <p className={MUTED}>{t(suggestion ? "methodology.review" : "planner.seasonFirst")}</p>
          <div className="mt-3 grid gap-3">
            <label className="block space-y-1">
              <span className={LABEL}>{t("calendar.name")}</span>
              <input
                className={INPUT}
                aria-label={t("calendar.name")}
                required
                value={planForm.name}
                onChange={(event) => setPlanForm({ ...planForm, name: event.target.value })}
              />
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className={LABEL}>{t("calendar.start")}</span>
                <input
                  className={INPUT}
                  type="date"
                  value={planForm.start_date}
                  onChange={(event) => setPlanForm({ ...planForm, start_date: event.target.value })}
                />
              </label>
              <label className="block space-y-1">
                <span className={LABEL}>{t("calendar.end")}</span>
                <input
                  className={INPUT}
                  type="date"
                  value={planForm.end_date}
                  onChange={(event) => setPlanForm({ ...planForm, end_date: event.target.value })}
                />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className={LABEL}>{t("calendar.goal")}</span>
                <select
                  className={INPUT}
                  value={planForm.goal}
                  onChange={(event) => updateGoal(event.target.value)}
                >
                  {GOALS.map((item) => (
                    <option key={item} value={item}>
                      {t(`goal.${item}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1">
                <span className={LABEL}>{t("calendar.experience")}</span>
                <select
                  className={INPUT}
                  value={planForm.experience}
                  onChange={(event) => updateExperience(event.target.value)}
                >
                  {EXPERIENCES.map((item) => (
                    <option key={item} value={item}>
                      {t(`experience.${item}`)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className={BODY}>{t(`methodology.guide.${planForm.experience}.${planForm.goal}`)}</p>
            <details className="journal-fold">
              <summary>{t("calendar.advancedMethodology")}</summary>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <div className="grid content-start gap-1">
                  <label className="block space-y-1">
                    <span className={LABEL}>{t("calendar.season")}</span>
                    <select
                      className={INPUT}
                      value={planForm.season_structure}
                      onChange={(event) => updateMethodology("season_structure", event.target.value)}
                    >
                      {SEASONS.map((item) => (
                        <option key={item} value={item}>
                          {t(`season.${item}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="text-xs leading-snug text-[var(--eh-ink-2)]">
                    {t(`calendar.hints.season.${planForm.season_structure}`)}
                  </p>
                  {beginnerSelected && planForm.season_structure === "block" ? (
                    <p className="text-xs leading-snug text-[var(--eh-warn)]">{t("calendar.beginnerUnsafe")}</p>
                  ) : null}
                </div>
                <div className="grid content-start gap-1">
                  <label className="block space-y-1">
                    <span className={LABEL}>{t("calendar.distribution")}</span>
                    <select
                      className={INPUT}
                      value={planForm.intensity_distribution}
                      onChange={(event) =>
                        updateMethodology("intensity_distribution", event.target.value)
                      }
                    >
                      {DISTRIBUTIONS.map((item) => (
                        <option key={item} value={item}>
                          {t(`distribution.${item}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="text-xs leading-snug text-[var(--eh-ink-2)]">
                    {t(`calendar.hints.distribution.${planForm.intensity_distribution}`)}
                  </p>
                  {beginnerSelected && planForm.intensity_distribution === "norwegian_threshold" ? (
                    <p className="text-xs leading-snug text-[var(--eh-warn)]">{t("calendar.beginnerUnsafe")}</p>
                  ) : null}
                </div>
                <div className="grid content-start gap-1">
                  <label className="block space-y-1">
                    <span className={LABEL}>{t("calendar.focus")}</span>
                    <select
                      className={INPUT}
                      value={planForm.workout_focus}
                      onChange={(event) => updateMethodology("workout_focus", event.target.value)}
                    >
                      {FOCI.map((item) => (
                        <option key={item} value={item}>
                          {t(`focus.${item}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="text-xs leading-snug text-[var(--eh-ink-2)]">
                    {t(`calendar.hints.focus.${planForm.workout_focus}`)}
                  </p>
                </div>
              </div>
            </details>
          </div>
          <button type="submit" className="journal-action" disabled={!hasSession}>
            {t("calendar.create")}
          </button>
        </form>
        </details>
      </div>}
      {emptyProfile && !suggestion && !creatingFirst && (
        <section className={`mt-4 ${QUIET_PANEL} calendar-empty-plan`} aria-labelledby="calendar-empty-title">
          <h3 id="calendar-empty-title" className="text-lg font-medium tracking-tight">{t("calendar.emptyTitle")}</h3>
          <p className={`mt-1 ${MUTED}`}>{t("calendar.emptyBody")}</p>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Link to="/coach?onboarding=1" className={PRIMARY_BUTTON}>
              {t("calendar.coachCta")}
            </Link>
            <button type="button" className={SECONDARY_BUTTON} onClick={() => setCreatingFirst(true)}>
              {t("calendar.createManual")}
            </button>
          </div>
        </section>
      )}
      {hasSession && plansStatus === "loading" ? (
        <p role="status" className={`mt-4 ${MUTED}`}>{t("common.loading")}</p>
      ) : null}
      {hasSession && plansStatus !== "loading" && !emptyProfile && <TrainingWeek key={athlete + planId} athlete={athlete} selectAthlete={selectAthlete} planId={planId} initialDate={initialDate} hideRoster
        review={rows => {
          setConfirmedProposal(null);
          setProposals(rows);
          openTool("proposals");
        }} revision={weekRevision} createSeason={date => {
          setPlanForm(f => ({ ...f, start_date: date, end_date: addDays(date, 84) }));
          setCreatingFirst(true);
          if (seasonForm.current) { seasonForm.current.open = true; seasonForm.current.querySelector("input")?.focus(); }
        }} onChanged={() => { if (!athlete) void loadWorkouts(planId); }} />}
      {hasSession && !athlete && <details ref={planSettingsRef} className="journal-fold calendar-plan-settings mt-8">
      <summary>
        <span>{t("planner.planSettings")}</span>
        {proposals.length > 0 && <span className="calendar-tools-badge">{proposals.length}</span>}
      </summary>
      <div className="calendar-plan-panel">
      <nav className="season-tools" aria-label={t("planner.tools")}>
        {(["all", "workout", "thresholds", "shift", "proposals"] as const).map((tool) => (
          <button
            key={tool}
            type="button"
            aria-pressed={activeTool === tool}
            className={activeTool === tool ? "season-tool-pill is-active" : "season-tool-pill"}
            onClick={() => setActiveTool(tool)}
          >
            {tool === "all" ? t("planner.toolAll") : t(`planner.tool_${tool}`)}
            {tool === "proposals" && proposals.length > 0 ? ` (${proposals.length})` : ""}
          </button>
        ))}
        <Link to="/library">{t("planner.chooseSeason")}</Link>
      </nav>
      {planId && workouts.length > 0 && <details className="mt-4"><summary>{t("calendar.workoutsTitle")}</summary>
        <ul>{workouts.map(w => <li key={w.id}>{w.scheduled_date} · {w.name}</li>)}</ul></details>}

      <section className={`mt-6 ${CARD}`} hidden={activeTool !== "all" && activeTool !== "workout"}>
        <h3 id="tool-workout" tabIndex={-1} className={SECTION_TITLE}>{t("workout.title")}</h3>
        <form className="mt-4 grid gap-3" onSubmit={previewDevice}>
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block space-y-1">
              <span className={LABEL}>{t("workout.sport")}</span>
              <select
                className={INPUT}
                aria-label={t("workout.sport")}
                value={workoutForm.sport}
                onChange={(event) => setWorkoutForm({ ...workoutForm, sport: event.target.value })}
              >
                {SPORTS.map((item) => (
                  <option key={item} value={item}>
                    {t(`sport.${item}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className={LABEL}>{t("workout.date")}</span>
              <input
                className={INPUT}
                type="date"
                value={workoutForm.scheduled_date}
                onChange={(event) =>
                  setWorkoutForm({ ...workoutForm, scheduled_date: event.target.value })
                }
              />
            </label>
            <label className="block space-y-1">
              <span className={LABEL}>{t("workout.device")}</span>
              <select
                className={INPUT}
                aria-label={t("workout.device")}
                value={workoutForm.device}
                onChange={(event) => setWorkoutForm({ ...workoutForm, device: event.target.value })}
              >
                {DEVICES.map((item) => (
                  <option key={item} value={item}>
                    {t(`device.${item}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <label className="block space-y-1">
            <span className={LABEL}>{t("workout.name")}</span>
            <input
              className={INPUT}
              value={workoutForm.name}
              onChange={(event) => setWorkoutForm({ ...workoutForm, name: event.target.value })}
            />
          </label>

          <label className="block space-y-1">
            <span className={LABEL}>{t("workout.dsl")}</span>
            <textarea
              className={`${INPUT} min-h-24 font-mono`}
              aria-label={t("workout.dsl")}
              value={workoutForm.workout_dsl}
              onChange={(event) => setWorkoutForm({ ...workoutForm, workout_dsl: event.target.value })}
            />
            <span className="text-[11px] text-[var(--eh-ink-3)]">{t("workout.dslHint")}</span>
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <span className={LABEL}>{t("workout.quick")}</span>
            {QUICK_BLOCKS.map((block) => (
              <button
                key={block.key}
                type="button"
                className={SECONDARY_BUTTON}
                onClick={() =>
                  setWorkoutForm((current) => ({
                    ...current,
                    workout_dsl: current.workout_dsl
                      ? `${current.workout_dsl}\n${block.dsl}`
                      : block.dsl,
                  }))
                }
              >
                {t(block.key)}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap gap-2">
            <button type="submit" className={PRIMARY_BUTTON} disabled={!hasSession}>
              {t("workout.preview")}
            </button>
            <button
              type="button"
              className={SECONDARY_BUTTON}
              onClick={() => void addWorkout()}
              disabled={!hasSession}
            >
              {t("workout.add")}
            </button>
          </div>
        </form>

        {previewError ? (
          <p role="alert" className="mt-3 text-sm text-[var(--eh-error)]">
            {previewError}
          </p>
        ) : null}

        {preview ? (
          <div className="mt-4 space-y-2">
            <p className={preview.compatibility.compatible ? "text-sm text-[var(--eh-ink-2)]" : "text-sm text-[var(--eh-error)]"}>
              {preview.compatibility.compatible ? t("workout.compatible") : t("workout.incompatible")}
            </p>
            <p className="text-xs text-[var(--eh-ink-3)]">
              {t("workout.duration")}:{" "}
              {preview.plan.duration_sec
                ? `${Math.round(preview.plan.duration_sec / 60)} ${t("unit.minute")}`
                : t("common.noData")}
            </p>
            {preview.compatibility.warnings.length > 0 ? (
              <ul className="space-y-1 text-xs text-[var(--eh-warn)]">
                {preview.compatibility.warnings.map((warning) => (
                  <li key={`${warning.code}-${warning.step ?? ""}`}>
                    <code className="rounded bg-[var(--eh-subtle)] px-1.5 py-0.5 text-[11px]">
                      {warning.code}
                    </code>{" "}
                    {warning.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        {workouts.length > 0 ? (
          <div className="mt-6">
            <h4 className="text-sm font-medium">{t("workout.exportTitle")}</h4>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <select
                className={`${INPUT} w-28`}
                aria-label={t("workout.exportFormat")}
                value={exportFormat}
                onChange={(event) => setExportFormat(event.target.value)}
              >
                {FORMATS.map((item) => (
                  <option key={item} value={item}>
                    {t(`format.${item}`)}
                  </option>
                ))}
              </select>
              {workouts.map((workout) => (
                <button
                  key={workout.id}
                  type="button"
                  className={SECONDARY_BUTTON}
                  onClick={() => void beginExport(workout)}
                >
                  {workout.scheduled_date} · {t(`format.${exportFormat}`)}
                </button>
              ))}
            </div>
            {confirmation ? (
              <div role="alert" className="mt-3 space-y-2 rounded-xl bg-[var(--eh-subtle)] p-3">
                <p className="text-sm text-[var(--eh-warn)]">{confirmation.message}</p>
                <ul className="space-y-1 text-xs text-[var(--eh-warn)]">
                  {confirmation.compatibility.warnings.map((warning) => (
                    <li key={`${warning.code}-${warning.step ?? ""}`}>
                      <code>{warning.code}</code> {warning.message}
                    </li>
                  ))}
                </ul>
                {confirmation.requires_acknowledgement ? (
                  <button
                    type="button"
                    className={PRIMARY_BUTTON}
                    onClick={() => void exportWorkout(confirmation.workoutId, true)}
                  >
                    {t("workout.exportAck")}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      <section
        className={`mt-6 grid gap-4 season-settings${activeTool === "all" ? " sm:grid-cols-2" : ""}`}
        hidden={activeTool !== "all" && activeTool !== "thresholds" && activeTool !== "shift"}
      >
        <div className={CARD} hidden={activeTool !== "all" && activeTool !== "thresholds"}>
          <h3 id="tool-thresholds" tabIndex={-1} className={SECTION_TITLE}>{t("thresholds.title")}</h3>
          <p className={`mt-1 text-xs ${MUTED}`}>{t("thresholds.hint")}</p>
          {thresholds.length === 0 ? (
            <p className={`mt-2 ${MUTED}`}>{t("thresholds.empty")}</p>
          ) : (
            <ul className="mt-3 space-y-1 text-sm">
              {thresholds.map((row) => (
                <li key={row.id} className="flex justify-between gap-2">
                  <span>{t(`metric.${row.metric === "css_mps" ? "swim_pace" : row.metric}`)}</span>
                  <span className="text-[var(--eh-ink-3)]">
                    {row.metric === "css_mps"
                      ? formatPace(100 / row.value, t("common.noData"), t("thresholds.cssSpeed", { speed: Number(row.value.toFixed(3)) }))
                      : row.metric === "threshold_pace_sec_km"
                        ? formatPace(row.value, t("common.noData"), "").trim()
                        : row.value} · {row.effective_from}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <form className="mt-4 grid gap-2" onSubmit={addThreshold}
            onChange={() => setThresholdResult(null)}>
            <label>{t("thresholds.metric")}
            <select
              className={INPUT}
              aria-label={t("thresholds.metric")}
              disabled={savingThreshold}
              value={thresholdForm.metric}
              onChange={(event) =>
                setThresholdForm({ ...thresholdForm, metric: event.target.value, value: "" })
              }
            >
              {METRIC_GROUPS.map((group) => (
                <optgroup key={group.groupKey} label={t(group.groupKey)}>
                  {group.items.map((item) => (
                    <option key={item} value={item}>
                      {t(`metric.${item}`)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select></label>
            <label>{t("thresholds.value")}
            <input
              className={INPUT}
              aria-label={t("thresholds.value")}
              {...(paceInput
                ? {
                    type: "text",
                    pattern: "(?!0+:00)[0-9]+:[0-5][0-9]",
                    placeholder: swimPace ? "1:45" : "4:30",
                    title: t("thresholds.paceFormat"),
                  }
                : { type: "number", step: "0.01", min: "0" })}
              required
              disabled={savingThreshold}
              value={thresholdForm.value}
              onChange={(event) => setThresholdForm({ ...thresholdForm, value: event.target.value })}
            /></label>
            <label>{t("thresholds.effective")}
            <input
              className={INPUT}
              type="date"
              aria-label={t("thresholds.effective")}
              disabled={savingThreshold}
              value={thresholdForm.effective_from}
              onChange={(event) =>
                setThresholdForm({ ...thresholdForm, effective_from: event.target.value })
              }
            /></label>
            <button type="submit" className={PRIMARY_BUTTON} disabled={!hasSession || savingThreshold} aria-busy={savingThreshold}>
              {savingThreshold ? t("thresholds.saving") : t("thresholds.add")}
            </button>
            {thresholdResult && (
              <p role={thresholdResult.role} className="text-sm">{thresholdResult.message}</p>
            )}
          </form>
          {hasSession && !isDemoSession() ? (
            <div className="mt-4 border-t border-[var(--eh-border)] pt-3">
              <p className={LABEL}>{t("thresholds.targetPrefsTitle")}</p>
              <p className={`mt-1 text-xs ${MUTED}`}>{t("thresholds.targetPrefsHint")}</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-3">
                <label className="text-xs">
                  {t("sport.running")}
                  <select
                    className={INPUT}
                    aria-label={`${t("thresholds.targetPrefsTitle")} · ${t("sport.running")}`}
                    disabled={savingPrefs}
                    value={targetPrefs.running}
                    onChange={(event) =>
                      void updateTargetPref("running", event.target.value as TargetPreferences["running"])
                    }
                  >
                    <option value="auto">{t("targetChannel.auto")}</option>
                    <option value="pace">{t("targetChannel.pace")}</option>
                    <option value="cp">{t("targetChannel.cp")}</option>
                    <option value="hr">{t("targetChannel.hr")}</option>
                  </select>
                </label>
                <label className="text-xs">
                  {t("sport.cycling")}
                  <select
                    className={INPUT}
                    aria-label={`${t("thresholds.targetPrefsTitle")} · ${t("sport.cycling")}`}
                    disabled={savingPrefs}
                    value={targetPrefs.cycling}
                    onChange={(event) =>
                      void updateTargetPref("cycling", event.target.value as TargetPreferences["cycling"])
                    }
                  >
                    <option value="auto">{t("targetChannel.auto")}</option>
                    <option value="cp">{t("targetChannel.cp")}</option>
                    <option value="ftp">{t("targetChannel.ftp")}</option>
                    <option value="hr">{t("targetChannel.hr")}</option>
                  </select>
                </label>
                <label className="text-xs">
                  {t("sport.swimming")}
                  <select
                    className={INPUT}
                    aria-label={`${t("thresholds.targetPrefsTitle")} · ${t("sport.swimming")}`}
                    disabled={savingPrefs}
                    value={targetPrefs.swimming}
                    onChange={(event) =>
                      void updateTargetPref("swimming", event.target.value as TargetPreferences["swimming"])
                    }
                  >
                    <option value="auto">{t("targetChannel.auto")}</option>
                    <option value="css">{t("targetChannel.css")}</option>
                    <option value="hr">{t("targetChannel.hr")}</option>
                  </select>
                </label>
              </div>
            </div>
          ) : null}
          <ThresholdsGuide />
        </div>

        <div className={CARD} hidden={activeTool !== "all" && activeTool !== "shift"}>
          <h3 id="tool-shift" tabIndex={-1} className={SECTION_TITLE}>{t("shift.title")}</h3>
          <p className={MUTED}>{t(planId ? "shift.hint" : "shift.choose")}</p>
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <label className="block space-y-1">
              <span className={LABEL}>{t("shift.weeks")}</span>
              <input
                className={`${INPUT} w-24`}
                type="number"
                min={1}
                max={12}
                aria-label={t("shift.weeks")}
                value={weeks}
                onChange={(event) => setWeeks(Number(event.target.value))}
              />
            </label>
            <button type="button" className={SECONDARY_BUTTON} disabled={!planId || shifting || !Number.isInteger(weeks) || weeks < 1 || weeks > 12} onClick={() => void shift("preview")}>
              {t("shift.preview")}
            </button>
            <button type="button" className={PRIMARY_BUTTON} disabled={!shiftPreview?.length || shifting} onClick={() => void shift("apply")}>
              {t("shift.apply")}
            </button>
            <button type="button" className={SECONDARY_BUTTON} disabled={!planId || shifting} onClick={() => void undo()}>
              {t("shift.undo")}
            </button>
          </div>
          {shiftPreview === null ? null : shiftPreview.length === 0 ? (
            <p className={`mt-3 ${MUTED}`}>{t("shift.none")}</p>
          ) : (
            <ul className="mt-3 max-h-48 space-y-1 overflow-auto text-xs">
              {shiftPreview.map((change) => (
                <li key={change.workout_id}>
                  {change.name ?? change.workout_id}: {change.from_date} → {change.to_date}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section className={`mt-6 ${CARD}`} hidden={activeTool !== "all" && activeTool !== "proposals"}>
        <h3 id="tool-proposals" tabIndex={-1} className={SECTION_TITLE}>{t("proposals.title")}</h3>
        {proposals.length === 0 ? (
          <p className={`mt-2 ${MUTED}`}>{t("proposals.empty")}</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {proposals.map((proposal) => {
              const warnings = proposal.guardrail_warnings;
              const reason = proposal.diff_payload.request?.override_reason?.trim();
              const confirmed = confirmedProposal === proposal;
              const previewData = proposal.diff_payload.preview;
              const after = previewData?.after ?? null;
              const before = previewData?.before ?? null;
              const noData = t("common.noData");
              return (
                <li key={proposal.id} className={SUBTLE_CARD}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-sm font-medium">{proposal.summary}</p>
                    <span className="text-[11px] uppercase tracking-[0.12em] text-[var(--eh-ink-3)]">
                      {t(
                        `proposals.status${proposal.status[0].toUpperCase()}${proposal.status.slice(1)}`,
                      )}
                    </span>
                  </div>
                  <p className="text-sm font-medium text-[var(--eh-ink-2)]">
                    {proposal.operation === "plan_week"
                      ? plans.find(p => p.id === proposal.plan_id)?.name
                      : t("proposals.operation") + ": " + proposal.operation}
                  </p>
                  {previewData?.changes?.length ? (
                    <ul className="mt-2 space-y-1 text-xs">
                      {previewData.changes.map((change) => (
                        <li key={change.workout_id}>
                          {t("proposals.from")} {change.from_date} → {t("proposals.to")}{" "}
                          {change.to_date}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {previewData?.after_items?.length ? (
                    <div className="mt-2 space-y-1 text-xs text-[var(--eh-ink-2)]">
                      <p className="text-[var(--eh-ink-3)]">
                        {t("proposals.weekBatch", {
                          added: previewData.added_count ?? previewData.after_items.length,
                          replaced: previewData.replaced_count ?? 0,
                        })}{" "}
                        ·{" "}
                        {formatDuration(
                          previewData.total_duration_sec ?? null,
                          noData,
                          t("unit.hour"),
                          t("unit.minute"),
                        )}
                      </p>
                      {previewData.before_items?.map((item, idx) => <p key={idx}>
                        {t("coach.replaced")} {item.scheduled_date} · {item.name} · {item.workout_dsl}
                      </p>)}
                      <ul className="space-y-1">
                        {previewData.after_items.map((item, idx) => {
                          const target = /^-?\s*\d+m (open|Z[1-5])$/.exec(item.workout_dsl ?? "")?.[1];
                          return <li key={idx} className="break-words border-l-2 border-[var(--eh-salmon)] py-1 pl-3 text-sm">
                            <b>{journalDate(item.scheduled_date, locale)} · {item.name ?? noData}</b>
                            <p>{item.sport ? t(`sport.${item.sport}`, { defaultValue: item.sport }) : noData}
                              {" · "}{formatDuration(item.duration_sec, noData, t("unit.hour"), t("unit.minute"))}
                              {target && " · " + (target === "open" ? t("coach.open") : target)}
                            </p>
                            {!target && item.workout_dsl && <p className="whitespace-pre-wrap">{item.workout_dsl}</p>}
                          </li>;
                        })}
                      </ul>
                    </div>
                  ) : null}
                  {after ? (
                    <div className="mt-2 space-y-1 text-xs text-[var(--eh-ink-2)]">
                      <p className="text-[var(--eh-ink-3)]">{t("proposals.addedWorkout")}</p>
                      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                        <dt>{t("workout.date")}</dt>
                        <dd>
                          {before?.scheduled_date ?? t("proposals.wasAbsent")} →{" "}
                          {after.scheduled_date ?? noData}
                        </dd>
                        <dt>{t("workout.name")}</dt>
                        <dd>
                          {before?.name ?? t("proposals.wasAbsent")} → {after.name ?? noData}
                        </dd>
                        <dt>{t("workout.sport")}</dt>
                        <dd>
                          {before?.sport ? t(`sport.${before.sport}`, { defaultValue: before.sport }) : t("proposals.wasAbsent")} →{" "}
                          {after.sport ? t(`sport.${after.sport}`, { defaultValue: after.sport }) : noData}
                        </dd>
                        <dt>{t("workout.dsl")}</dt>
                        <dd>
                          <pre className="whitespace-pre-wrap font-mono text-[11px]">
                            {after.workout_dsl ?? noData}
                          </pre>
                        </dd>
                        <dt>{t("workout.duration")}</dt>
                        <dd>
                          {formatDuration(
                            after.duration_sec,
                            noData,
                            t("unit.hour"),
                            t("unit.minute"),
                          )}
                        </dd>
                        <dt>{t("workout.target")}</dt>
                        <dd>
                          {[
                            after.target_power_watts
                              ? `${Math.round(after.target_power_watts)} W`
                              : null,
                            after.target_pace_sec_km
                              ? formatPace(
                                  after.target_pace_sec_km,
                                  noData,
                                  t("unit.perKm"),
                                )
                              : null,
                            after.target_hr_bpm
                              ? `${Math.round(after.target_hr_bpm)} ${t("unit.bpm")}`
                              : null,
                          ]
                            .filter((item): item is string => item !== null)
                            .join(" · ") || noData}
                        </dd>
                      </dl>
                    </div>
                  ) : null}
                  {warnings.length > 0 && (
                    <div className="mt-3 rounded-lg bg-[var(--eh-warn-soft)] p-3 text-sm text-[var(--eh-warn)] break-words">
                      {warnings.map(code => (
                        <p key={code} className="font-medium">
                          {code === "weekly_load_jump_over_12_percent"
                            ? t("proposals.weeklyJump")
                            : t("proposals.warning", { code })}
                        </p>
                      ))}
                      <p>{t("proposals.overrideReason", { reason: reason || noData })}</p>
                      {proposal.status === "pending" && (
                        <label className="mt-2 flex items-start gap-2">
                          <input
                            type="checkbox"
                            className="mt-1"
                            checked={confirmed}
                            onChange={event => setConfirmedProposal(event.target.checked ? proposal : null)}
                          />
                          {t("proposals.confirmOverride")}
                        </label>
                      )}
                    </div>
                  )}
                  {proposal.status === "pending" ? (
                    <div className="mt-2 flex gap-2">
                      <button
                        type="button"
                        className={PRIMARY_BUTTON}
                        disabled={warnings.length > 0 && !confirmed}
                        onClick={() => void decideProposal(proposal.id, "apply")}
                      >
                        {t("proposals.apply")}
                      </button>
                      <button
                        type="button"
                        className={SECONDARY_BUTTON}
                        onClick={() => void decideProposal(proposal.id, "reject")}
                      >
                        {t("proposals.reject")}
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="mt-10">
        <MethodologyCatalogue
          compact
          initialExperience={plans.find((p) => p.id === planId)?.experience ?? planForm.experience}
        />
      </section>
      </div>
      </details>}
    </main>
  );
}
