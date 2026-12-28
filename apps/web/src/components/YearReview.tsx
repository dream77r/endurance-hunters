import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../api";
import { Link } from "../router";
import { CARD, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";
import { milestones, recap, records, type Fact } from "../year";
import { AwardShare } from "./AwardShare";
import { patchUrl, type Scene } from "./awardArt";
import { DeviceConnectGuide } from "./DeviceConnectGuide";
import { drawYear, type YearPoster } from "./yearArt";

const LazyVideoRecapModal = lazy(() => import("./VideoRecapModal"));

export function YearReview() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return <section className="my-3 overflow-hidden rounded-2xl border border-[var(--eh-border)]">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
      className="flex w-full items-center justify-between gap-4 bg-linear-to-r from-[#171833] via-[#472755] to-[#ae3b43] px-5 py-4 text-left text-white">
      <span><strong className="text-lg">{t("year.open")}</strong>
        <span className="block text-xs text-orange-100">{t("year.sub")}</span></span>
      <span aria-hidden="true" className="text-2xl">{open ? "−" : "↗"}</span>
    </button>
    {open && <History />}
  </section>;
}

function History() {
  const { t } = useTranslation();
  const [rows, setRows] = useState<Fact[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    apiRequest<Fact[]>("/activities/summary/history?timezone=" + encodeURIComponent(zone),
      { signal: controller.signal }).then(setRows).catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, []);
  if (failed) return <p className="p-4" role="alert">{t("common.error")}</p>;
  if (!rows) return <p className="p-4" role="status">{t("common.loading")}</p>;
  return <div className="grid gap-4 p-3">
    {rows.length ? <Review rows={rows} /> : <>
      <p>{t("year.empty")}</p>
      <DeviceConnectGuide />
    </>}
    <div className="flex flex-wrap items-center gap-3 text-sm">{t("year.import")}
      <Link className="journal-link" to="/settings#intervals">Intervals.icu</Link>
      <Link className="journal-link" to="/settings#garmin">Garmin</Link>
      <Link className="journal-link" to="/settings#device-files">{t("videoRecap.connect.filesLink")}</Link>
    </div>
  </div>;
}

function Art({ poster }: { poster: YearPoster }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    drawYear(canvas, poster, "4x5");
    void document.fonts?.ready.then(() => { if (canvas === ref.current) drawYear(canvas, poster, "4x5"); });
  }, [poster]);
  return <canvas ref={ref} role="img" aria-label={poster.legend + " · " +
    poster.months.map((n, i) => poster.labels[i] + " " + n).join(", ")}
    className="mx-auto w-full max-w-[390px] rounded-xl"/>;
}

function Review({ rows }: { rows: Fact[] }) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [year, setYear] = useState(Number(rows.at(-1)!.day.slice(0, 4)));
  const [ring, setRing] = useState(false);
  const [night, setNight] = useState(false);
  const [safe, setSafe] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);
  const allowed = rows.filter(r => r.share);
  const report = recap(safe ? allowed : rows, year);
  const visible = recap(allowed, year).count;
  const canShare = visible === report.count;
  const number = (n: number, digits = 1) => n.toLocaleString(lang, { maximumFractionDigits: digits });
  const km = (m: number) => number(m / 1000, 4) + " " + t("unit.km");
  const months = Array.from({ length: 12 }, (_, i) =>
    new Date(year, i, 1).toLocaleString(lang, { month: "short" }).replace(".", "").slice(0, 3));
  const { count, days, meters, seconds } = report;
  const poster: YearPoster = {
    rays: ring ? report.daily : undefined,
    year, night, title: t("year.title"), legend: t(ring ? "year.rays" : "year.legend"), labels: months, months: report.months,
    note: report.partial ? t("year.partial") : "",
    metrics: [
      [String(count), t("year.sessions")],
      meters ? [number(meters / 1000, 2), t("unit.km")] : [String(days), t("year.days")],
      seconds ? [number(seconds / 3600, 2), t("year.hours")] :
        meters ? [String(days), t("year.days")] : [String(report.months.filter(Boolean).length), t("year.months")],
    ],
  };
  const list = milestones(rows);
  const permitted = new Set(milestones(allowed).filter(a => a.value != null && a.value >= a.target).map(a => a.id));
  const earned = list.filter(a => a.value != null && a.value >= a.target).length;
  const peak = Math.max(...report.months);
  const peakMonth = new Date(year, report.months.indexOf(peak), 1).toLocaleString(lang, { month: "long" });
  const bests = records(rows).filter(item => item.best);
  const scenes: Record<string, Scene> = {
    run: "run", bike: "ride", swim: "swim", weeks: "week", sessions: "finish",
    days: "week", special: "finish", totalRun: "run", totalBike: "ride", totalSwim: "swim",
  };
  return <>
    <div className="grid items-center gap-5 md:grid-cols-2">
      <Art poster={poster} />
      <div className="grid min-w-0 gap-4">
        <select className={SECONDARY_BUTTON} aria-label={t("year.choose")} value={year}
          onChange={e => { setYear(Number(e.target.value)); setSafe(false); }}>
          {[...new Set(rows.map(r => r.day.slice(0, 4)))].reverse().map(y => <option key={y}>{y}</option>)}
        </select>
        <h3>{t("year.active", { days })}</h3>
        <p>{t("year.peak", { month: peakMonth, peak })}</p>
        <dl className="grid gap-1 text-sm">
          {poster.metrics.map(([v, name]) => <div key={name} className="flex justify-between gap-2">
            <dt>{name}</dt><dd className="font-semibold">{v}</dd>
          </div>)}
        </dl>
        <div className="flex flex-wrap gap-2">
          {[false, true].map(mode => <button key={String(mode)} aria-pressed={ring === mode}
            className={mode === ring ? PRIMARY_BUTTON : SECONDARY_BUTTON} onClick={() => setRing(mode)}>
            {t(mode ? "year.ring" : "year.mountains")}</button>)}
        </div>
        <div className="flex flex-wrap gap-2">
          {[false, true].map(mode => <button key={String(mode)} aria-pressed={night === mode}
            className={mode === night ? PRIMARY_BUTTON : SECONDARY_BUTTON} onClick={() => setNight(mode)}>
            {t(mode ? "year.night" : "year.sun")}</button>)}
        </div>
        {(!canShare || safe) && <p className="text-sm">{t("year.private")} {visible > 0 &&
          <button className="journal-link" onClick={() => setSafe(!safe)}>{t(safe ? "year.all" : "year.safe")}</button>}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <AwardShare localOnly={!canShare} key={year + String(canShare)} year={poster} scene="finish" title={t("year.title") + " " + year}
            headline={String(year)} caption={poster.title} />
          <button type="button" className={PRIMARY_BUTTON} onClick={() => setVideoOpen(true)}>
            {t("videoRecap.openButton")}
          </button>
        </div>
        {videoOpen && (
          <Suspense fallback={<p className="text-xs" role="status">{t("common.loading")}</p>}>
            <LazyVideoRecapModal
              rows={rows}
              initialYear={year}
              initialNight={night}
              initialSafe={safe}
              close={() => setVideoOpen(false)}
            />
          </Suspense>
        )}
      </div>
    </div>
    <section className={CARD}>
      {bests.length > 0 && <h3>{t("year.best")}</h3>}
      {bests.map(({ sport, best, previous }) => best?.meters ?
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 text-sm" key={sport}>
          <div>{t("year." + sport)} · <strong>{km(best.meters)}</strong>
            {previous && <span> (+{km(best.meters - previous)})</span>}
            <time className="block text-xs text-[var(--eh-ink-2)]" dateTime={best.day}>
              {new Date(best.day).toLocaleDateString(lang, { timeZone: "UTC", dateStyle: "long" })}
            </time>
          </div>
          {best.share && <AwardShare title={t("year." + sport)} scene={scenes[sport]}
            headline={km(best.meters)} caption={t("year.record", { sport: t("year." + sport) })}/>}</div> : null)}
      <h3 className="mt-4">{t("year.collection")} · {earned} / {list.length}</h3>
      {Object.keys(scenes).map(kind => {
        const items = list.filter(a => a.kind === kind);
        const unlocked = items.filter(a => a.value != null && a.value >= a.target).length;
        const total = kind.startsWith("total");
        const distance = total || ["run","bike","swim"].includes(kind);
        const special = kind === "special";
        const format = (v: number) => distance ? km(v) : String(v);
        return <details className="mt-3 border-t border-[var(--eh-border)] pt-3" key={kind}>
          <summary className="cursor-pointer">{t("year." + kind)} · {unlocked} / {items.length}</summary>
          <p className="my-2 text-xs">{t(total ? "year.sum" : distance ? "year.single" : "year." + kind + "Hint")}</p>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
            {items.map((a, index) => {
              const won = a.value != null && a.value >= a.target;
              const headline = special ? t("year." + a.id) : format(a.target);
              const title = t("year." + kind) + " · " + headline;
              return <li key={a.id} className="flex flex-col items-center gap-2 rounded-xl bg-[var(--eh-subtle)] p-2 text-center text-sm">
                <img width="96" height="96" alt="" src={patchUrl(scenes[kind], index + 1)} className={won ? "" : "opacity-40 grayscale"} />
                <strong>{headline}</strong>
                {special && <span className="text-xs">{t("year." + a.id + "Hint")}</span>}
                {won ? <span>{t("groupStats.earned")}</span> : a.value == null ? <span>{t("year.unknown")}</span> : !special && <>
                  <progress aria-label={title} className="w-full" max={a.target} value={a.value} />
                  <span>{format(a.value)} / {format(a.target)}</span></>}
                {won && permitted.has(a.id) &&
                  <AwardShare level={index + 1} title={title} scene={scenes[kind]} headline={headline} caption={t("year." + (special ? a.id + "Hint" : kind))} />}
              </li>;
            })}
          </ul>
        </details>;
      })}
    </section>
  </>;
}
