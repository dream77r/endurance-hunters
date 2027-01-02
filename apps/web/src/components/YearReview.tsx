import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../api";
import { Link } from "../router";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";
import { milestones, recap, publicMedals, type Fact } from "../year";
import { AwardShare } from "./AwardShare";
import { DeviceConnectGuide } from "./DeviceConnectGuide";
import { MedalCollection, medalLabels, sceneOf } from "./MedalCollection";
import { isAchievementProgress, type AchievementProgressData } from "../achievements";
import { drawYear, type YearPoster } from "./yearArt";

const LazyVideoRecapModal = lazy(() => import("./VideoRecapModal"));

type Comparison = { rarity?: Record<string, number> };

export function YearReview({ rarity }: Comparison) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const year = new Date().getFullYear();
  return <section className="my-3 overflow-hidden rounded-2xl border border-[var(--eh-border)]">
    <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
      className="year-banner-button">
      <svg className="year-banner-art" viewBox="0 0 850 150" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="year-ridge" x1="0" y1="0" x2="1" y2="0">
            <stop stopColor="#292042" />
            <stop offset="1" stopColor="#de6963" />
          </linearGradient>
        </defs>
        <circle className="year-art-sun" cx="648" cy="69" r="49" />
        <path className="year-art-ridge" fill="url(#year-ridge)" d="M0 138L180 93 270 110 349 66 380 84 458 44 540 99 590 77 640 106 760 57 850 91V150H0Z" />
        <path className="year-art-mid" d="M80 150L205 118 300 130 421 86 484 100 557 35 620 79 687 109 742 87 850 114V150Z" />
        <path className="year-art-light" d="M557 35L620 79 601 74 570 55 575 68 546 50 521 71Z" />
        <path className="year-art-front" d="M139 150L296 110 360 138 496 89 517 110 554 98 592 121 655 94 701 108 804 61 850 98V150Z" />
        <path className="year-art-line" d="M210 147L296 110 360 138 496 89 517 110 554 98 592 121 655 94 701 108 804 61" strokeWidth="2" fill="none" />
      </svg>
      <span className="year-banner-copy">
        <span className="year-banner-kicker">{t("year.kicker", { year })}</span>
        <strong>{t("year.open")}</strong>
        <span>{t("year.sub")}</span>
      </span>
      <span className="year-banner-arrow" aria-hidden="true">{open ? "−" : "↗"}</span>
    </button>
    {open && <History rarity={rarity} />}
  </section>;
}

function History({ rarity }: Comparison) {
  const { t } = useTranslation();
  const [rows, setRows] = useState<Fact[]>();
  const [progress, setProgress] = useState<AchievementProgressData | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    apiRequest<Fact[]>("/activities/summary/history?timezone=" + encodeURIComponent(zone),
      { signal: controller.signal }).then(setRows).catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    apiRequest<unknown>("/achievements/progress?timezone=" + encodeURIComponent(zone),
      { signal: controller.signal }).then(value => {
        if (!controller.signal.aborted && isAchievementProgress(value)) setProgress(value);
      }).catch(() => {
        /* Progression is additive; the yearly album still renders without it. */
      });
    return () => controller.abort();
  }, []);
  if (failed) return <p className="p-4" role="alert">{t("common.error")}</p>;
  if (!rows) return <p className="p-4" role="status">{t("common.loading")}</p>;
  return <div className="grid gap-4 p-3">
    {rows.length ? <Review rows={rows} rarity={rarity} progress={progress} /> : <>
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
    let live = true;
    async function paint() {
      await document.fonts?.ready;
      if (live) await drawYear(canvas, poster, "4x5");
    }
    void paint();
    return () => { live = false; };
  }, [poster]);
  return <canvas key={JSON.stringify(poster)} ref={ref} role="img" aria-label={poster.medals ? poster.medals.map(m => m.name).join(", ") : poster.legend + " · " +
    poster.months.map((n, i) => poster.labels[i] + " " + n).join(", ")}
    className="mx-auto w-full max-w-[390px] rounded-xl"/>;
}

function Review({ rows, rarity, progress }: { rows: Fact[]; progress: AchievementProgressData | null } & Comparison) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const [year, setYear] = useState(Number(rows.at(-1)!.day.slice(0, 4)));
  const [style, setStyle] = useState("mountains");
  const [night, setNight] = useState(false);
  const [safe, setSafe] = useState(false);
  const [videoOpen, setVideoOpen] = useState(false);
  const allowed = useMemo(() => rows.filter(r => r.share), [rows]);
  const list = useMemo(() => milestones(rows), [rows]);
  const permitted = useMemo(() => publicMedals(list, milestones(allowed)), [list, allowed]);
  const awards = (safe ? permitted : list).filter(a => a.hits[0]?.row.day.startsWith(year + "-"));
  const album = style === "album" && awards.length > 0;
  const labels = medalLabels(t, lang);
  const report = recap(safe ? allowed : rows, year);
  const visible = recap(allowed, year).count;
  // A cumulative goal can depend on private workouts from a previous year.
  const canShare = visible === report.count && (!album || awards.every(a => permitted.includes(a)));
  const number = (n: number, digits = 1) => n.toLocaleString(lang, { maximumFractionDigits: digits });
  const months = Array.from({ length: 12 }, (_, i) =>
    new Date(year, i, 1).toLocaleString(lang, { month: "short" }).replace(".", "").slice(0, 3));
  const { count, days, meters, seconds } = report;
  const poster: YearPoster = {
    medals: album ? awards.map(a => ({ scene: sceneOf(a), level: a.level, name: labels.name(a), cumulative: a.kind.startsWith("total") })) : undefined,
    rays: style === "ring" ? report.daily : undefined,
    year, night, title: t(album ? "medal.albumTitle" : "year.title"),
    legend: album ? t("medal.new", { count: awards.length }) : t(style === "ring" ? "year.rays" : "year.legend"),
    labels: months, months: report.months,
    note: report.partial ? t("year.partial") : "",
    metrics: [
      [String(count), t("year.sessions")],
      meters ? [number(meters / 1000, 2), t("unit.km")] : [String(days), t("year.days")],
      seconds ? [number(seconds / 3600, 2), t("year.hours")] :
        meters ? [String(days), t("year.days")] : [String(report.months.filter(Boolean).length), t("year.months")],
    ],
  };
  const peak = Math.max(...report.months);
  const peakMonth = new Date(year, report.months.indexOf(peak), 1).toLocaleString(lang, { month: "long" });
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
          {["mountains", "ring", "album"].map(mode => <button key={mode}
            disabled={mode === "album" && !awards.length}
            aria-pressed={mode === (style === "album" && !album ? "mountains" : style)}
            className={mode === (style === "album" && !album ? "mountains" : style) ? PRIMARY_BUTTON : SECONDARY_BUTTON}
            onClick={() => setStyle(mode)}>{t("year." + mode)}</button>)}
          {!awards.length && <span className="text-xs">{t("medal.empty")}</span>}
        </div>
        <div className="flex flex-wrap gap-2">
          {[false, true].map(mode => <button key={String(mode)} aria-pressed={night === mode}
            className={mode === night ? PRIMARY_BUTTON : SECONDARY_BUTTON} onClick={() => setNight(mode)}>
            {t(mode ? "year.night" : "year.sun")}</button>)}
        </div>
        {(!canShare || safe) && <p className="text-sm">{t("year.private")} {visible > 0 &&
          <button className="journal-link" onClick={() => setSafe(!safe)}>{t(safe ? "year.all" : "year.safe")}</button>}</p>}
        <div className="flex flex-wrap items-center gap-3">
          <AwardShare localOnly={!canShare} key={year + String(canShare)} year={poster} scene="finish" title={poster.title + " " + year}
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
    <MedalCollection rows={rows} list={list} allowed={permitted} initialRarity={rarity}
      progress={progress}/>
  </>;
}
