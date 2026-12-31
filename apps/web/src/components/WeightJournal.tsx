import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, apiRequest, type ThresholdVersion } from "../api";
import { isoDayOffset, todayIso } from "../format";
import { INPUT, LABEL, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";

type Row = Pick<ThresholdVersion, "metric" | "value" | "effective_from" | "source">;
type Preview = { kg: number; day: string | null };
type SyncOut = {
  created: number;
  updated: number;
  unchanged: number;
  skipped: number;
  days: number;
  readings: number;
};
const byDate = (a: Row, b: Row) => a.effective_from.localeCompare(b.effective_from);

function WeightHistory({
  rows,
  days,
  setDays,
  edit,
  onSyncGarmin,
}: {
  rows: Row[];
  days: number;
  setDays: (n: number) => void;
  edit: (row: Row) => void;
  onSyncGarmin: (syncDays: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const today = todayIso();
  const start = days ? isoDayOffset(today, 1 - days) : rows[0].effective_from;
  const period = rows.filter(row => row.effective_from >= start);
  const week = rows.filter(row => row.effective_from >= isoDayOffset(today, -6));
  const periodMean = period.length
    ? period.reduce((sum, row) => sum + row.value, 0) / period.length
    : null;
  const weekMean = week.length
    ? week.reduce((sum, row) => sum + row.value, 0) / week.length
    : null;
  const syncDays = days || 365;
  const fmt = (n: number) => n.toLocaleString(i18n.language, { maximumFractionDigits: 2 });
  const kg = (n: number) => fmt(n) + " " + t("weightLog.kg");
  const values = period.map(row => row.value);
  const low = Math.min(...values), high = Math.max(...values);
  const delta = values[values.length - 1] - values[0];
  const span = Math.max(86400000, Date.parse(today) - Date.parse(start));
  const points = period.map(row => ({
    x: 6 + 288 * (Date.parse(row.effective_from) - Date.parse(start)) / span,
    y: 48 - 76 * (row.value - (low + high) / 2) / Math.max(1, high - low),
    row,
  }));
  const meanLabel = days === 7
    ? t("weightLog.mean")
    : days
      ? t("weightLog.meanDays", { n: days })
      : t("weightLog.meanAll");

  return <div className="grid gap-2 border-t border-[var(--eh-border)] pt-3 text-sm">
    {periodMean !== null && <div>{meanLabel} <strong>{kg(periodMean)}</strong></div>}
    {days !== 7 && weekMean !== null && period.length > week.length && (
      <div className={MUTED}>{t("weightLog.mean")} <strong>{kg(weekMean)}</strong></div>
    )}
    <select className={INPUT} aria-label={t("weightLog.period")} value={days}
      onChange={event => setDays(Number(event.target.value))}>
      {[7, 30, 90, 365, 0].map(n => <option key={n} value={n}>
        {n ? t("weightLog.days", { n }) : t("weightLog.all")}
      </option>)}
    </select>
    <button type="button" className={SECONDARY_BUTTON} onClick={() => onSyncGarmin(syncDays)}>
      {t("weightLog.syncHistory", { n: syncDays })}
    </button>
    {period.length === 0 ? <p className={MUTED}>{t("weightLog.empty")}</p> : <>
      <svg role="img" aria-label={t("weightLog.chart")} viewBox="0 0 300 96" className="w-full">
        {[10, 48, 86].map(y => <path key={y} d={`M6 ${y}H294`} stroke="var(--eh-border)" />)}
        <polyline fill="none" stroke="var(--eh-salmon)" strokeWidth="2"
          points={points.map(p => p.x + "," + p.y).join(" ")} />
        {points.map(({ x, y, row }) => <circle key={row.effective_from} cx={x} cy={y}
          r="3" fill="currentColor"><title>{row.effective_from} · {kg(row.value)}</title></circle>)}
      </svg>
      <div className={"flex justify-between " + MUTED}><span>{start}</span><span>{today}</span></div>
      {period.length > 1 && <div>
        {t("weightLog.delta")} <strong>{delta > 0 ? "+" : ""}{kg(delta)}</strong>
        <p className={MUTED}>{t("weightLog.range")} {kg(low)} – {kg(high)}</p>
      </div>}
      <div className="max-h-44 overflow-auto">
        {period.slice().reverse().map(row => <button type="button" key={row.effective_from}
          className="flex min-h-10 w-full items-center justify-between gap-2"
          onClick={() => edit(row)}>
          <span>{row.effective_from}</span><strong>{kg(row.value)}</strong>
          <span className={MUTED}>{t("weightLog.edit")}</span>
        </button>)}
      </div>
    </>}
  </div>;
}

export function WeightJournal({ revision = 0 }: { revision?: number }) {
  const { t, i18n } = useTranslation();
  const today = todayIso();
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<Row[]>([]);
  const [days, setDays] = useState(30);
  const [day, setDay] = useState(today);
  const [value, setValue] = useState("");
  const [file, setFile] = useState<File>();
  const [choices, setChoices] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const weights = rows.filter(row => row.metric === "weight_kg" && row.effective_from <= today);
  const latest = weights.at(-1);
  const ftp = rows.filter(row => row.metric === "ftp_watts" && row.effective_from <= today).at(-1);
  const existing = weights.find(row => row.effective_from === day);
  const number = Number(value.replace(",", "."));
  const valid = /^\d+([.,]\d{1,3})?$/.test(value) && number >= 1 && number <= 700;
  const fmt = (n: number) => n.toLocaleString(i18n.language, { maximumFractionDigits: 3 });

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<{ thresholds: Row[] }>("/thresholds", { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        setRows(result.thresholds.slice().sort(byDate));
        setLoaded(true);
        setNotice("");
      }).catch(() => {
        if (!controller.signal.aborted) setNotice(t("common.error"));
      });
    return () => controller.abort();
  }, [attempt, revision, t]);

  function draft(date: string, kg?: number) {
    setDay(date);
    setValue(kg === undefined ? "" : String(kg));
    setChoices([]);
    setNotice("");
  }

  async function preview(image?: File) {
    setBusy(true);
    draft(day);
    try {
      if (image) {
        const form = new FormData();
        form.append("image", image);
        const result = await apiRequest<Preview | null>("/ai/coach/weight-preview", { form });
        if (!result) return setNotice(t("weightLog.unreadable"));
        draft(result.day && result.day <= today ? result.day : day, Math.round(result.kg * 1000) / 1000);
      } else {
        const result = await apiRequest<{ weights: number[] }>("/integrations/garmin/weight?day=" + day);
        if (!result.weights.length) return setNotice(t("weightLog.noGarmin"));
        if (result.weights.length > 1) {
          setChoices(result.weights);
          return setNotice(t("weightLog.choose"));
        }
        draft(day, result.weights[0]);
      }
      setNotice(t("weightLog.review"));
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        setNotice(t(image ? "weightLog.limit" : "weightLog.garminRateLimit"));
      } else {
        setNotice(t(image ? "weightLog.aiError" : "weightLog.garminError"));
      }
    } finally { setBusy(false); }
  }

  async function syncHistory(syncDays: number) {
    if (!loaded || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const result = await apiRequest<SyncOut>("/integrations/garmin/weight/sync", {
        body: { days: syncDays, newest: today },
      });
      const fresh = await apiRequest<{ thresholds: Row[] }>("/thresholds");
      setRows(fresh.thresholds.slice().sort(byDate));
      if (result.created > 0 || result.updated > 0) {
        setNotice(t("weightLog.syncDone", { created: result.created, updated: result.updated }));
      } else if (result.readings > 0) {
        setNotice(t("weightLog.syncUpToDate", { days: result.days }));
      } else {
        setNotice(t("weightLog.syncEmpty", { days: result.days }));
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 429) {
        setNotice(t("weightLog.garminRateLimit"));
      } else {
        setNotice(t("weightLog.garminError"));
      }
    } finally { setBusy(false); }
  }

  async function save() {
    if (!loaded || !valid || !day || day > today || busy) return;
    setBusy(true);
    try {
      const row = await apiRequest<Row>("/thresholds", { body: {
        metric: "weight_kg", effective_from: day, value: number, source: "manual",
        recalculate_future: false, upsert: Boolean(existing),
      } });
      setRows(prev => [...prev.filter(item => item.metric !== row.metric ||
        item.effective_from !== row.effective_from), row].sort(byDate));
      draft(today);
      setNotice(t("common.saved"));
    } catch { setNotice(t("common.error")); }
    finally { setBusy(false); }
  }

  return <section className="today-card min-w-0">
    <button type="button" className="flex w-full items-center justify-between gap-2 text-sm font-medium"
      aria-expanded={open} onClick={() => { setFile(undefined); setOpen(!open); }}>
        <span className="today-section-kicker">{t("weightLog.title")}</span>
        {latest && <span className="ml-auto font-semibold tabular-nums">{fmt(latest.value)} {t("weightLog.kg")}</span>}
        <span aria-hidden="true" className="text-[var(--eh-ink-3)]">{open ? "−" : "+"}</span>
    </button>
    {open && <>
      {latest && <p className={MUTED}>{latest.effective_from}
        {latest.source === "garmin" && <> · {t("weightLog.garminSource")}</>}
        {latest.source === "intervals_icu" && <> · {t("weightLog.intervalsSource")}</>}
        {ftp && <> · {t("weightLog.ftp")} {(ftp.value / latest.value).toLocaleString(i18n.language,
          { maximumFractionDigits: 2 })} {t("weightLog.wkg")}</>}
      </p>}
      {!loaded && notice && <button className={SECONDARY_BUTTON}
        onClick={() => setAttempt(n => n + 1)}>{t("morning.refresh")}</button>}
      <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <fieldset disabled={busy || !loaded} className="mt-3 grid min-w-0 grid-cols-1 gap-3">
          <label className={LABEL}>{t("weightLog.day")}
            <input className={INPUT} type="date" required max={today} value={day}
              onChange={event => draft(event.target.value)} />
          </label>
          <button type="button" className={SECONDARY_BUTTON} disabled={!day || day > today}
            onClick={() => void preview()}>{t("weightLog.garmin")}</button>
          {!latest && <button type="button" className={SECONDARY_BUTTON}
            onClick={() => void syncHistory(90)}>{t("weightLog.syncHistory", { n: 90 })}</button>}
          {choices.length > 0 && <div className="flex flex-wrap gap-2">
            {choices.map((kg, i) => <button key={i} type="button" className={SECONDARY_BUTTON}
              onClick={() => draft(day, kg)}>{fmt(kg)} {t("weightLog.kg")}</button>)}
          </div>}
          <details className="min-w-0">
            <summary className="cursor-pointer text-sm">{t("weightLog.photo")}</summary>
            <p className={MUTED}>{t("weightLog.privacy")}</p>
            <input type="file" className="my-2 block w-full text-xs" accept="image/png,image/jpeg,image/webp"
              aria-label={t("weightLog.photo")} onChange={event => setFile(event.target.files?.[0])} />
            {file && file.size > 10485760 ? <p>{t("weightLog.large")}</p> :
              <button type="button" disabled={!file} className={SECONDARY_BUTTON}
                onClick={() => void preview(file)}>{t("weightLog.recognize")}</button>}
          </details>
          <label className={LABEL}>{t("weightLog.value")}
            <input required className={INPUT} inputMode="decimal" value={value}
              onChange={event => { setValue(event.target.value); setNotice(""); }} />
          </label>
          {value && !valid && <p className={MUTED}>{t("weightLog.invalid")}</p>}
          {existing && <p className={MUTED}>{t("weightLog.current", { kg: fmt(existing.value) })}</p>}
          <button type="submit" disabled={!valid || !day || day > today || existing?.value === number}
            className={PRIMARY_BUTTON}>{t(existing ? "weightLog.replace" : "weightLog.save")}</button>
          <p role="status" className={MUTED}>{busy ? t("weightLog.wait") : notice}</p>
          {latest && <WeightHistory rows={weights} days={days} setDays={setDays}
            edit={row => draft(row.effective_from, row.value)}
            onSyncGarmin={syncDays => void syncHistory(syncDays)} />}
        </fieldset>
      </form>
    </>}
  </section>;
}
