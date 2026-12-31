import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { apiRequest } from "../api";
import { formatDuration, todayIso } from "../format";
import { Link } from "../router";
import { CARD, SECONDARY_BUTTON } from "../styles";
import { nearest, records, streaks, type Fact, type Hit, type Milestone } from "../year";
import { AwardShare, Rarity } from "./AwardShare";
import { patchUrl, type Scene } from "./awardArt";
import {
  achievementText,
  formatAchievementProgress,
  type AchievementCollectionItem,
  type AchievementProgressData,
} from "../achievements";
const LazyAchievementProgressPanel = lazy(() =>
  import("./AchievementProgressPanel").then(module => ({ default: module.AchievementProgressPanel })),
);

const NEW_GROUP_ORDER = ["regular", "seasonal", "milestones", "legacy"] as const;
type NewGroup = typeof NEW_GROUP_ORDER[number];

function newGroupFor(item: AchievementCollectionItem): NewGroup {
  if (item.kind === "regular") return "regular";
  if (item.kind === "seasonal") return "seasonal";
  if (item.kind === "one_time") return "milestones";
  return "legacy";
}

function newSceneFor(item: AchievementCollectionItem): Scene {
  if (item.key === "challenge_finish" || item.key === "season_challenge_collection" ||
      item.key === "challenge_finisher") return "finish";
  if (item.group === "multisport") return "crew";
  if (item.group === "days" || item.group === "regular") return "week";
  return "finish";
}

const scenes: Record<string, Scene> = {
  run: "run", bike: "ride", swim: "swim", weeks: "week", sessions: "finish",
  days: "week", special: "finish", totalRun: "run", totalBike: "ride", totalSwim: "swim",
};
const colors = { run: "#ed6248", swim: "#20a6d7", ride: "#e39c26", week: "#15a585", finish: "#e85584", crew: "#9463cf" };
export const sceneOf = (a: Milestone) => scenes[a.kind];
const distanceGoal = (kind: string) => kind.startsWith("total") || ["run","bike","swim"].includes(kind);

export function medalLabels(t: TFunction, lang: string) {
  const number = (n: number, digits = 2) => n.toLocaleString(lang, { maximumFractionDigits: digits });
  const date = (day: string) => new Date(day).toLocaleDateString(lang, { timeZone: "UTC", dateStyle: "medium" });
  const dates = new Intl.DateTimeFormat(lang, { timeZone: "UTC", dateStyle: "medium" });
  const period = (start: string, end: string) => dates.formatRange(new Date(start), new Date(end));
  const range = (hit: Hit) => hit.start && hit.end ? period(hit.start, hit.end) : date(hit.row.day);
  function distance(m: number, exact = false) {
    return m < 1000 ? number(m, 0) + " " + t("medal.m") : number(m / 1000, exact ? 4 : 2) + " " + t("unit.km");
  }
  const amount = (kind: string, n: number, exact = false) => distanceGoal(kind) ? distance(n, exact) :
    t("medal." + kind, { count: n });
  const name = (a: Milestone) => a.kind === "special" ? t("year." + a.id) : amount(a.kind, a.target, true);
  const title = (a: Milestone) => distanceGoal(a.kind) ? t("year." + a.kind) + " · " + name(a) : name(a);
  return { name, title, amount, date, range, period, distance };
}

function Detail({ item, close, share, rarity }: {
  item: Milestone; close: () => void; share: boolean; rarity?: number;
}) {
  const { t, i18n } = useTranslation();
  const { name, title, date, range, distance } = medalLabels(t, i18n.language);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => dialog.close?.();
  }, []);
  const { hits, kind, level } = item;
  const first = hits[0], last = hits.at(-1)!;
  const repeatable = ["run","bike","swim","special","weeks"].includes(kind);
  const best = hits.reduce((a, b) => (b.row.meters ?? 0) > (a.row.meters ?? 0) ? b : a);
  return <dialog ref={ref} aria-label={title(item)} onCancel={close}
    className="m-auto max-h-[90dvh] w-[min(94vw,28rem)] overflow-auto rounded-2xl bg-[var(--eh-bg)] p-5 text-[var(--eh-ink)] backdrop:bg-black/60">
    <header className="flex items-center justify-between">
      <strong>{title(item)}</strong>
      <button className="size-10 text-xl" onClick={close} aria-label={t("common.close")}>×</button>
    </header>
    <img className="mx-auto my-2 w-36" alt="" src={patchUrl(sceneOf(item), level)}/>
    <div className="grid gap-3 text-sm">
      {first.start && <strong>{range(first)}</strong>}
      <p>{t("medal.first")} · {date(first.row.day)}</p>
      {repeatable && <p>{t("medal.times")} · {hits.length}</p>}
      {["run","bike","swim"].includes(kind) && best.row.meters != null &&
        <p>{t("medal.best")} · {distance(best.row.meters)} · {date(best.row.day)}</p>}
      {last !== first && <p>{t("medal.last")} · {date(last.row.day)}</p>}
      {rarity != null && <Rarity percent={rarity}/>}
      {first.row.id && <Link to={"/pro?activity=" + encodeURIComponent(first.row.id)} className="journal-link">
        {t("medal.open")} ↗
      </Link>}
      {hits.length > 1 && <details>
        <summary className="cursor-pointer">{t("medal.history")}</summary>
        <ul className="mt-2 max-h-44 overflow-auto">{hits.map((hit, i) => <li className="py-1" key={i}>
          {hit.row.id ? <Link className="journal-link" to={"/pro?activity=" + encodeURIComponent(hit.row.id)}>
            {range(hit)} ↗</Link> : range(hit)}
        </li>)}</ul>
      </details>}
      <AwardShare date={range(first)} level={level} scene={sceneOf(item)} title={title(item)} localOnly={!share}
        headline={name(item)} caption={t("year." + (kind === "special" ? item.id + "Hint" : kind))}/>
    </div>
  </dialog>;
}

function Series({ runs }: { runs: ReturnType<typeof streaks> }) {
  const { t, i18n } = useTranslation();
  const { period, distance } = medalLabels(t, i18n.language);
  const same = runs.current && runs.current === runs.best;
  function line(run: NonNullable<typeof runs.best>) {
    const metrics = [t("medal.sessions", { count: run.count })];
    if (run.seconds != null) metrics.push(formatDuration(run.seconds, "", t("medal.h"), t("medal.min")));
    if (run.meters != null) metrics.push(distance(run.meters));
    return <div className="my-1 grid gap-1">
      <strong>{t("medal.weeks", { count: run.length })}</strong>
      <span>{period(run.start, run.end)}</span>
      <span className="text-xs text-[var(--eh-ink-2)]">{metrics.join(" · ")}{run.partial && " · " + t("year.partial")}</span>
    </div>;
  }
  return <div className="my-3 grid gap-3 rounded-xl bg-[var(--eh-subtle)] p-3 text-sm">
    <div className={same ? "" : "grid gap-3 sm:grid-cols-2"}>
      <div>{t("medal.current")}{same && " · " + t("medal.longest")}{runs.current ? line(runs.current) : <p>{t("medal.noRun")}</p>}
        {runs.pending && <p>{t("medal.pending")}</p>}</div>
      {runs.best && !same && <div>{t("medal.longest")}{line(runs.best)}</div>}
    </div>
    {runs.series.length > Number(!!runs.current) && <details>
      <summary className="cursor-pointer">{t("medal.previous")}</summary>
      <ul className="max-h-60 overflow-auto">{runs.series.filter(r => r !== runs.current).reverse().map(run =>
        <li className="border-t border-[var(--eh-border)] py-1" key={run.start}>{line(run)}</li>)}</ul>
    </details>}
  </div>;
}

function Progress({ item, value }: { item: Milestone; value: number }) {
  const { t, i18n } = useTranslation();
  const { title, amount } = medalLabels(t, i18n.language);
  const remaining = item.target - value;
  return <>
    <span className="text-xs">{amount(item.kind, value)} · {Math.floor(value / item.target * 100)}%</span>
    <div role="progressbar" aria-label={title(item)} aria-valuenow={value} aria-valuemin={0}
      aria-valuemax={item.target} className="my-1 h-1.5 w-full overflow-hidden rounded-full bg-[var(--eh-border-strong)]">
      <div className="h-full rounded-full" style={{ width: value / item.target * 100 + "%", backgroundColor: colors[sceneOf(item)] }}/>
    </div>
    <span className="text-xs text-[var(--eh-ink-2)]">
      {t("medal.left", { amount: distanceGoal(item.kind) && remaining < 0.5
        ? t("medal.less") : amount(item.kind, remaining) })}
    </span>
  </>;
}

export function MedalCollection({ rows, list, allowed, initialRarity, progress }: {
  rows: Fact[]; list: Milestone[]; allowed: Milestone[]; initialRarity?: Record<string, number>;
  progress?: AchievementProgressData | null;
}) {
  const { t, i18n } = useTranslation();
  const { name, title, distance, range, date } = medalLabels(t, i18n.language);
  const [filter, setFilter] = useState("");
  const [detail, setDetail] = useState<Milestone>();
  const [rarity, setRarity] = useState(initialRarity);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const stats = initialRarity ?? rarity;
  async function compare() {
    setLoading(true);
    setFailed(false);
    try {
      const data = await apiRequest<{ rarity?: Record<string, number> }>("/community/groups");
      setRarity(data.rarity ?? {});
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  const runs = streaks(rows, todayIso());
  const active = runs.current?.length ?? 0;
  const close = nearest(list, active);
  const bests = records(rows).filter(item => item.best);
  const shown = list.filter(a => !filter || a.hits[0]?.row.day.startsWith(filter + "-"));
  const byVisual = new Map((progress?.collection ?? [])
    .filter(item => item.visual_id)
    .map(item => [item.visual_id as string, item]));
  const newItems = (progress?.collection ?? []).filter(item => !item.visual_id);
  const shownNew = newItems.filter(item => !filter ||
    (item.awarded_on ?? "").startsWith(filter + "-") ||
    item.awarded_dates.some(day => day.startsWith(filter + "-")));
  const earned = shown.filter(a => a.hits.length).length +
    shownNew.filter(item => item.earned).length;
  const totalItems = list.length + newItems.length;
  const years = [...new Set([
    ...rows.map(r => r.day.slice(0, 4)),
    ...newItems.flatMap(item => item.awarded_dates.map(day => day.slice(0, 4))),
  ])].filter(Boolean).sort().reverse();
  const language = i18n.resolvedLanguage ?? i18n.language ?? "ru";
  return <section className={CARD + " min-w-0 max-sm:px-3"}>
    {progress && <Suspense fallback={null}><LazyAchievementProgressPanel progress={progress}/></Suspense>}
    {bests.length > 0 && <h3>{t("year.best")}</h3>}
    {bests.map(({ sport, best, previous }) => best?.meters ?
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 text-sm" key={sport}>
        <div>{t("year." + sport)} · <strong>{distance(best.meters)}</strong>
          {previous && <span> (+{distance(best.meters - previous)})</span>}
          <time className="block text-xs text-[var(--eh-ink-2)]" dateTime={best.day}>{date(best.day)}</time>
        </div>
        {best.share && <AwardShare date={date(best.day)} title={t("year." + sport)} scene={scenes[sport]}
          headline={distance(best.meters)} caption={t("year.record", { sport: t("year." + sport) })}/>}
      </div> : null)}
    {close.length > 0 && <div className="my-5">
      <h3>{t("medal.nearest")}</h3>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        {close.map(a => <div key={a.id} className="grid gap-1 rounded-xl bg-[var(--eh-subtle)] p-3 text-sm">
          <strong>{title(a)}</strong>
          <Progress item={a} value={a.value}/>
          {["run","swim","bike"].includes(a.kind) && <span className="text-xs">{t("medal.gap")}</span>}
        </div>)}
      </div>
    </div>}
    <h3 className="mt-4">{filter ? t("medal.unlocked", { year: filter }) : t("year.collection")} · {earned} / {totalItems}</h3>
    <div className="my-3 flex flex-wrap gap-2">
      {["", ...years].map(y => <button key={y} aria-pressed={filter === y} className={SECONDARY_BUTTON +
        " aria-pressed:border-[var(--eh-salmon)] aria-pressed:text-[var(--eh-salmon-deep)]"}
        onClick={() => setFilter(y)}>{y || t("medal.all")}</button>)}
    </div>
    <div className="my-3 text-xs text-[var(--eh-ink-2)]">
      {!stats && <button disabled={loading} className="journal-link" onClick={compare}>
        {t(loading ? "common.loading" : "medal.compare")}</button>}
      {failed && <p>{t("medal.access")}</p>}
      {stats && <p>{t("medal.cohort")}</p>}
    </div>
    {filter && !earned && <p>{t("medal.empty")}</p>}
    {Object.keys(scenes).map(kind => {
      const items = shown.filter(a => a.kind === kind);
      if (!items.length) return null;
      const special = kind === "special";
      return <details key={kind + filter} open={!!filter} className="mt-3 border-t border-[var(--eh-border)] pt-3">
        <summary className="cursor-pointer">{t("year." + kind)} · {items.filter(a => a.hits.length).length} / {list.filter(a => a.kind === kind).length}</summary>
        <p className="my-2 text-xs">{t(kind.startsWith("total") ? "year.sum" : distanceGoal(kind) ? "year.single" : "year." + kind + "Hint")}</p>
        {kind === "weeks" && !filter && <Series runs={runs}/>}
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
          {items.map(a => {
            const hit = a.hits[0];
            const value = kind === "weeks" ? active : a.value;
            const meta = byVisual.get(a.id);
            const share = allowed.includes(a) &&
              (!meta || meta.kind === "legacy" || meta.can_share);
            const metaPoints = meta ? (meta.earned ? meta.earned_points : meta.points) : 0;
            return <li key={a.id} className="flex min-w-0 flex-col items-center gap-2 rounded-xl bg-[var(--eh-subtle)] p-2 text-center text-sm">
              <button disabled={!hit} aria-label={title(a)} onClick={() => setDetail(a)}
                className="grid w-full justify-items-center gap-1 enabled:cursor-pointer">
                <img width="96" height="96" alt="" src={patchUrl(sceneOf(a), a.level)} className={hit ? "" : "opacity-40 grayscale"}/>
                <strong>{name(a)}</strong>
              </button>
              {meta && (meta.points > 0 || meta.kind !== "legacy") && <span className="text-xs text-[var(--eh-ink-2)]">
                {t("achievements.pointsShort", { points: metaPoints })}
              </span>}
              {meta && (meta.points > 0 || meta.kind !== "legacy") && <span className="text-xs text-[var(--eh-ink-2)]">
                {achievementText(meta.how_to, language)}
              </span>}
              {special && <span className="text-xs">{t("year." + a.id + "Hint")}</span>}
              {hit ? <>
                <span className="text-xs">✓ {range(hit)}</span>
                {hit.start && <span className="text-xs">{t("medal.first")} · {date(hit.row.day)}</span>}
              </> : value == null ? <span>{t("year.unknown")}</span> : !special && <Progress item={a} value={value}/>}
              {stats?.[a.id] != null && <Rarity percent={stats[a.id]}/>}
              {hit && share && <AwardShare date={range(hit)} level={a.level} title={title(a)}
                scene={sceneOf(a)} headline={name(a)} caption={t("year." + (special ? a.id + "Hint" : kind))}/>}
            </li>;
          })}
        </ul>
      </details>;
    })}
    {NEW_GROUP_ORDER.map(group => {
      const items = shownNew.filter(item => newGroupFor(item) === group);
      if (!items.length) return null;
      const allInGroup = newItems.filter(item => newGroupFor(item) === group);
      return <details key={"new-" + group + filter} open={!!filter}
        className="mt-3 border-t border-[var(--eh-border)] pt-3">
        <summary className="cursor-pointer">
          {t("achievements.group." + group)} · {items.filter(item => item.earned).length} / {allInGroup.length}
        </summary>
        <p className="my-2 text-xs text-[var(--eh-ink-2)]">
          {t("achievements.groupHint." + group)}
        </p>
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
          {items.map(item => {
            const day = item.awarded_on ? date(item.awarded_on) : undefined;
            const points = item.earned ? item.earned_points : item.points;
            return <li key={item.key} data-achievement-key={item.key}
              className={"flex min-w-0 flex-col items-center gap-2 rounded-xl p-2 text-center text-sm " +
                (item.earned ? "bg-[var(--eh-blush)]" : "bg-[var(--eh-subtle)]")}>
              <img width="96" height="96" alt=""
                src={patchUrl(newSceneFor(item), Math.min(8, item.points))}
                className={item.earned ? "" : "opacity-40 grayscale"}/>
              <strong>{achievementText(item.title, language)}</strong>
              <span className="text-xs text-[var(--eh-ink-2)]">
                {t("achievements.pointsShort", { points })}
              </span>
              <span className="text-xs">
                {item.earned
                  ? (item.occurrences > 1 && item.kind === "regular"
                    ? t("achievements.renewal", { count: item.occurrences })
                    : t("achievements.earned"))
                  : t("achievements.available")}
              </span>
              {day && <span className="text-xs">✓ {day}</span>}
              <span className="text-xs text-[var(--eh-ink-2)]">
                {achievementText(item.how_to, language)}
              </span>
              {!item.earned && item.progress && <span className="text-xs">
                {formatAchievementProgress(item.progress, language, t)}
              </span>}
              {item.earned && <AwardShare date={item.awarded_on ?? undefined}
                level={Math.min(8, item.points)} scene={newSceneFor(item)}
                title={achievementText(item.title, language)} localOnly={!item.can_share}
                headline={achievementText(item.title, language)}
                caption={item.earned_points > 0
                  ? t("achievements.shareCaption", { points: item.earned_points })
                  : t("achievements.shareCaptionNoPoints")}/>}
            </li>;
          })}
        </ul>
      </details>;
    })}
    {detail && (() => {
      const detailMeta = byVisual.get(detail.id);
      const detailShare = allowed.includes(detail) &&
        (!detailMeta || detailMeta.kind === "legacy" || detailMeta.can_share);
      return <Detail item={detail} close={() => setDetail(undefined)} share={detailShare} rarity={stats?.[detail.id]}/>;
    })()}
  </section>;
}
