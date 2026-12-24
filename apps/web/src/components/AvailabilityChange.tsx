import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ApiError, apiRequest, type AvailabilitySelection, type AvailabilityConfirmation,
  type AvailabilityPreview, type AvailabilityReceipt,
} from "../api";
import type { MorningSession } from "../morningCalendar";
import { INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";

type Decision = AvailabilityConfirmation | { request_id: string };
const base = "/calendar/availability/";
type Props = {
  owner: string; date: string; timezone: string;
  sessions: MorningSession[] | null; reload: () => Promise<boolean>;
};

function failure(error: unknown) {
  if (!(error instanceof ApiError)) return "common.error";
  if (error.status === 404 || error.status === 409) {
    const reason = String(error.detail);
    return ["outside_week", "outside_season", "unknown_duration", "session_locked", "stale_date"].includes(reason)
      ? "availability." + reason : "availability.conflict";
  }
  return "common.error";
}

export function AvailabilityChange({ owner, date, timezone, sessions, reload }: Props) {
  const { t } = useTranslation();
  const key = `availability:${owner}:${date}`;
  const [open, setOpen] = useState(false);
  const [receipt, setReceipt] = useState<AvailabilityReceipt>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<Decision | null>(() => {
    try { return JSON.parse(sessionStorage.getItem(key) || "null"); }
    catch { return null; }
  });
  const [checking, setChecking] = useState(!!pending);

  const accept = useCallback(async (result: AvailabilityReceipt, id: string) => {
    if (result.request_id !== id) throw Error();
    if (result.undone) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify({ request_id: id }));
    setError("");
    setReceipt(result);
    setOpen(false);
    setPending(null);
    setChecking(false);
    setBusy(true);
    if (!await reload()) setError("morning.scheduleUnknown");
    setBusy(false);
  }, [key, reload]);

  // Never replay a write on mount. Resolve interrupted requests by the athlete's original UUID.
  useEffect(() => {
    if (!checking || !pending) return;
    const abort = new AbortController();
    apiRequest<AvailabilityReceipt>(base + pending.request_id, { signal: abort.signal }).then(async result => {
      if (abort.signal.aborted) return;
      await accept(result, pending.request_id);
    }).catch(e => {
      if (abort.signal.aborted) return;
      setError(e instanceof ApiError && e.status === 404 ? "availability.notFound" : "availability.uncertain");
      setChecking(false);
    });
    return () => abort.abort();
  }, [checking, pending, accept]);

  async function commit(request: Decision) {
    const undo = !("confirmed" in request);
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      // Persist before sending so even navigation during a write leaves a recovery path.
      try { sessionStorage.setItem(key, JSON.stringify(request)); }
      catch { setError("availability.storage"); return; }
      const result = await apiRequest<AvailabilityReceipt>(base + (undo ? request.request_id + "/undo" : "apply"),
        undo ? { method: "POST" } : { body: request });
      await accept(result, request.request_id);
    } catch (e) {
      if (e instanceof ApiError && e.status < 500) {
        if (receipt && !receipt.undone) sessionStorage.setItem(key, JSON.stringify({ request_id: receipt.request_id }));
        else sessionStorage.removeItem(key);
        setPending(null);
        setError(failure(e));
      } else {
        setOpen(false);
        setPending(request);
        setChecking(true);
      }
    } finally { setBusy(false); }
  }

  const review = <button className={SECONDARY_BUTTON} disabled={busy} onClick={async () => {
    setBusy(true);
    if (await reload()) { setError(""); setOpen(false); }
    setBusy(false);
  }}>{t("availability.refresh")}</button>;

  if (checking) return <p role="status">{t("common.loading")}</p>;
  if (pending) return <div className="mt-3 grid justify-items-start gap-2">
    <p role="alert">{t(error)}</p>
    <button className={SECONDARY_BUTTON} disabled={busy} onClick={() => setChecking(true)}>{t("availability.check")}</button>
    {error === "availability.notFound" && "confirmed" in pending && <button className={SECONDARY_BUTTON} disabled={busy}
      onClick={() => void commit(pending)}>{t("availability.retry")}</button>}
  </div>;

  const choices = sessions?.filter(s => s.tomorrow !== undefined) ?? [];
  const versions = choices.flatMap(s => [s.id, s.version, ...s.tomorrow!.flatMap(w => [w.id, w.version])]);
  return <div className="mt-3 grid min-w-0 gap-2 text-sm [overflow-wrap:anywhere]">
    {receipt && !open && <div className="space-y-2">
      <p role="status">{t(receipt.undone ? "availability.undone" : "availability.applied")}</p>
      {!receipt.undone && <button className={SECONDARY_BUTTON + " min-h-11"} disabled={busy || !!error}
        onClick={() => void commit({ request_id: receipt.request_id })}>{t("availability.undo")}</button>}
    </div>}
    {error ? <div className="space-y-2"><p role="alert">{t(error)}</p>{review}</div>
      : open && choices.length > 0 ? <Editor key={versions.join(":")} {...{ date, timezone, choices, busy, review }}
        apply={request => void commit(request)} close={() => setOpen(false)} />
      : choices.length > 0 ? <button className={SECONDARY_BUTTON + " min-h-11 justify-self-start text-sm"}
        disabled={busy} onClick={() => setOpen(true)}>{t("availability.title")}</button>
      : sessions === null ? review
      : sessions.some(s => s.done === undefined) && <div>{t("morning.scheduleUnknown")} {review}</div>}
  </div>;
}

function Editor({ date, timezone, choices, busy, review, apply, close }: {
  date: string; timezone: string; choices: MorningSession[]; busy: boolean; review: React.ReactNode;
  apply: (request: AvailabilityConfirmation) => void; close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [first, setFirst] = useState(choices.length === 1 ? choices[0].id : "");
  const [second, setSecond] = useState("");
  const [minutes, setMinutes] = useState<number>();
  const [hour, setHour] = useState(false);
  const today = choices.find(s => s.id === first);
  const options = today?.tomorrow ?? [];
  const tomorrow = options.length === 1 ? options[0] : options.find(s => s.id === second);
  const selection: AvailabilitySelection | null = today && minutes != null && (!options.length || tomorrow) ? {
    date, timezone, plan_id: today.plan_id, today_id: first, tomorrow_id: tomorrow?.id ?? null,
    available_minutes: minutes, tomorrow_minutes: hour ? 60 : null,
  } : null;
  const duration = (sec?: number | null) => sec == null ? t("common.noData") :
    (sec / 60).toLocaleString(i18n.language) + " " + t("unit.minute");
  const select = (rows: typeof options | MorningSession[], label: string, value: string, update: (id: string) => void) =>
    rows.length > 1 && <label className="grid min-w-0 gap-1">{t(label)}
      <select className={INPUT + " min-w-0"} value={value} onChange={e => update(e.target.value)}>
        <option value="">{t("availability.choose")}</option>
        {rows.map((s, i) => <option key={s.id} value={s.id}>{i+1}. {s.name} · {duration(s.duration_sec)}</option>)}
      </select>
    </label>;

  return <fieldset disabled={busy} className="min-w-0 space-y-2 rounded-2xl border border-[var(--eh-blush-border)] bg-[var(--eh-blush)] p-4">
    <legend className="sr-only">{t("availability.title")}</legend>
    {select(choices, "availability.today", first, id => { setFirst(id); setSecond(""); setHour(false); })}
    {select(options, "availability.tomorrow", second, setSecond)}
    <fieldset>
      <legend className="font-semibold text-[var(--eh-ink)]">{t("availability.time")}</legend>
      <div className="mt-2 grid max-w-sm grid-cols-3 gap-1.5">
        {[0, 30, 60].map(n => <label key={n} className="flex min-h-11 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--eh-border)] bg-[var(--eh-bg)] text-[13px] has-checked:border-[var(--eh-salmon)] has-checked:font-semibold">
          <input type="radio" name="available" className="accent-[var(--eh-salmon)]" checked={minutes === n}
            onChange={() => setMinutes(n)} />{n ? duration(n * 60) : t("availability.rest")}
        </label>)}
      </div>
    </fieldset>
    <label className="flex min-h-11 cursor-pointer items-center gap-2">
      <input type="checkbox" className="size-4 accent-[var(--eh-salmon)]" checked={hour} onChange={e => setHour(e.target.checked)} />
      {t("availability.hour")}
    </label>
    {selection && today && <Preview key={JSON.stringify(selection)} version={today.version}
      {...{ selection, tomorrow, apply, review, duration }} />}
    <button className={SECONDARY_BUTTON + " min-h-11"} onClick={close}>{t("availability.leave")}</button>
  </fieldset>;
}

function Preview({ selection: initial, version, tomorrow, apply, review, duration }: {
  selection: AvailabilitySelection; version: string; tomorrow: NonNullable<MorningSession["tomorrow"]>[number] | undefined;
  apply: (request: AvailabilityConfirmation) => void; review: React.ReactNode;
  duration: (sec: number | null) => string;
}) {
  const { t, i18n } = useTranslation();
  // Editor keys this component by the entire selection, resetting confirmation on every change.
  const [selection] = useState(initial);
  const [preview, setPreview] = useState<AvailabilityPreview>();
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    apiRequest<AvailabilityPreview>(base + "preview", { body: selection, signal: abort.signal })
      .then(p => {
        if (abort.signal.aborted) return;
        if (p.days[0].version !== version || p.days[1].version !== (tomorrow?.version ?? null) ||
            (p.action === "replace" && p.days[0].source_id !== tomorrow?.id)) setError("availability.conflict");
        else setPreview(p);
      }).catch(e => { if (!abort.signal.aborted) setError(failure(e)); });
    return () => abort.abort();
  }, [selection, version, tomorrow?.id, tomorrow?.version]);
  if (error) return <div><p role="alert">{t(error)}</p>{review}</div>;
  if (!preview) return <p role="status">{t("common.loading")}</p>;
  const { action, reason, days, week, revision } = preview;
  const number = (n: number | null) => n == null ? t("common.noData") : n.toLocaleString(i18n.language);
  const omitted = days.find(d => d.before && !days.some(next => next.source_id === d.before?.id));
  const delta = week.delta_minutes;
  return <div className="space-y-2" aria-live="polite">
    <h4 className="text-base font-semibold">{t("availability." + action)}</h4>
    <p>{t("availability." + reason)}</p>
    <div className="grid gap-2 sm:grid-cols-2">
      {days.map(day => <div key={day.date} className="rounded-lg bg-[var(--eh-bg)] p-3">
        <time dateTime={day.date} className="font-medium">{new Date(day.date + "T12:00:00")
          .toLocaleDateString(i18n.language, { weekday: "short", day: "numeric", month: "long" })}</time>
        {(["before", "after"] as const).map(side => {
          const slot = day[side];
          return <p key={side} className={side === "before" ? "text-[var(--eh-ink-2)]" : "font-semibold text-[var(--eh-ink)]"}>
            {t("availability." + side)} · {!slot ? t("availability.noPair") : slot.status === "skipped"
              ? t("calendar.restDay") : slot.name + " · " + duration(slot.duration_sec)}
          </p>;
        })}
      </div>)}
    </div>
    {omitted && <p>{t("availability.omitted", { name: omitted.before?.name })}</p>}
    <div className="tabular-nums">
      <p>{t("availability.week")} · {number(week.before.minutes)} → {number(week.after.minutes)} {t("unit.minute")} ({delta < 0 ? "−" : ""}{number(Math.abs(delta))})</p>
      <p>{t("availability.intense")} · {number(week.before.intense)} → {number(week.after.intense)}</p>
    </div>
    {action === "replace" && <>
      <p className="whitespace-pre-line">{t("availability.sample")} · {tomorrow?.dsl}</p>
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
        {t("availability.confirm")}
      </label>
    </>}
    {action !== "keep" && <button className={PRIMARY_BUTTON + " min-h-11"} disabled={action === "replace" && !confirmed}
      onClick={() => apply({ ...selection, action, revision, confirmed: true, request_id: crypto.randomUUID() })}>
      {t("availability.apply")}
    </button>}
  </div>;
}
