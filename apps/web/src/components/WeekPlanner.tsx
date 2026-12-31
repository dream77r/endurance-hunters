import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  API_PREFIX,
  ApiError,
  apiRequest,
  type BrickLeg,
  type Methodology,
  type Proposal,
  type TargetPreferences,
  type UserProfile,
} from "../api";
import { Link } from "../router";
import { isDemoSession, readSessionToken } from "../authSession";
import { formatDuration, isoDayOffset, todayIso } from "../format";
import { INPUT, SECONDARY_BUTTON } from "../styles";
import {
  applyTemplateChannel,
  templateLoad, type LoadFilter,
  targetChannelsForSport,
  type TemplateChannel,
} from "../workoutTemplates";
import { LoadPicker } from "./LoadPicker";
import { GarminPlanDetails } from "./GarminPlanDetails";
import { SessionFeedback } from "./SessionFeedback";
import { SessionChange } from "./SessionChange";
import { initialWorkout, WorkoutBlocks } from "./WorkoutBlocks";
import { WeekCoach } from "./WeekCoach";
import { WeekCopy, weekRows, type Entry } from "./WeekCopy";
import { WeekDeviceExport } from "./WeekDeviceExport";
import type { ScheduledSession, Week } from "./TrainingWeek";

type Template = { name: string; sport: string; dsl: string };
type LibraryItem = Template & {
  id: string;
  slug?: string;
  summary?: string;
  category?: string;
  durationSec?: number | null;
  distanceM?: number | null;
  brickSessions?: BrickLeg[];
};
const presets = [
  { id: "easyRun", sport: "running", dsl: "30m Z2" },
  { id: "steadyRide", sport: "cycling", dsl: "50m Z2" },
  { id: "swim", sport: "swimming", dsl: "8x (100m CSS-2s / 20s rest)" },
  { id: "longRun", sport: "running", dsl: "65m Z2" },
  { id: "strength", sport: "strength", dsl: "25m Z1" },
];
type Panel =
  | { kind: "quick"; day: string }
  | { kind: "library"; day: string }
  | { kind: "custom"; day: string }
  | { kind: "add"; item: LibraryItem }
  | { kind: "confirmTemplate"; item: LibraryItem; day: string; channel: TemplateChannel }
  | { kind: "session" | "move" | "copy" | "edit" | "remove"; session: ScheduledSession; day: string }
  | { kind: "actual"; session: Week["days"][number]["actual"][number]; day: string }
  | { kind: "garmin"; title: string; day: string }
  | { kind: "coach" }
  | { kind: "week" };
type Drag = { item: LibraryItem } | { session: ScheduledSession; day: string };
export type UndoAction = { path: string; body: object; day: string };

export function WeekPlanner({ week, review, refresh, navigate, createSeason, undo, setUndo, pending, setPending }: {
  week: Week; review?: (rows: Proposal[]) => void; refresh: () => void; navigate: (date: string) => void; createSeason?: (date: string) => void;
  undo: UndoAction | null; setUndo: (undo: UndoAction | null) => void;
  pending: boolean; setPending: (value: boolean) => void;
}) {
  const { t, i18n } = useTranslation();
  const [draft, setDraft] = useState<Template>({ name: "", sport: "running", dsl: "30m Z2" });
  const [curated, setCurated] = useState<LibraryItem[]>([]);
  const [custom, setCustom] = useState<LibraryItem[]>([]);
  const [templatesFailed, setTemplatesFailed] = useState(false);
  const [templateSport, setTemplateSport] = useState<string>("all");
  const [templateCategory, setTemplateCategory] = useState<string>("all");
  const [load, setLoad] = useState<LoadFilter>("all");
  const [templateChannel, setTemplateChannel] = useState<TemplateChannel>("auto");
  const [targetPrefs, setTargetPrefs] = useState<TargetPreferences | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [target, setTarget] = useState("");
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");
  const [hover, setHover] = useState("");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [directGarmin, setDirectGarmin] = useState(false);
  const drag = useRef<Drag | null>(null);
  const lastRequest = useRef({ payload: "", id: "" });
  const lock = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const plan = week.plan;
  const base = `/calendar/${week.owner}/plans/${plan?.id}`;
  const monday = week.days[0].date;
  const sunday = week.days[6].date;
  const showGarmin = week.role === "owner" && !isDemoSession();
  const garminCount = showGarmin ? week.days.reduce((n, day) => n + (day.garmin_events?.length ?? 0), 0) : 0;
  const writable = !isDemoSession() && (week.role === "owner" || week.role === "head" || ["running", "cycling", "swimming", "strength"].includes(week.role));
  const canUse = (item: Template & { brickSessions?: BrickLeg[] }) =>
    week.role === "owner" ||
    week.role === "head" ||
    (item.brickSessions?.length
      ? item.brickSessions.every(leg => week.role === leg.sport)
      : week.role === item.sport);
  const fallbackStock: LibraryItem[] = presets.map(p => ({ ...p, name: t("planner." + p.id) })).filter(canUse);
  const stock = (curated.length > 0 ? curated : fallbackStock).filter(canUse);
  const personal = custom.filter(canUse);
  const items = [...stock, ...personal];

  const locale = (i18n.resolvedLanguage ?? i18n.language ?? "ru").startsWith("en") ? "en" : "ru";
  const sessions = week.days.flatMap(d => d.planned.filter(s => s.status === "planned").map(session => ({ session, day: d.date })));
  const formatDay = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(i18n.language, { ...options, timeZone: "UTC" }).format(new Date(date + "T12:00:00Z"));
  const duration = (sec: number | null) => formatDuration(sec, t("common.noData"), t("unit.hour"), t("unit.minute"));
  const within = (d: string) => !!plan && (!plan.start || d >= plan.start) && (!plan.end || d <= plan.end);
  const dates = week.days.filter(d => within(d.date));
  const today = todayIso();
  const firstDate = dates.find(d => d.date === today)?.date ?? dates[0]?.date;
  const [sport, setSport] = useState(stock[0]?.sport ?? "running");
  const [quickName, setQuickName] = useState("");
  const [minutes, setMinutes] = useState("30");
  const [zone, setZone] = useState("Z2");
  type TargetBasis =
    | "powerZone" | "ftp" | "watts" | "wattsRange"
    | "hrZone" | "hr" | "hrRange"
    | "paceZone" | "paceKm" | "paceRangeKm" | "pace100m" | "paceRange100m";
  const [targetBasis, setTargetBasis] = useState<TargetBasis>("powerZone");
  const [targetValue, setTargetValue] = useState("");
  const [rangeFrom, setRangeFrom] = useState("");
  const [rangeTo, setRangeTo] = useState("");
  const zonePercents: Record<string, string> = { Z1: "50%", Z2: "70%", Z3: "82%", Z4: "97%", Z5: "112%" };
  const basisOptionsFor = (s: string): TargetBasis[] => {
    if (s === "cycling") return ["powerZone", "watts", "wattsRange", "ftp", "hrZone", "hr", "hrRange"];
    if (s === "running") return ["powerZone", "paceZone", "paceKm", "paceRangeKm", "hrZone", "hr", "hrRange", "watts", "wattsRange", "ftp"];
    if (s === "swimming") return ["powerZone", "paceZone", "pace100m", "paceRange100m", "hrZone", "hr", "hrRange"];
    return ["powerZone", "hrZone", "hr", "hrRange"];
  };
  const basisLabel = (b: TargetBasis) => {
    if (b === "powerZone") return sport === "cycling" ? t("planner.powerZoneBasis") : t("planner.effort");
    if (b === "ftp") return t("planner.percentOfFtp");
    if (b === "watts") return t("planner.unit_watts");
    if (b === "wattsRange") return t("planner.wattsRange");
    if (b === "hrZone") return t("planner.hrZone");
    if (b === "hr") return t("planner.unit_hr");
    if (b === "hrRange") return t("planner.hrRange");
    if (b === "paceZone") return t("planner.paceZone");
    if (b === "paceKm") return t("planner.unit_km");
    if (b === "paceRangeKm") return t("planner.paceRangeKm");
    if (b === "pace100m") return t("planner.unit_100m");
    return t("planner.paceRange100m");
  };
  const buildQuickDsl = (mins: string): string | null => {
    const base = Number(mins) + "m ";
    if (targetBasis === "powerZone") return base + zone;
    if (targetBasis === "hrZone") return base + "HR " + zone;
    if (targetBasis === "paceZone") return base + "Pace " + zone;
    if (targetBasis === "watts") return targetValue.trim() ? base + targetValue.trim() + "W" : null;
    if (targetBasis === "wattsRange") return rangeFrom.trim() && rangeTo.trim() ? base + rangeFrom.trim() + "-" + rangeTo.trim() + "W" : null;
    if (targetBasis === "ftp") return targetValue.trim() ? base + targetValue.trim() + "% FTP" : null;
    if (targetBasis === "hr") return targetValue.trim() ? base + "HR " + targetValue.trim() : null;
    if (targetBasis === "hrRange") return rangeFrom.trim() && rangeTo.trim() ? base + "HR " + rangeFrom.trim() + "-" + rangeTo.trim() : null;
    if (targetBasis === "paceKm") return targetValue.trim() ? base + "Pace " + targetValue.trim() + "/km" : null;
    if (targetBasis === "paceRangeKm") return rangeFrom.trim() && rangeTo.trim() ? base + "Pace " + rangeFrom.trim() + "-" + rangeTo.trim() + "/km" : null;
    if (targetBasis === "pace100m") return targetValue.trim() ? base + "Pace " + targetValue.trim() + "/100m" : null;
    if (targetBasis === "paceRange100m") return rangeFrom.trim() && rangeTo.trim() ? base + "Pace " + rangeFrom.trim() + "-" + rangeTo.trim() + "/100m" : null;
    return null;
  };
  const isRangeBasis = ["wattsRange", "hrRange", "paceRangeKm", "paceRange100m"].includes(targetBasis);
  const isZoneBasis = ["powerZone", "hrZone", "paceZone"].includes(targetBasis);
  const isPaceBasis = ["paceKm", "paceRangeKm", "pace100m", "paceRange100m"].includes(targetBasis);
  const validRange = (() => {
    if (!isRangeBasis) return true;
    const from = rangeFrom.trim();
    const to = rangeTo.trim();
    if (!from || !to) return false;
    if (targetBasis === "wattsRange" || targetBasis === "hrRange") {
      const a = Number(from), b = Number(to);
      return Number.isFinite(a) && Number.isFinite(b) && a > 0 && b >= a;
    }
    const paceToSec = (v: string) => {
      const m = /^(\d+):([0-5]\d)$/.exec(v);
      return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
    };
    return paceToSec(from) > 0 && paceToSec(to) > 0;
  })();
  const validSingle = (() => {
    if (isZoneBasis || isRangeBasis) return true;
    const v = targetValue.trim();
    if (!v) return false;
    if (isPaceBasis) {
      const m = /^(\d+):([0-5]\d)$/.exec(v);
      return !!m && Number(m[1]) * 60 + Number(m[2]) > 0;
    }
    const n = Number(v);
    return Number.isFinite(n) && n > 0;
  })();
  const basisReady = isZoneBasis || (isRangeBasis ? validRange : validSingle);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("add") !== "today" || week.role !== "owner" || !writable) return;
    url.searchParams.delete("add");
    window.history.replaceState(window.history.state, "", url);
    if (!plan) createSeason?.(today);
    else if (dates.some(d => d.date === today)) open({ kind: "quick", day: today });
  }, [week]);
  const recordings = week.days.reduce((count, day) => count + day.actual.length, 0);
  const copyRows = weekRows(week);

  useEffect(() => {
    const abort = new AbortController();
    void apiRequest<Methodology>(`/methodology?locale=${locale}`, { signal: abort.signal, auth: false })
      .then(data => {
        if (abort.signal.aborted || !Array.isArray(data?.templates) || data.templates.length === 0) return;
        setCurated(
          data.templates.map(item => ({
            id: item.slug,
            slug: item.slug,
            name: item.title,
            sport: item.sport,
            dsl: item.dsl,
            summary: item.summary,
            category: item.category,
            durationSec: item.duration_sec,
            distanceM: item.distance_m,
            brickSessions: item.brick_sessions,
          })),
        );
      })
      .catch(() => { /* fallback presets remain available */ });
    return () => abort.abort();
  }, [locale]);
  useEffect(() => {
    if (week.role !== "owner" || isDemoSession()) return;
    const abort = new AbortController();
    void apiRequest<UserProfile>("/profile", { signal: abort.signal })
      .then(data => {
        if (!abort.signal.aborted && data?.target_preferences) setTargetPrefs(data.target_preferences);
      })
      .catch(() => { /* optional target prefs */ });
    return () => abort.abort();
  }, [week.role]);
  useEffect(() => {
    const openFromUrl = () => {
      const url = new URL(window.location.href);
      const slug = url.searchParams.get("template");
      if (!slug || !writable || curated.length === 0) return;
      const matched = curated.find(item => item.slug === slug && canUse(item));
      if (!matched) return;
      url.searchParams.delete("template");
      window.history.replaceState(window.history.state, "", url);
      if (!plan) createSeason?.(today);
      else open({ kind: "add", item: matched }, firstDate ?? (within(monday) ? monday : plan.start));
    };
    openFromUrl();
    window.addEventListener("popstate", openFromUrl);
    return () => window.removeEventListener("popstate", openFromUrl);
  }, [curated, plan, writable]);
  useEffect(() => {
    if (!writable) return;
    const abort = new AbortController();
    void apiRequest<LibraryItem[]>("/calendar/templates", { signal: abort.signal })
      .then(rows => { if (!abort.signal.aborted && Array.isArray(rows)) setCustom(rows); })
      .catch(() => { if (!abort.signal.aborted) setTemplatesFailed(true); });
    return () => abort.abort();
  }, [writable]);
  useEffect(() => {
    if (week.role !== "owner" || isDemoSession()) return;
    const abort = new AbortController();
    void apiRequest<{ connected: boolean }>("/integrations/garmin/direct", { signal: abort.signal })
      .then(data => { if (!abort.signal.aborted) setDirectGarmin(Boolean(data.connected)); })
      .catch(() => { /* Intervals.icu remains available */ });
    return () => abort.abort();
  }, [week.role]);
  useEffect(() => {
    if (panel && dialog.current && !dialog.current.open) {
      if (typeof dialog.current.showModal === "function") dialog.current.showModal();
      else dialog.current.open = true;
    }
  }, [panel]);
  function open(value: Panel, date = monday) {
    if (!panel) opener.current = document.activeElement as HTMLElement;
    if (value.kind === "add") {
      const allowed = targetChannelsForSport(value.item.sport);
      setTemplateChannel(curr => (allowed.includes(curr) ? curr : "auto"));
    }
    setFailure(""); setMessage(""); setTarget(date); setPanel(value);
  }
  function close() {
    dialog.current?.close?.(); setPanel(null);
    opener.current?.focus();
  }
  async function run(task: () => Promise<void>, matching = false) {
    if (lock.current) return;
    lock.current = true; setPending(true); setFailure(""); setMessage("");
    try { await task(); }
    catch (e) {
      const key = matching && e instanceof ApiError && e.status === 409 ? "calendar.matchConflict"
        : matching && e instanceof ApiError && [404, 422].includes(e.status) ? "calendar.matchInvalid"
        : e instanceof ApiError && e.detail === "Change exceeds weekly load guardrail" ? "planner.load"
        : e instanceof ApiError && e.status === 409 ? "calendar.changeConflict"
        : e instanceof ApiError && e.status === 422 ? "planner.invalid" : "common.error";
      setFailure(t(key));
    } finally { lock.current = false; setPending(false); }
  }
  function after(day: string, text: string) {
    close(); refresh(); setMessage(text);
    if (day < monday || day > sunday) navigate(day);
  }
  function insert(entries: Entry[], day: string) {
    void run(async () => {
      const payload = JSON.stringify(entries);
      if (lastRequest.current.payload !== payload)
        lastRequest.current = { payload, id: crypto.randomUUID() };
      const result = await apiRequest<{ snapshot_id: string }>(base + "/entries", {
        body: { request_id: lastRequest.current.id, entries },
      });
      lastRequest.current = { payload: "", id: "" };
      setUndo({ path: base + "/entries/" + result.snapshot_id + "/undo", body: {}, day });
      const [entry] = entries;
      after(day, entries.length === 1 && "name" in entry
        ? t("planner.addedOne", { name: entry.name, date: formatDay(day, { day: "numeric", month: "long" }) })
        : t("planner.inserted", { count: entries.length }));
    });
  }
  function entriesForTemplate(item: LibraryItem, date: string, channel: TemplateChannel): Entry[] {
    if (item.brickSessions && item.brickSessions.length > 0) {
      return item.brickSessions.map(leg => {
        const legChannel = targetChannelsForSport(leg.sport).includes(channel) ? channel : "auto";
        return {
          name: leg.title,
          sport: leg.sport,
          dsl: applyTemplateChannel(leg.dsl, leg.sport, legChannel),
          date,
        };
      });
    }
    return [{
      name: item.name,
      sport: item.sport,
      dsl: applyTemplateChannel(item.dsl, item.sport, channel),
      date,
    }];
  }
  function add(item: Template, date: string) {
    insert([{ name: item.name, sport: item.sport, dsl: item.dsl, date }], date);
  }
  function pickTemplate(item: LibraryItem, day: string, channel: TemplateChannel = templateChannel) {
    if (item.category && templateLoad(item) !== "base") {
      open({ kind: "confirmTemplate", item, day, channel }, day);
      return;
    }
    insert(entriesForTemplate(item, day, channel), day);
  }
  function move(session: ScheduledSession, from: string, day: string) {
    if (from === day) return;
    void run(async () => {
      const path = base + "/workouts/" + session.id;
      const result = await apiRequest<{ snapshot_id: string }>(path + "/apply", { body: { date: day, version: session.version } });
      setUndo({ path: path + "/undo", body: { snapshot_id: result.snapshot_id }, day: from });
      after(day, t("planner.moved"));
    });
  }
  function dragStart(e: React.DragEvent, value: Drag) {
    drag.current = value;
    e.dataTransfer.setData("text/plain", "eh-workout");
    e.dataTransfer.effectAllowed = "item" in value ? "copy" : "move";
  }
  function drop(e: React.DragEvent, day: string) {
    e.preventDefault();
    const source = drag.current;
    drag.current = null; setHover("");
    if (!source || !within(day) || pending) return;
    if ("item" in source) pickTemplate(source.item, day, "auto");
    else move(source.session, source.day, day);
  }
  const availableSports = [...new Set(items.map(item => item.sport))];
  const activeSport = availableSports.includes(templateSport) ? templateSport : "all";
  const sidebarStock = stock.filter(item => load === "all" || templateLoad(item) === load);
  const itemMatchesSport = (item: LibraryItem, sportCode: string) =>
    sportCode === "all" ||
    item.sport === sportCode ||
    Boolean(item.brickSessions?.some(leg => leg.sport === sportCode));
  const availableCategories = [...new Set(
    stock
      .filter(item => itemMatchesSport(item, activeSport))
      .map(item => item.category)
      .filter((c): c is string => !!c),
  )];
  const activeCategory = availableCategories.includes(templateCategory) ? templateCategory : "all";
  const filteredStock = sidebarStock.filter(item =>
    itemMatchesSport(item, activeSport)
    && (activeCategory === "all" || item.category === activeCategory),
  );
  const filteredPersonal = personal.filter(item =>
    (activeSport === "all" || item.sport === activeSport) && activeCategory === "all" && load === "all",
  );
  const activeChannelOptions: TemplateChannel[] = activeSport === "all"
    ? ["auto", "pace", "cp", "ftp", "css", "hr"]
    : targetChannelsForSport(activeSport);
  function templateButton(item: LibraryItem, day?: string) {
    const minutes = /^(\d+)m (Z[1-5])$/.exec(item.dsl);
    const description = item.durationSec
      ? duration(item.durationSec)
      : item.distanceM
        ? `${Math.round(item.distanceM)} ${t("planner.meters")}`
        : minutes ? minutes[1] + " " + t("unit.minute") + " · " + minutes[2] :
          item.id === "swim" ? t("planner.swimSet") : item.dsl;
    const effort = item.category && templateLoad(item);
    const sportLabel = item.brickSessions && item.brickSessions.length > 0
      ? [...new Set(item.brickSessions.map(leg => leg.sport))].map(s => t("sport." + s)).join(" + ")
      : t("sport." + item.sport);
    return <button key={item.id} type="button" className="wk-card" data-sport={item.sport}
      disabled={pending} draggable={!day && !!plan} onDragStart={e => dragStart(e, { item })}
      onDragEnd={() => { drag.current = null; setHover(""); }}
      onClick={() => day ? pickTemplate(item, day) : open({ kind: "add", item }, within(monday) ? monday : plan?.start)}>
      <strong>{item.name}</strong>
      <small>{sportLabel} · {description}</small>
      {item.summary && <small className="block line-clamp-2 !text-[var(--eh-ink-2)]">{item.summary}</small>}
      {effort && <small className="block">{t("effort." + effort)}</small>}
    </button>;
  }
  const panelTitle = !panel ? "" : panel.kind === "week" ? t("planner.copyWeek")
    : panel.kind === "garmin" ? panel.title
    : panel.kind === "coach" ? t("coach.title")
    : panel.kind === "quick" ? t("planner.quick")
    : panel.kind === "confirmTemplate" ? panel.item.name
    : (panel.kind === "library" || panel.kind === "custom") ? t("planner.addDay", { date: formatDay(panel.day, { day: "numeric", month: "long" }) })
    : panel.kind === "add" ? panel.item.name : panel.session.name ?? t("calendar.session");
  function matchEditor(session: ScheduledSession, date: string) {
    const { choice } = session;
    if (week.role !== "owner" || !choice || session.status === "skipped") return null;
    const day = week.days.find(d => d.date === date)!;
    const linked = day.matches?.find(m => m.workout_id === session.id);
    const selected = choice.mode === "manual" ? linked?.activity_id ?? "" : choice.mode;
    return <form className="my-3 grid gap-2" onSubmit={e => {
      e.preventDefault();
      const value = String(new FormData(e.currentTarget).get("link"));
      const mode = value === "auto" || value === "unlinked" ? value : "manual";
      void run(async () => {
        await apiRequest(base+"/workouts/"+session.id+"/match", { method: "PUT", body: {
          version: session.version, revision: choice.revision, mode,
          activity_id: mode === "manual" ? value : null,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        } });
        after(date, t("calendar.matchSaved"));
      }, true);
    }}>
      <label>{t("calendar.activityLink")}
        <select className={INPUT} name="link" required defaultValue={selected} disabled={pending}>
          {!selected && <option disabled value="">{t("calendar.matchMissing")}</option>}
          <option value="auto">{t("calendar.restoreAuto")}</option>
          <option value="unlinked">{t("calendar.unlink")}</option>
          {day.actual.filter(a => a.sport === choice.sport).map(a =>
            <option key={a.id} value={a.id}>{a.time} {a.name || t("sport."+session.sport)} · {duration(a.duration_sec)}</option>)}
        </select>
      </label>
      <button className={SECONDARY_BUTTON} disabled={pending}>{t("calendar.saveMatch")}</button>
    </form>;
  }
  function dayCards(day: Week["days"][number]) {
    const links = new Map(day.matches?.map(m => [m.workout_id, m]));
    const paired = new Set(day.matches?.map(m => m.activity_id));
    const normalize = (value: string) => value.toLowerCase()
      .replace(/ё/g, "е").replace(/[^a-zа-я0-9]+/g, " ").trim();
    const sportHints: Array<[string, RegExp]> = [
      ["swim", /плава|плав|бассейн|бас\.|swim|pool/i],
      ["bike", /вело|велик|езда|bike|ride|cycling/i],
      ["run", /бег|пробеж|run|jog/i],
      ["strength", /силов|офп|зал|gym|strength/i],
    ];
    const matchGarmin = (title: string, candidates: typeof day.actual) => {
      const normalized = normalize(title);
      if (!normalized) return undefined;
      const byName = candidates.find(a => {
        const name = normalize(a.name ?? "");
        return name.length >= 3 && (normalized.includes(name) || name.includes(normalized));
      });
      if (byName) return byName;
      const sport = sportHints.find(([, pattern]) => pattern.test(title))?.[0];
      const sameSport = sport ? candidates.filter(a => a.sport === sport) : [];
      if (sameSport.length === 1) return sameSport[0];
      const tokens = new Set(normalized.split(" ").filter(w =>
        w.length >= 3 && !["мин", "min", "час", "hour", "легк", "easy"].includes(w)));
      let best: typeof candidates[number] | undefined;
      let score = 0;
      for (const candidate of sameSport.length ? sameSport : candidates) {
        const candidateTokens = new Set(normalize(candidate.name ?? "").split(" "));
        const overlap = [...tokens].filter(token => candidateTokens.has(token)).length;
        if (overlap > score) {
          best = candidate;
          score = overlap;
        }
      }
      return score >= 2 ? best : undefined;
    };
    const actualCard = (a: typeof day.actual[number], matchedWithGarmin = false) => (
      <button key={a.id} type="button" className="wk-actual"
        onClick={() => open({ kind: "actual", session: a, day: day.date })}>
        <strong>{a.name || t("sport." + ({ run: "running", bike: "cycling", swim: "swimming" }[a.sport] ?? a.sport))}</strong>
        <small>{t(day.matches && !paired.has(a.id) && !matchedWithGarmin ? "calendar.unmatchedActivity" : "calendar.actual")} · {duration(a.duration_sec)}</small>
      </button>
    );
    const factFooter = (a: typeof day.actual[number], planTitle: string) => {
      const factTitle = a.name || t("sport." + ({ run: "running", bike: "cycling", swim: "swimming" }[a.sport] ?? a.sport));
      const sameTitle = factTitle.trim().toLowerCase() === planTitle.trim().toLowerCase();
      return (
        <button
          key={a.id}
          type="button"
          className="wk-match-fact"
          onClick={() => open({ kind: "actual", session: a, day: day.date })}
        >
          <span className="wk-match-check" aria-hidden="true">✓</span>
          <span className="wk-match-fact-text">
            <span>{sameTitle ? t("calendar.actual") : factTitle}</span>
            {" · "}
            <span>{duration(a.duration_sec)}</span>
          </span>
          {!sameTitle && <span className="sr-only"> {t("calendar.actual")}</span>}
        </button>
      );
    };
    const unmatchedActuals = day.actual.filter(a => !paired.has(a.id));
    const garminUsed = new Set<string>();
    const garminCards = showGarmin ? (day.garmin_events ?? []).map((title, index) => {
      const fact = matchGarmin(title, unmatchedActuals.filter(a => !garminUsed.has(a.id)));
      if (fact) garminUsed.add(fact.id);
      const card = <button type="button" className="wk-card"
        onClick={() => open({ kind: "garmin", title, day: day.date })}>
        <strong>{title}</strong><small>{t("garminFeed.source")}</small>
      </button>;
      return fact ? <div key={`garmin-${index}-${fact.id}`} className="wk-match" role="group"
        aria-label={`${t("garminFeed.source")} · ${t("calendar.actual")}`}>
        {card}{factFooter(fact, title)}
      </div> : <div key={`garmin-${index}`}>{card}</div>;
    }) : null;
    return <div>{day.planned.map(s => {
      const link = links.get(s.id);
      const label = t(link?.manual ? "calendar.manualMatch" : "calendar.autoMatch");
      const fact = day.actual.find(a => a.id === link?.activity_id);
      const planTitle = s.name || t("sport." + s.sport);
      const status = s.status === "skipped" ? "calendar.restDay"
        : fact ? "calendar.planned"
        : s.status === "completed" ? "calendar.markedDone"
        : day.matches && !fact ? "calendar.unmatchedPlan" : "calendar.planned";
      const contents = <><strong>{planTitle}</strong>
        <small>{t(status)} · {duration(s.duration_sec)}</small></>;
      const card = !writable ? <div className="wk-card" data-sport={s.sport}>{contents}</div>
        : <button className="wk-card" data-sport={s.sport} draggable={!pending && s.status === "planned"} disabled={pending}
          onDragStart={e => dragStart(e, { session: s, day: day.date })} onDragEnd={() => { drag.current = null; setHover(""); }}
          onClick={() => open({ kind: "session", session: s, day: day.date })}>{contents}</button>;
      return fact ? <div key={s.id} className="wk-match" role="group" aria-label={label}>
        {card}{factFooter(fact, planTitle)}
      </div> : <div key={s.id}>{card}</div>;
    })}
    {garminCards}
    {unmatchedActuals.filter(a => !garminUsed.has(a.id)).map(a => actualCard(a))}</div>;
  }

  async function exportWeekZip() {
    if (!plan || pending || !copyRows.length) return;
    setPending(true);
    setFailure("");
    try {
      const token = readSessionToken();
      const params = new URLSearchParams({
        date: monday,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        plan_id: plan.id,
        format: "fit",
        device: "garmin",
        acknowledge_warnings: "true",
        locale: i18n.language.startsWith("en") ? "en" : "ru",
      });
      if (week.role !== "owner") params.set("athlete_id", week.owner);
      const result = await fetch(`${API_PREFIX}/calendar/week/export?${params.toString()}`, {
        method: "POST",
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!result.ok) throw new Error("Export failed");
      const url = URL.createObjectURL(await result.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `week-${monday}-fit.zip`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setFailure(t("common.error"));
    } finally {
      setPending(false);
    }
  }

  async function sendWeekToWatch() {
    if (!plan || pending || !copyRows.length || week.role !== "owner") return;
    setPending(true);
    setFailure("");
    setMessage("");
    try {
      const params = new URLSearchParams({
        date: monday,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        plan_id: plan.id,
        acknowledge_warnings: "true",
        locale: i18n.language.startsWith("en") ? "en" : "ru",
      });
      const route = directGarmin ? "/calendar/week/garmin?" : "/calendar/week/intervals?";
      const result = await apiRequest<{ sent: number; skipped: number; failed: number }>(
        route + params.toString(),
        directGarmin ? { method: "POST" } : { body: {} },
      );
      setMessage(t("planner.sentWeekResult", result));
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 422) {
        setFailure(t("planner.intervalsNotConfigured"));
      } else {
        setFailure(t("common.error"));
      }
    } finally {
      setPending(false);
    }
  }

  return <>
    {message && <p role="status" className="wk-success">{message}</p>}
    {!panel && failure && <p role="alert">{failure}</p>}
    <div className="wk-meta"><div>
      {(sessions.length + garminCount > 0 || !recordings) && <small>{t("planner.count", { count: sessions.length + garminCount })}{!garminCount && sessions.length > 0 && sessions.every(s => s.session.duration_sec !== null) &&
        " · " + duration(sessions.reduce((n, s) => n + (s.session.duration_sec ?? 0), 0))}</small>}
      {recordings > 0 && <small>{t("planner.completedCount", { count: recordings })}</small>}</div>
      <div className="wk-actions">
        {writable && firstDate && <button type="button" className="journal-action" disabled={pending}
          onClick={() => open({ kind: "quick", day: firstDate })}>{t("planner.quick")}</button>}
        {writable && week.role === "owner" && plan && review && <button className={SECONDARY_BUTTON}
          disabled={pending} onClick={() => open({ kind: "coach" })}>{t("coach.title")}</button>}
        {writable && plan && <><button className={SECONDARY_BUTTON} aria-expanded={libraryOpen} onClick={() => setLibraryOpen(!libraryOpen)}>{t("planner.library")}</button>
        <button className={SECONDARY_BUTTON} disabled={!copyRows.length || pending} onClick={() => open({ kind: "week" })}>{t("planner.copyWeek")}</button>
        <button type="button" className={SECONDARY_BUTTON} disabled={!copyRows.length || pending} onClick={() => void exportWeekZip()}>{t("planner.exportWeekZip")}</button>
        {week.role === "owner" && <button type="button" className={SECONDARY_BUTTON} disabled={!copyRows.length || pending} onClick={() => void sendWeekToWatch()}>{t("planner.sendWeekWatch")}</button>}</>}
        {undo && <button className={SECONDARY_BUTTON} disabled={pending} onClick={() => void run(async () => {
          await apiRequest(undo.path, { body: undo.body }); setUndo(null); after(undo.day, t("planner.undone"));
        })}>{t("planner.undo")}</button>}
      </div></div>
    {writable && plan && !sessions.length && !garminCount && !recordings && week.days.some(d => within(d.date)) &&
      <p className="wk-hint">{t("planner.emptyWeek")}</p>}
    {!plan && <p className="wk-hint">{t(garminCount ? "garminFeed.localSeason" : "planner.noSeason")} {writable && week.role === "owner" && createSeason && <button className="underline" onClick={() => createSeason(week.days.some(d => d.date === today) ? today : monday)}>{t("calendar.createTitle")}</button>}</p>}
    <div className="wk-layout" data-library={!!plan && writable && libraryOpen}>
      {plan && writable && libraryOpen && <aside className="wk-library"><h4>{t("planner.library")}</h4>
        <LoadPicker value={load} onChange={setLoad} />
        <div>{sidebarStock.map(item => templateButton(item))}</div>
        {load === "all" && personal.length > 0 && <><h4>{t("planner.personal")}</h4><div>{personal.map(item => templateButton(item))}</div></>}{templatesFailed && <small>{t("planner.templatesError")}</small>}</aside>}
      <ol className="wk-days">{week.days.map(day => <li key={day.date} data-day={day.date} data-today={day.date === today} data-over={hover === day.date}
        onDragOver={e => { if (drag.current && within(day.date) && !pending) { e.preventDefault(); setHover(day.date); } }}
        onDragLeave={e => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setHover(""); }}
        onDrop={e => drop(e, day.date)}>
        <div className="wk-dayhead"><time dateTime={day.date}>{formatDay(day.date, { weekday: "short", day: "numeric" })}</time>
        {writable && (within(day.date) || (!plan && week.role === "owner")) &&
          <button type="button" disabled={pending} aria-label={t("planner.addDay", { date: day.date })}
            onClick={() => plan ? open({ kind: "library", day: day.date }) : createSeason?.(day.date)}>+</button>}</div>
        {dayCards(day)}
      </li>)}</ol>
    </div>
    {week.blocks.length > 0 && <details className="wk-hint"><summary>{plan?.name} · {t("planner.blocks")}</summary>{week.blocks.map(b => <p key={b.start+b.name}>{b.name} · {b.start} – {b.end}</p>)}</details>}
    {panel && <dialog ref={dialog} aria-label={panelTitle} className="wk-dialog"
      onCancel={e => { e.preventDefault(); if (!pending) close(); }}
      onClick={e => { if (e.target === e.currentTarget && !pending) close(); }}>
      <div className="wk-meta"><h3>{panelTitle}</h3><button disabled={pending} onClick={close} className={SECONDARY_BUTTON}>{t("common.close")}</button></div>
      {(panel.kind === "quick" || panel.kind === "custom" || panel.kind === "library") && (
        <div role="tablist" className="mb-3 flex flex-wrap gap-1.5 border-b border-[var(--eh-border)] pb-2">
          <button type="button" role="tab" aria-selected={panel.kind === "quick"} disabled={pending}
            className={panel.kind === "quick" ? "journal-action !w-auto !px-3 !py-1.5 text-sm" : SECONDARY_BUTTON + " !px-3 !py-1.5 text-sm"}
            onClick={() => open({ kind: "quick", day: panel.day })}>{t("planner.tabSimple")}</button>
          <button type="button" role="tab" aria-selected={panel.kind === "custom"} disabled={pending}
            className={panel.kind === "custom" ? "journal-action !w-auto !px-3 !py-1.5 text-sm" : SECONDARY_BUTTON + " !px-3 !py-1.5 text-sm"}
            onClick={() => {
              const s = draft.sport || sport || items[0]?.sport || "running";
              setDraft(curr => curr.dsl ? curr : { name: "", sport: s, dsl: initialWorkout(s) });
              open({ kind: "custom", day: panel.day });
            }}>{t("planner.tabBlocks")}</button>
          <button type="button" role="tab" aria-selected={panel.kind === "library"} disabled={pending}
            className={panel.kind === "library" ? "journal-action !w-auto !px-3 !py-1.5 text-sm" : SECONDARY_BUTTON + " !px-3 !py-1.5 text-sm"}
            onClick={() => open({ kind: "library", day: panel.day })}>{t("planner.tabTemplates")}</button>
        </div>
      )}
      {panel.kind === "quick" && <form className="quick-plan" onSubmit={e => {
        e.preventDefault();
        const dsl = buildQuickDsl(minutes);
        if (!pending && within(panel.day) && Number.isInteger(+minutes) && +minutes > 0 && dsl) {
          add({ sport, name: quickName.trim() || t("sport." + sport), dsl }, panel.day);
          setQuickName("");
        }
      }}>
        <label>{t("workout.name")}
          <input className={INPUT} type="text" maxLength={120} disabled={pending}
            placeholder={t("sport." + sport)}
            value={quickName} onChange={e => setQuickName(e.target.value)} />
        </label>
        <label>{t("planner.day")}
          <select className={INPUT} disabled={pending} value={panel.day} onChange={e => setPanel({ ...panel, day: e.target.value })}>
            {dates.map(d => <option key={d.date} value={d.date}>
              {formatDay(d.date, { weekday: "long", day: "numeric", month: "long" })}
            </option>)}
          </select>
        </label>
        <label>{t("workout.sport")}
          <select className={INPUT} disabled={pending} value={sport} onChange={e => {
            const nextSport = e.target.value;
            setSport(nextSport);
            if (!basisOptionsFor(nextSport).includes(targetBasis)) {
              setTargetBasis("powerZone");
              setTargetValue("");
              setRangeFrom("");
              setRangeTo("");
            }
          }}>
            {[...new Set(stock.map(s => s.sport))].map(s => <option value={s} key={s}>{t("sport." + s)}</option>)}
          </select>
        </label>
        <label>{t("planner.quickMinutes")}
          <input className={INPUT} type="number" inputMode="numeric" min="1" required disabled={pending}
            value={minutes} onChange={e => setMinutes(e.target.value)} />
        </label>
        <label>{t("planner.targetBasis")}
          <select className={INPUT} disabled={pending} value={targetBasis} onChange={e => {
            setTargetBasis(e.target.value as TargetBasis);
            setTargetValue("");
            setRangeFrom("");
            setRangeTo("");
          }}>
            {basisOptionsFor(sport).map(b => <option key={b} value={b}>{basisLabel(b)}</option>)}
          </select>
        </label>
        {isZoneBasis && <label>{t("planner.zone")}
          <select className={INPUT} disabled={pending} value={zone} onChange={e => setZone(e.target.value)}>
            {["Z1", "Z2", "Z3", "Z4", "Z5"].map(z => (
              <option key={z} value={z}>
                {targetBasis === "powerZone" && sport === "cycling"
                  ? `${t("planner." + z)} · ${z} (${zonePercents[z]} CP/FTP)`
                  : `${t("planner." + z)} · ${z}`}
              </option>
            ))}
          </select>
        </label>}
        {!isZoneBasis && !isRangeBasis && <label>{basisLabel(targetBasis)}
          <input className={INPUT} disabled={pending} required
            type={isPaceBasis ? "text" : "number"}
            inputMode={isPaceBasis ? "text" : "decimal"}
            min={isPaceBasis ? undefined : 1}
            step={isPaceBasis ? undefined : "any"}
            pattern={isPaceBasis ? "[0-9]+:[0-5][0-9]" : undefined}
            placeholder={targetBasis === "paceKm" ? "5:00" : targetBasis === "pace100m" ? "1:45" : targetBasis === "ftp" ? "75" : targetBasis === "watts" ? "180" : "145"}
            value={targetValue} onChange={e => setTargetValue(e.target.value)} />
        </label>}
        {isRangeBasis && <div className="grid grid-cols-2 gap-2">
          <label>{t("planner.rangeFrom")}
            <input className={INPUT} disabled={pending} required
              type={isPaceBasis ? "text" : "number"}
              inputMode={isPaceBasis ? "text" : "decimal"}
              min={isPaceBasis ? undefined : 1}
              step={isPaceBasis ? undefined : "any"}
              pattern={isPaceBasis ? "[0-9]+:[0-5][0-9]" : undefined}
              placeholder={targetBasis === "paceRangeKm" ? "4:30" : targetBasis === "paceRange100m" ? "1:40" : targetBasis === "wattsRange" ? "150" : "135"}
              value={rangeFrom} onChange={e => setRangeFrom(e.target.value)} />
          </label>
          <label>{t("planner.rangeTo")}
            <input className={INPUT} disabled={pending} required
              type={isPaceBasis ? "text" : "number"}
              inputMode={isPaceBasis ? "text" : "decimal"}
              min={isPaceBasis ? undefined : 1}
              step={isPaceBasis ? undefined : "any"}
              pattern={isPaceBasis ? "[0-9]+:[0-5][0-9]" : undefined}
              placeholder={targetBasis === "paceRangeKm" ? "4:50" : targetBasis === "paceRange100m" ? "1:50" : targetBasis === "wattsRange" ? "170" : "150"}
              value={rangeTo} onChange={e => setRangeTo(e.target.value)} />
          </label>
        </div>}
        <button className="journal-action" disabled={pending || !minutes || !basisReady}>{t("planner.toPlan")}</button>
      </form>}
      {panel.kind === "library" && <>
        <p className="wk-hint">{t("planner.presetHint")}</p>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          {availableSports.length > 1 && <label className="text-xs">{t("workout.sport")}
            <select className={INPUT} aria-label={t("workout.sport")} value={activeSport} onChange={e => {
              const nextSport = e.target.value;
              setTemplateSport(nextSport);
              setTemplateCategory("all");
              const nextChannels = nextSport === "all" ? ["auto", "pace", "cp", "ftp", "css", "hr"] : targetChannelsForSport(nextSport);
              if (!nextChannels.includes(templateChannel)) setTemplateChannel("auto");
            }}>
              <option value="all">{t("planner.allSports")}</option>
              {availableSports.map(s => <option key={s} value={s}>{t("sport." + s)}</option>)}
            </select>
          </label>}
          {availableCategories.length > 1 && <label className="text-xs">{t("planner.templateCategoryLabel")}
            <select className={INPUT} aria-label={t("planner.templateCategoryLabel")} value={activeCategory}
              onChange={e => setTemplateCategory(e.target.value)}>
              <option value="all">{t("templateCategory.all")}</option>
              {availableCategories.map(cat => <option key={cat} value={cat}>{t("templateCategory." + cat)}</option>)}
            </select>
          </label>}
          <label className="text-xs">{t("planner.targetChannelLabel")}
            <select className={INPUT} aria-label={t("planner.targetChannelLabel")} value={templateChannel}
              onChange={e => setTemplateChannel(e.target.value as TemplateChannel)}>
              {activeChannelOptions.map(ch => <option key={ch} value={ch}>
                {ch === "auto" && targetPrefs ? t("targetChannel.autoSaved") : t("targetChannel." + ch)}
              </option>)}
            </select>
          </label>
          <LoadPicker value={load} onChange={setLoad} />
        </div>
        {filteredStock.length === 0 && filteredPersonal.length === 0 ? (
          <div className="my-3 space-y-2 rounded-xl bg-[var(--eh-subtle)] p-3 text-xs">
            <p className="text-[var(--eh-ink-2)]">
              {t("planner.noTemplatesInFilter")}
            </p>
            <button type="button" className={SECONDARY_BUTTON} onClick={() => {
              setLoad("all"); setTemplateSport("all"); setTemplateCategory("all");
            }}>{t("methodology.resetFilters")}</button>
          </div>
        ) : (
          <div className="wk-choices">
            {filteredStock.map(item => templateButton(item, panel.day))}
            {filteredPersonal.map(item => templateButton(item, panel.day))}
          </div>
        )}
        <p className="mt-3 text-xs"><Link className="journal-link" to="/calendar?tool=thresholds" onClick={close}>
          {t("thresholds.openSettings")}
        </Link></p>
      </>}
      {panel.kind === "confirmTemplate" && <div className="space-y-3">
        <p className="text-sm text-[var(--eh-warn)]">
          {t("effort." + templateLoad(panel.item) + "Hint")}
        </p>
        {panel.item.summary && <p className="wk-hint">{panel.item.summary}</p>}
        {panel.item.brickSessions && panel.item.brickSessions.length > 0 ? (
          <div className="space-y-2">
            {panel.item.brickSessions.map((leg, idx) => {
              const legChannel = targetChannelsForSport(leg.sport).includes(panel.channel)
                ? panel.channel
                : "auto";
              return (
                <div key={idx} className="space-y-1">
                  <div className="text-xs font-medium text-[var(--eh-ink)]">
                    {leg.title} · {t("sport." + leg.sport)}
                  </div>
                  <p className="wk-dsl">{applyTemplateChannel(leg.dsl, leg.sport, legChannel)}</p>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="wk-dsl">{applyTemplateChannel(panel.item.dsl, panel.item.sport, panel.channel)}</p>
        )}
        <div className="wk-actions">
          <button type="button" disabled={pending} className={SECONDARY_BUTTON}
            onClick={() => open({ kind: "library", day: panel.day }, panel.day)}>
            {t("planner.chooseAnother")}
          </button>
          <button type="button" disabled={pending} className="wk-primary"
            onClick={() => insert(entriesForTemplate(panel.item, panel.day, panel.channel), panel.day)}>
            {t("planner.addAnyway")}
          </button>
        </div>
      </div>}
      {panel.kind === "custom" && <form onSubmit={e => { e.preventDefault(); if (draft.name.trim()) add(draft, panel.day); }}>
        <label>{t("workout.name")}<input className={INPUT} required maxLength={120} value={draft.name}
          onChange={e => setDraft({ ...draft, name: e.target.value })}/></label>
        <label>{t("workout.sport")}<select className={INPUT} value={draft.sport} onChange={e => {
            const sport = e.target.value;
            setDraft({ ...draft, sport, dsl: draft.dsl === initialWorkout(draft.sport) ? initialWorkout(sport) : draft.dsl });
          }}>
          {[...new Set(items.map(item => item.sport))].map(s => <option key={s} value={s}>{t("sport."+s)}</option>)}</select></label>
        <WorkoutBlocks sport={draft.sport} value={draft.dsl} update={dsl => setDraft({ ...draft, dsl })} disabled={pending}/>
        <button className="wk-primary" disabled={pending || !draft.name.trim() || !draft.dsl.trim()}>{t("planner.add")}</button>
      </form>}
      {panel.kind === "actual" && <>
        <p className="wk-hint">{formatDay(panel.day, { day: "numeric", month: "long" })} · {t("calendar.actual")} · {duration(panel.session.duration_sec)}</p>
        {week.role === "owner" && <Link className="journal-link" to={"/pro?activity=" + encodeURIComponent(panel.session.id)}>
          {t("planner.viewActual")}
        </Link>}
        <SessionFeedback path={"/activities/"+panel.session.id+"/feedback"} athlete={week.role === "owner"} />
      </>}
      {panel.kind === "session" && <>
        <p className="wk-hint">{formatDay(panel.day, { weekday: "long", day: "numeric", month: "long" })} · {duration(panel.session.duration_sec)}</p>
        <p className="wk-dsl">{panel.session.dsl}</p>
        {matchEditor(panel.session, panel.day)}
        {panel.session.status === "planned" && <><div className="wk-actions">{(["copy", "move", "edit"] as const).map(kind => <button key={kind} className={SECONDARY_BUTTON}
          onClick={() => open({ ...panel, kind }, kind === "copy" ? isoDayOffset(panel.day, 1) : panel.day)}>{t("planner."+kind)}</button>)}
          <button disabled={pending} className={SECONDARY_BUTTON} onClick={() => void run(async () => {
            const item = await apiRequest<LibraryItem>("/calendar/templates", { body: { name: panelTitle, sport: panel.session.sport, dsl: panel.session.dsl } });
            setCustom(rows => [...rows.filter(r => r.id !== item.id), item]); close(); setMessage(t("planner.saved"));
          })}>{t("planner.saveTemplate")}</button>
          <button className={SECONDARY_BUTTON} disabled={pending} onClick={() => open({ ...panel, kind: "remove" })}>{t("planner.removeSession")}</button></div>
        <WeekDeviceExport owner={week.role === "owner"} base={base+"/workouts/"+panel.session.id} version={panel.session.version}/></>}
        <SessionFeedback path={base+"/workouts/"+panel.session.id+"/feedback"} athlete={week.role === "owner"}/></>}
      {panel.kind === "remove" && <>
        <p>{t("planner.removeQuestion", { date: formatDay(panel.day, { day: "numeric", month: "long", year: "numeric" }) })}</p>
        <div className="wk-actions">
          <button disabled={pending} className={SECONDARY_BUTTON} onClick={() => open({ ...panel, kind: "session" })}>{t("planner.keepSession")}</button>
          <button disabled={pending} className="wk-primary" onClick={() => void run(async () => {
            const path = base + "/workouts/" + panel.session.id;
            const result = await apiRequest<{ snapshot_id: string }>(path + "?" + new URLSearchParams({ version: panel.session.version }), { method: "DELETE" });
            setUndo({ path: path + "/undo", body: { snapshot_id: result.snapshot_id }, day: panel.day });
            after(panel.day, t("planner.sessionRemoved"));
          })}>{t("planner.confirmRemove")}</button>
        </div></>}
      {panel.kind === "garmin" && <GarminPlanDetails day={panel.day} title={panel.title} />}
      {panel.kind === "edit" && <SessionChange sport={panel.session.sport} name={panelTitle} day={panel.day} dsl={panel.session.dsl} version={panel.session.version}
        base={base+"/workouts/"+panel.session.id} onChanged={refresh} onClose={close} />}
      {panel.kind === "coach" && review && <WeekCoach week={week} pending={pending} insert={insert}
        review={rows => { close(); review(rows); }} />}
      {panel.kind === "week" && <WeekCopy week={week} rows={copyRows} pending={pending} insert={insert} />}
      {["copy", "move", "add"].includes(panel.kind) && <form onSubmit={e => {
        e.preventDefault();
        if (panel.kind === "move") move(panel.session, panel.day, target);
        else if (panel.kind === "copy") insert([{ source: panel.session.id, version: panel.session.version, date: target }], target);
        else if (panel.kind === "add") {
          insert(entriesForTemplate(panel.item, target, templateChannel), target);
        }
      }}>
        {panel.kind === "add" && panel.item.summary && <p className="wk-hint">{panel.item.summary}</p>}
        {panel.kind === "add" && panel.item.brickSessions && panel.item.brickSessions.length > 0 && (
          <div className="mb-2 space-y-2">
            {panel.item.brickSessions.map((leg, idx) => {
              const legChannel = targetChannelsForSport(leg.sport).includes(templateChannel)
                ? templateChannel
                : "auto";
              return (
                <div key={idx} className="space-y-1">
                  <div className="text-xs text-[var(--eh-ink-2)]">
                    <strong className="text-[var(--eh-ink)]">{leg.title}</strong> · {t("sport." + leg.sport)}
                  </div>
                  <p className="wk-dsl">{applyTemplateChannel(leg.dsl, leg.sport, legChannel)}</p>
                </div>
              );
            })}
          </div>
        )}
        {panel.kind === "add" && panel.item.category && templateLoad(panel.item) !== "base" && (
          <p className="mb-2 text-xs text-[var(--eh-warn)]">
            {t("effort." + templateLoad(panel.item) + "Hint")}
          </p>
        )}
        <label>{t("calendar.sessionDate")}
          <input required type="date" className={INPUT} min={plan?.start} max={plan?.end} value={target}
            onChange={e => setTarget(e.target.value)} /></label>
        {panel.kind === "add" && <label className="mt-2 block">{t("planner.targetChannelLabel")}
          <select className={INPUT} value={templateChannel} onChange={e => setTemplateChannel(e.target.value as TemplateChannel)}>
            {targetChannelsForSport(panel.item.sport).map(ch => <option key={ch} value={ch}>
              {ch === "auto" && targetPrefs ? t("targetChannel.autoSaved") : t("targetChannel." + ch)}
            </option>)}
          </select>
        </label>}
        <button className="wk-primary" disabled={pending || !target || !within(target) || (panel.kind === "move" && panel.day === target)}>
          {panel.kind === "add" && panel.item.category && templateLoad(panel.item) !== "base"
            ? t("planner.addAnyway")
            : t("planner." + panel.kind)}</button></form>}
      {failure && <p role="alert">{failure}</p>}
    </dialog>}
  </>;
}
