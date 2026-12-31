import { useEffect, useState } from "react";
import { isDemoSession } from "../authSession";
import { GarminCalendarSettings } from "./GarminCalendarSettings";
import { GarminDirectSettings } from "./GarminDirectSettings";
import { Link } from "../router";
import { useTranslation } from "react-i18next";

import { ApiError, apiRequest } from "../api";
import { dailyDetails } from "../dailyMeasurements";
import { isoDayOffset, todayIso } from "../format";
import { INPUT, LABEL, MUTED, SECONDARY_BUTTON, SECTION_TITLE } from "../styles";

type Status = { ready: boolean; connected: boolean; personal: boolean; catalog_error: boolean; saved_key: boolean; can_save_key: boolean; extended: boolean; auto_sync: boolean };
const metrics = ["sleep_duration_minutes", "resting_heart_rate_bpm", "hrv_rmssd_ms", "hrv_sdnn_ms", "daytime_stress", ...dailyDetails];
const summaryFields = ["totalKilocalories", "activeKilocalories", "totalDistanceMeters", "floorsAscended",
  "moderateIntensityMinutes", "vigorousIntensityMinutes", "hydrationValueInML", "lowestSpo2",
  "bodyBatteryHighestValue", "bodyBatteryLowestValue"] as const;
type Counts = { created: number; updated: number; unchanged: number; skipped: number };


export function GarminPanel({ hasSession, connect, connecting, reloadActivities }: {
  hasSession: boolean; connect: () => void; connecting: boolean; reloadActivities: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status | null>(null);
  const [statusFailed, setStatusFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [key, setKey] = useState("");
  const [remember, setRemember] = useState(true);
  const [detailed, setDetailed] = useState(true);
  const [reports, setReports] = useState<Record<string, unknown>>({});
  const [newest, setNewest] = useState(todayIso);
  const [oldest, setOldest] = useState(() => isoDayOffset(todayIso(), -6));
  const [day, setDay] = useState(todayIso);
  const [showMeasurements, setShowMeasurements] = useState(false);
  const [measurements, setMeasurements] = useState<Record<string, number> | null>(null);
  const [readError, setReadError] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!hasSession) return;
    const abort = new AbortController();
    void apiRequest<Status>("/integrations/garmin/status", { signal: abort.signal })
      .then(data => { if (!abort.signal.aborted) setStatus(data); })
      .catch(() => { if (!abort.signal.aborted) setStatusFailed(true); });
    return () => abort.abort();
  }, [hasSession]);

  useEffect(() => {
    if (!hasSession || !showMeasurements || !day) return;
    const abort = new AbortController();
    setMeasurements(null);
    setReports({});
    setReadError(false);
    if (status?.personal && status.extended) {
      void apiRequest<Record<string, unknown>>("/integrations/garmin/reports?day=" + day, { signal: abort.signal })
        .then(data => { if (!abort.signal.aborted) setReports(data); })
        .catch(() => { if (!abort.signal.aborted) setReadError(true); });
    }
    void apiRequest<Record<string, number>>("/integrations/garmin/metrics?day=" + day, { signal: abort.signal })
      .then(data => { if (!abort.signal.aborted) setMeasurements(data); })
      .catch(() => { if (!abort.signal.aborted) setReadError(true); });
    return () => abort.abort();
  }, [hasSession, showMeasurements, day, revision, status?.personal, status?.extended]);

  async function importFiles() {
    setBusy(true); setFailed(false); setMessage("");
    const reports: string[] = [];
    for (const file of files) {
      const form = new FormData();
      form.append("file", file);
      try {
        const counts = await apiRequest<Counts>("/integrations/garmin/wellness-file", { form });
        reports.push(file.name + " · " + t("settings.wearablesResult", counts));
      } catch {
        reports.push(file.name + " · " + t("garmin.badFile"));
        setFailed(true);
      }
    }
    setMessage(reports.join("\n"));
    setRevision(n => n + 1); setBusy(false);
  }

  async function personalSync(onlyToday = false) {
    const end = onlyToday ? todayIso() : newest;
    const start = onlyToday ? end : oldest;
    setBusy(true); setFailed(false); setMessage("");
    let completed = 0;
    let useSaved = !!status?.saved_key && (onlyToday || !key.trim());
    const extended = !!status?.extended && (onlyToday || detailed);
    const totals = { created: 0, updated: 0, unchanged: 0, skipped: 0 };
    const workouts = { imported: 0, existing: 0, skipped: 0 };
    let sections = 0;
    let nights = 0;
    let missedHrv = false;
    const missing = new Set<string>();
    try {
      let chunkEnd = end;
      while (chunkEnd >= start) {
        const chunkStart = extended
          ? chunkEnd
          : isoDayOffset(chunkEnd, -29) > start
            ? isoDayOffset(chunkEnd, -29)
            : start;
        setMessage(t("garmin.progress", { date: chunkEnd, count: completed }));
        const save = !useSaved && !!status?.can_save_key && remember;
        const res = await apiRequest<Counts & {
          workouts: typeof workouts; hrv_unavailable: boolean; hrv_nights: number;
          report_count: number; unavailable: string[]; rate_limited: boolean;
        }>("/integrations/garmin/personal", {
          body: { oldest: chunkStart, newest: chunkEnd, extended,
            ...(useSaved ? {} : { api_key: key.trim(), remember_key: save }) },
        });
        if (save) {
          useSaved = true;
          setStatus(old => old && { ...old, saved_key: true });
          setKey("");
        }
        for (const k of Object.keys(totals) as (keyof Counts)[]) totals[k] += res[k];
        for (const k of Object.keys(workouts) as (keyof typeof workouts)[]) workouts[k] += res.workouts[k];
        nights += res.hrv_nights || 0;
        missedHrv ||= res.hrv_unavailable;
        sections += res.report_count || 0;
        for (const kind of res.unavailable || []) missing.add(kind);
        completed++;
        if (res.rate_limited) throw new ApiError(429, null);
        if (chunkStart <= start) break;
        chunkEnd = isoDayOffset(chunkStart, -1);
        if (import.meta.env.MODE !== "test") {
          await new Promise(resolve => setTimeout(resolve, 1200));
        }
      }
      const unavailable = [...missing].map(kind => t("garmin.kinds." + kind)).join(", ");
      setMessage((onlyToday ? t("garmin.updatedToday") + " " : "") + t("settings.wearablesResult", totals) + " " + t("settings.cloudWorkouts", workouts) + " " +
        (missedHrv ? t("garmin.hrvUnavailable") : t("garmin.hrvNights", { count: nights })) +
        (extended ? " " + t("garmin.sections", { count: sections }) : "") +
        (unavailable ? " " + t("garmin.missing", { kinds: unavailable }) : ""));
    } catch (error) {
      setFailed(true);
      const reason = error instanceof ApiError && error.status === 403 ? "garmin.keyRejected" :
        error instanceof ApiError && error.status === 429 ? "garmin.rateLimit" :
          error instanceof ApiError && error.status === 503 ? "garmin.unavailableError" : "garmin.syncError";
      setMessage(t(reason) + (extended ? " " + t("garmin.completed", { count: completed }) : ""));
    } finally {
      if (!onlyToday) setKey("");
      setBusy(false);
      if (completed) {
        setDay(end); setShowMeasurements(true); setRevision(n => n + 1);
        await reloadActivities();
      }
    }
  }

  async function updateProfile(action: "forget" | "schedule") {
    if (!status) return;
    setBusy(true); setMessage(""); setFailed(false);
    try {
      if (action === "forget") {
        await apiRequest("/integrations/garmin/key", { method: "DELETE" });
        setKey(""); setStatus({ ...status, saved_key: false, auto_sync: false });
      } else {
        const enabled = !status.auto_sync;
        await apiRequest("/integrations/garmin/schedule", {
          method: "PUT", body: { enabled, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" },
        });
        setStatus({ ...status, auto_sync: enabled });
      }
    } catch {
      setFailed(true); setMessage(t("common.error"));
    } finally { setBusy(false); }
  }

  const daily = reports.daily && typeof reports.daily === "object"
    ? reports.daily as Record<string, unknown> : {};
  const available = Boolean(status?.personal || status?.ready || status?.connected);
  const garminLinked = Boolean(status?.connected || (status?.personal && status?.saved_key));
  return <section id="garmin" className={`journal-garmin${available ? "" : " journal-garmin-quiet"}`}>
    <div className="settings-card-head">
      <div className="min-w-0">
        <h4 className={SECTION_TITLE}>{t("garmin.title")}</h4>
        {hasSession && (
          <p className={`mt-1 ${MUTED}`}>{t(statusFailed || status?.catalog_error ? "garmin.statusError" : !status ? "garmin.checking" :
            status.personal && status.saved_key ? "garmin.saved" : status.personal && !status.ready ? "garmin.personalAvailable" : status.connected ? "garmin.connected" : status.ready ? "garmin.ready" : "garmin.unavailable")}</p>
        )}
      </div>
      {hasSession && status ? (
        <span className={garminLinked ? "settings-pill settings-pill-ok" : "settings-pill"}>
          {garminLinked ? t("settings.cloudLinked") : t("settings.statusNotConnected")}
        </span>
      ) : null}
    </div>
    {hasSession && <>
      {status?.ready && !status.connected && <button className={SECONDARY_BUTTON} disabled={connecting} onClick={connect}>
        {t("settings.cloudAuthorize", { name: "Garmin" })}</button>}
      {status?.ready && status.connected && <a href="#wearables-sync" className="underline">{t("garmin.history")}</a>}
    </>}
    {status?.personal && status.saved_key && <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <button className="journal-action" disabled={busy} onClick={() => void personalSync(true)}>{t("garmin.refreshDay")}</button>
      <label className="inline-flex items-center gap-2 text-sm">
        <input type="checkbox" checked={status.auto_sync} disabled={busy}
          onChange={() => void updateProfile("schedule")} /> {t("garmin.autoSync")}
      </label>
      <Link to="/" className="journal-link">{t("garmin.today")}</Link>
      <p className="w-full text-sm text-[var(--eh-ink-2)]">{t("garmin.detailSync")}</p>
    </div>}
    {hasSession && status?.personal && !isDemoSession() && <GarminCalendarSettings canSave={status.can_save_key} />}
    {hasSession && !isDemoSession() && <GarminDirectSettings />}
    {hasSession && status?.personal && !status.saved_key && (
      <form className="mt-2 grid gap-3 rounded-xl bg-[var(--eh-subtle)] p-4" onSubmit={e => { e.preventDefault(); void personalSync(); }}>
        <p className="text-sm font-semibold text-[var(--eh-ink)]">{t("garmin.personal")}</p>
        <ol className="grid gap-2 text-sm text-[var(--eh-ink-2)]">
          <li className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--eh-blush)] text-xs font-semibold text-[var(--eh-salmon-deep)]">1</span>
            <span>{t("garmin.step1")}</span>
            <a className="font-semibold text-[var(--eh-salmon-deep)] underline underline-offset-4" href="https://connect.garmin.com/app/settings/personalApiToken" target="_blank" rel="noreferrer">{t("garmin.getKey")}</a>
          </li>
          <li className="flex items-start gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--eh-blush)] text-xs font-semibold text-[var(--eh-salmon-deep)]">2</span>
            <span>{t("garmin.step2")}</span>
          </li>
          <li className="flex items-start gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--eh-blush)] text-xs font-semibold text-[var(--eh-salmon-deep)]">3</span>
            <span>{t("garmin.step3")}</span>
          </li>
        </ol>
        <label className={LABEL}>{t(status.can_save_key ? "garmin.profileKey" : "garmin.key")}
          <input className={INPUT} required type="password" placeholder={t("garmin.keyPlaceholder")}
            autoComplete="off" value={key} onChange={e => setKey(e.target.value)} /></label>
        <div className="flex flex-wrap items-center gap-3">
          <button className="journal-action" disabled={busy || !key.trim()}>{t("garmin.readPersonal")}</button>
          <button className="text-sm font-semibold text-[var(--eh-salmon-deep)] underline underline-offset-4" type="button" disabled={busy}
            onClick={() => { const today = todayIso(); setOldest(isoDayOffset(today, -29)); setNewest(today); }}>
            {t("garmin.last30")}</button>
          <button className="text-sm font-semibold text-[var(--eh-salmon-deep)] underline underline-offset-4" type="button" disabled={busy}
            onClick={() => { const today = todayIso(); setOldest(isoDayOffset(today, -89)); setNewest(today); setDetailed(false); }}>
            {t("garmin.last90")}</button>
        </div>
        <div className="grid gap-2 border-t border-[var(--eh-border)] pt-2.5 text-xs text-[var(--eh-ink-2)]">
          {status.can_save_key && <label className="inline-flex items-center gap-2 text-sm text-[var(--eh-ink-2)]">
            <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /> {t("garmin.remember")}
          </label>}
          {status.extended && <label className="inline-flex items-center gap-2 text-sm text-[var(--eh-ink-2)]"><input type="checkbox" checked={detailed}
            onChange={e => setDetailed(e.target.checked)} /> {t("garmin.detailed")}</label>}
          <div className="flex flex-wrap gap-2">
            <label className={LABEL}>{t("settings.intervalsOldest")}<input className={INPUT} type="date" required value={oldest} max={newest} onChange={e => setOldest(e.target.value)} /></label>
            <label className={LABEL}>{t("settings.intervalsNewest")}<input className={INPUT} type="date" required min={oldest} max={oldest ? isoDayOffset(oldest, 89) : undefined} value={newest} onChange={e => setNewest(e.target.value)} /></label>
          </div>
        </div>
      </form>
    )}
    {message && <p className="whitespace-pre-line text-sm" role={failed ? "alert" : "status"}>{message}</p>}
    {hasSession && <details className="journal-fold">
      <summary>{t("garmin.options")}</summary>
    <div className="flex flex-wrap gap-3 text-sm">
      <a className="underline" href="#device-files">{t("garmin.activityFiles")}</a>
      <a className="underline" href="/calendar">{t("garmin.calendar")}</a>
    </div>
    <p className={MUTED}>{t("garmin.planHint")}</p>
    {hasSession && <>
      {status?.personal && status.saved_key && <div className="mt-3 rounded-xl bg-[var(--eh-subtle)] p-3.5">
        <p className="text-sm font-medium text-[var(--eh-ink)]">{t("garmin.personal")}</p>
        <form className="mt-2 grid gap-2" onSubmit={e => { e.preventDefault(); void personalSync(); }}>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <span>{t("garmin.saved")}</span>
            <button type="button" className="text-[var(--eh-error)] underline underline-offset-4" disabled={busy} onClick={() => void updateProfile("forget")}>{t("garmin.forget")}</button>
          </div>
          <label className={LABEL}>{t("garmin.replace")}<input className={INPUT} type="password"
            autoComplete="off" value={key} onChange={e => setKey(e.target.value)} /></label>
          <a className="text-sm underline" href="https://connect.garmin.com/app/settings/personalApiToken" target="_blank" rel="noreferrer">{t("garmin.getKey")}</a>
          {status.can_save_key && key.trim() && <label>
            <input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /> {t("garmin.remember")}
          </label>}
          {status.extended && <label><input type="checkbox" checked={detailed}
            onChange={e => setDetailed(e.target.checked)} /> {t("garmin.detailed")}</label>}
          <div className="flex flex-wrap gap-2">
            <label className={LABEL}>{t("settings.intervalsOldest")}<input className={INPUT} type="date" required value={oldest} max={newest} onChange={e => setOldest(e.target.value)} /></label>
            <label className={LABEL}>{t("settings.intervalsNewest")}<input className={INPUT} type="date" required min={oldest} max={oldest ? isoDayOffset(oldest, 89) : undefined} value={newest} onChange={e => setNewest(e.target.value)} /></label>
          </div>
          <div className="flex flex-wrap gap-3">
            <button className="justify-self-start text-sm underline" type="button" disabled={busy}
              onClick={() => { const today = todayIso(); setOldest(isoDayOffset(today, -29)); setNewest(today); }}>
              {t("garmin.last30")}</button>
            <button className="justify-self-start text-sm underline" type="button" disabled={busy}
              onClick={() => { const today = todayIso(); setOldest(isoDayOffset(today, -89)); setNewest(today); setDetailed(false); }}>
              {t("garmin.last90")}</button>
          </div>
          <button className={SECONDARY_BUTTON} disabled={busy || (!key.trim() && !status.saved_key)}>{t("garmin.readPersonal")}</button>
        </form>
      </div>}
      <details><summary>{t("garmin.importHealth")}</summary>
        <p className={MUTED}>{t("garmin.fileHint")}</p>
        <label className="my-2 block">{t("garmin.selectJson")}
          <input className={INPUT} type="file" multiple accept=".json" disabled={busy}
            onChange={e => setFiles(Array.from(e.target.files ?? []))} /></label>
        <button className={SECONDARY_BUTTON} disabled={busy || !files.length} onClick={() => void importFiles()}>{t("garmin.loadHealth")}</button>
      </details>
      <details open={showMeasurements} onToggle={e => setShowMeasurements(e.currentTarget.open)}>
        <summary>{t("garmin.measurements")}</summary>
        <label className={LABEL}>{t("garmin.day")}<input className={INPUT} type="date" value={day}
          required onChange={e => setDay(e.target.value)} /></label>
        {day && (readError ? <p role="alert">{t("common.error")}</p> : measurements && <>
          {metrics.some(m => measurements[m] != null) ? <dl className="mt-2 grid gap-1">
            {metrics.filter(m => measurements[m] != null).map(m =>
              <div key={m} className="flex justify-between gap-3"><dt>{t("garmin." + m)}</dt><dd>{measurements[m]}</dd></div>)}</dl>
            : <p className={MUTED}>{t("garmin.empty")}</p>}
          {Object.keys(reports).length > 0 && <details className="mt-3">
            <summary>{t("garmin.reports")}</summary>
            <dl className="my-2 grid gap-1">
              {summaryFields.filter(k => typeof daily[k] === "number" && Number(daily[k]) >= 0).map(k =>
                <div key={k} className="flex justify-between gap-3"><dt>{t("garmin.summary." + k)}</dt><dd>{String(daily[k])}</dd></div>)}
            </dl>
            <p className={MUTED}>{Object.keys(reports).map(kind => t("garmin.kinds." + kind)).join(", ")}</p>
            <button className={SECONDARY_BUTTON} onClick={() => {
              const url = URL.createObjectURL(new Blob([JSON.stringify(reports, null, 2)], { type: "application/json" }));
              const link = document.createElement("a");
              link.href = url; link.download = "garmin-" + day + ".json"; link.click();
              window.setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}>{t("garmin.download")}</button>
          </details>}
        </>)}
      </details>
    </>}
    </details>}
  </section>;
}
