import { useEffect, useId, useState } from "react";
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

const NICE_STEPS = [0.5, 1, 2, 2.5, 5, 10, 20, 50];

export function computeWeightYScale(low: number, high: number): {
  min: number;
  max: number;
  ticks: number[];
} {
  if (!Number.isFinite(low) || !Number.isFinite(high)) {
    return { min: 0, max: 100, ticks: [0, 25, 50, 75, 100] };
  }
  if (low === high) {
    const center = Math.round(low);
    const min = Math.max(0, center - 2);
    const max = min + 4;
    return { min, max, ticks: [min, min + 1, min + 2, min + 3, max] };
  }
  const rawSpan = high - low;
  const pad = Math.max(0.2, rawSpan * 0.08);
  const targetLow = Math.max(0, low - pad);
  const targetHigh = high + pad;
  const idealStep = (targetHigh - targetLow) / 4;
  let step = NICE_STEPS.find(s => s >= idealStep) ?? Math.ceil(idealStep / 10) * 10;
  const buildTicks = (s: number) => {
    const min = Math.max(0, Math.floor(targetLow / s) * s);
    const max = Math.max(min + s, Math.ceil(targetHigh / s) * s);
    const ticks: number[] = [];
    for (let v = min; v <= max + s * 0.01; v += s) {
      ticks.push(Math.round(v * 100) / 100);
    }
    return { min, max, ticks };
  };
  let result = buildTicks(step);
  if (result.ticks.length > 6) {
    step = NICE_STEPS.find(s => s > step) ?? step * 2;
    result = buildTicks(step);
  }
  return result;
}

function formatAxisDate(iso: string, locale: string, spanDays: number): string {
  const dt = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return iso;
  if (spanDays > 380) {
    return new Intl.DateTimeFormat(locale, { month: "short", year: "2-digit", timeZone: "UTC" })
      .format(dt)
      .replace(/\.$/, "");
  }
  if (spanDays > 180) {
    return new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" })
      .format(dt)
      .replace(/\.$/, "");
  }
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" })
    .format(dt)
    .replace(/\.$/, "");
}

function formatFullDate(iso: string, locale: string): string {
  const dt = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(dt);
}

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
  const gradientId = useId();
  const [activeDate, setActiveDate] = useState<string | null>(null);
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
  const fmt = (n: number, maxDigits = 2) =>
    n.toLocaleString(i18n.language, { maximumFractionDigits: maxDigits });
  const kg = (n: number) => fmt(n) + " " + t("weightLog.kg");
  const values = period.map(row => row.value);
  const low = values.length ? Math.min(...values) : 0;
  const high = values.length ? Math.max(...values) : 0;
  const delta = values.length > 1 ? values[values.length - 1] - values[0] : 0;

  const W = 360;
  const H = 176;
  const padL = 40;
  const padR = 14;
  const padT = 14;
  const padB = 26;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const startMs = Date.parse(start);
  const endMs = Date.parse(today);
  const spanMs = Math.max(86400000, endMs - startMs);
  const spanDays = Math.max(1, Math.round(spanMs / 86400000));
  const yScale = computeWeightYScale(low, high);
  const ySpan = Math.max(0.1, yScale.max - yScale.min);
  const xAt = (ms: number) => padL + ((ms - startMs) / spanMs) * plotW;
  const yAt = (val: number) => padT + ((yScale.max - val) / ySpan) * plotH;

  const points = period.map(row => ({
    x: xAt(Date.parse(row.effective_from)),
    y: yAt(row.value),
    row,
  }));

  const xTickCount = spanDays > 180 ? 5 : 4;
  const xTicks = Array.from({ length: xTickCount }, (_, idx) => {
    const ratio = idx / (xTickCount - 1);
    const ms = startMs + ratio * spanMs;
    const iso = new Date(ms).toISOString().slice(0, 10);
    return {
      x: padL + ratio * plotW,
      label: formatAxisDate(iso, i18n.language, spanDays),
      anchor: idx === 0 ? "start" : idx === xTickCount - 1 ? "end" : "middle",
    } as const;
  });

  const linePath = points
    .map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(" ");
  const areaPath =
    points.length > 1
      ? `${linePath} L${points[points.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} ` +
        `L${points[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
      : "";
  const activePoint = activeDate ? points.find(p => p.row.effective_from === activeDate) ?? null : null;
  const dotRadius = points.length > 20 ? 2.4 : 3.2;

  const meanLabel = days === 7
    ? t("weightLog.mean")
    : days
      ? t("weightLog.meanDays", { n: days })
      : t("weightLog.meanAll");

  return <div className="grid gap-2.5 border-t border-[var(--eh-border)] pt-3 text-sm">
    {periodMean !== null && <div>{meanLabel} <strong className="tabular-nums">{kg(periodMean)}</strong></div>}
    {days !== 7 && weekMean !== null && period.length > week.length && (
      <div className={MUTED}>{t("weightLog.mean")} <strong className="tabular-nums">{kg(weekMean)}</strong></div>
    )}
    <select className={INPUT} aria-label={t("weightLog.period")} value={days}
      onChange={event => { setActiveDate(null); setDays(Number(event.target.value)); }}>
      {[7, 30, 90, 365, 0].map(n => <option key={n} value={n}>
        {n ? t("weightLog.days", { n }) : t("weightLog.all")}
      </option>)}
    </select>
    <button type="button" className={SECONDARY_BUTTON} onClick={() => onSyncGarmin(syncDays)}>
      {t("weightLog.syncHistory", { n: syncDays })}
    </button>
    {period.length === 0 ? <p className={MUTED}>{t("weightLog.empty")}</p> : <>
      <div className="rounded-xl border border-[var(--eh-border)] bg-[var(--eh-bg)] px-2.5 pb-2 pt-2.5">
        <div className="mb-1 flex min-h-5 items-center justify-between gap-2 text-xs">
          {activePoint ? (
            <span className="inline-flex items-center gap-1.5 font-medium text-[var(--eh-ink)] tabular-nums">
              <span className="inline-block h-2 w-2 rounded-full bg-[var(--eh-salmon)]" aria-hidden="true" />
              <span>{formatFullDate(activePoint.row.effective_from, i18n.language)}</span>
              <span>·</span>
              <strong>{kg(activePoint.row.value)}</strong>
            </span>
          ) : (
            <span className={MUTED}>
              {period.length > 1
                ? `${formatAxisDate(start, i18n.language, spanDays)} – ${formatAxisDate(today, i18n.language, spanDays)}`
                : formatFullDate(period[0].effective_from, i18n.language)}
            </span>
          )}
          <span className={`${MUTED} tabular-nums`}>{t("weightLog.kg")}</span>
        </div>
        <svg
          role="img"
          aria-label={t("weightLog.chart")}
          viewBox={`0 0 ${W} ${H}`}
          className="block w-full select-none"
          onMouseLeave={() => setActiveDate(null)}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--eh-salmon)" stopOpacity="0.18" />
              <stop offset="100%" stopColor="var(--eh-salmon)" stopOpacity="0" />
            </linearGradient>
          </defs>

          {/* Horizontal Y-axis gridlines and tick labels */}
          {yScale.ticks.map((tick, idx) => {
            const y = yAt(tick);
            const isBase = idx === 0;
            return (
              <g key={tick} data-y-tick={tick}>
                <line
                  x1={padL}
                  y1={y}
                  x2={W - padR}
                  y2={y}
                  stroke="var(--eh-border)"
                  strokeWidth={isBase ? "1" : "0.75"}
                  strokeDasharray={isBase ? undefined : "2 3"}
                />
                <text
                  x={padL - 6}
                  y={y}
                  textAnchor="end"
                  dominantBaseline="middle"
                  fill="var(--eh-ink-3)"
                  fontSize="10"
                  className="tabular-nums"
                >
                  {fmt(tick, 1)}
                </text>
              </g>
            );
          })}

          {/* X-axis tick marks and formatted date labels */}
          {xTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={tick.x}
                y1={padT + plotH}
                x2={tick.x}
                y2={padT + plotH + 4}
                stroke="var(--eh-border)"
                strokeWidth="1"
              />
              <text
                x={tick.x}
                y={H - 6}
                textAnchor={tick.anchor}
                fill="var(--eh-ink-3)"
                fontSize="10"
              >
                {tick.label}
              </text>
            </g>
          ))}

          {/* Soft gradient area under the weight line */}
          {areaPath && <path d={areaPath} fill={`url(#${gradientId})`} />}

          {/* Dashed period average line */}
          {periodMean !== null && points.length > 1 && (
            <g data-avg-line="true">
              <line
                x1={padL}
                y1={yAt(periodMean)}
                x2={W - padR}
                y2={yAt(periodMean)}
                stroke="var(--eh-ink-3)"
                strokeWidth="1"
                strokeDasharray="4 4"
                strokeOpacity="0.65"
              />
              {points.length > 2 && (
                <text
                  x={W - padR - 2}
                  y={Math.max(padT + 9, yAt(periodMean) - 4)}
                  textAnchor="end"
                  fill="var(--eh-ink-3)"
                  fontSize="9.5"
                  className="tabular-nums"
                >
                  {t("weightLog.avgShort")} {fmt(periodMean, 1)}
                </text>
              )}
            </g>
          )}

          {/* Active point vertical guide */}
          {activePoint && (
            <line
              x1={activePoint.x}
              y1={padT}
              x2={activePoint.x}
              y2={padT + plotH}
              stroke="var(--eh-salmon)"
              strokeWidth="1"
              strokeDasharray="2 2"
              strokeOpacity="0.45"
            />
          )}

          {/* Main trend line */}
          {points.length > 1 && (
            <path
              d={linePath}
              fill="none"
              stroke="var(--eh-salmon)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {/* Data points with generous hover/tap hit targets */}
          {points.map(({ x, y, row }, idx) => {
            const isLast = idx === points.length - 1;
            const isActive = activePoint?.row.effective_from === row.effective_from;
            const r = isActive ? 4.6 : isLast ? 3.8 : dotRadius;
            return (
              <g key={row.effective_from}>
                <circle
                  cx={x}
                  cy={y}
                  r={r}
                  fill={isActive || isLast ? "var(--eh-salmon)" : "var(--eh-bg)"}
                  stroke={isActive || isLast ? "var(--eh-bg)" : "var(--eh-salmon)"}
                  strokeWidth={isActive || isLast ? "1.6" : "1.8"}
                />
                <circle
                  cx={x}
                  cy={y}
                  r="10"
                  fill="transparent"
                  className="cursor-pointer"
                  onMouseEnter={() => setActiveDate(row.effective_from)}
                  onClick={() => setActiveDate(row.effective_from)}
                >
                  <title>{row.effective_from} · {kg(row.value)}</title>
                </circle>
              </g>
            );
          })}
        </svg>
      </div>
      {period.length > 1 && <div className="grid grid-cols-2 gap-2 rounded-xl bg-[var(--eh-subtle)] px-3 py-2 text-xs">
        <div>
          <span className={MUTED}>{t("weightLog.delta")}</span>
          <div className="mt-0.5 text-sm font-semibold tabular-nums">
            {delta > 0 ? "+" : ""}{kg(delta)}
          </div>
        </div>
        <div>
          <span className={MUTED}>{t("weightLog.range")}</span>
          <div className="mt-0.5 text-sm font-semibold tabular-nums">
            {kg(low)} – {kg(high)}
          </div>
        </div>
      </div>}
      <div className="max-h-44 overflow-auto">
        {period.slice().reverse().map(row => <button type="button" key={row.effective_from}
          className="flex min-h-10 w-full items-center justify-between gap-2"
          onClick={() => edit(row)}>
          <span className="tabular-nums">{row.effective_from}</span>
          <strong className="tabular-nums">{kg(row.value)}</strong>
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
