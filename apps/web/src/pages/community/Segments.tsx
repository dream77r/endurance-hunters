import { AwardShare } from "../../components/AwardShare";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { BODY, CARD, INPUT, SECONDARY_BUTTON } from "../../styles";
import { SegmentRoute, NewSegment, type Point } from "./SegmentRoute";
import { Attempts } from "./Attempts";
import { SegmentReview } from "./SegmentReview";
import { caption, field, row, time, type BoardControls } from "./shared";

export type Category = "open" | "men" | "women";
type Entry = { alias: string; me: boolean; elapsed_ms: number; category: Category };
export type Segment = {
  id: string; name: string; sport: "running" | "cycling"; distance_m: number; route: Point[];
  leaderboard: Entry[];
  attempts: { fingerprint: string; day: string; elapsed_ms: number; category: Category;
    status: "pending" | "approved" | "rejected" | "withdrawing"; reason: string | null }[];
};
export type SegmentData = { reviewer: boolean; segments: Segment[] };

export function Segments({ data, ...controls }: BoardControls & { data: SegmentData }) {
  const { t, i18n } = useTranslation();
  const [review, setReview] = useState(false);
  const [id, setId] = useState(new URLSearchParams(location.search).get("segment"));
  const item = data.segments.find(s => s.id === id) ?? data.segments[0];
  const judging = data.reviewer && review;
  return <>
    {data.reviewer && <div className={row}>
      <button className={SECONDARY_BUTTON} onClick={() => setReview(!review)} aria-pressed={judging}>
        {t(judging ? "segments.back" : "segments.judge")}
      </button>
    </div>}
    {judging ? <SegmentReview data={data} run={controls.run} fail={controls.fail} /> : <>
      {data.reviewer && <NewSegment run={controls.run} />}
      {data.segments.length > 1 && <label className={field}>{t("segments.segment")}
        <select className={INPUT} value={item.id} onChange={e => setId(e.target.value)}>
          {data.segments.map(s => <option key={s.id} value={s.id}>{s.name} · {t("sport." + s.sport)}</option>)}
        </select>
      </label>}
      {!item ? <p className={BODY}>{t("segments.empty")}</p> : <article className={CARD + " grid gap-5"}>
        <header className={row}>
          <h3>{item.name}</h3>
          <strong>{t("sport." + item.sport)} · {item.distance_m.toLocaleString(i18n.language)} {t("unit.m")}</strong>
        </header>
        <div className="grid gap-4 sm:grid-cols-2">
          <SegmentRoute route={item.route} />
          <div className="grid grid-cols-2 gap-2">
            <RecordCard sport={item.sport} entries={item.leaderboard} label={t("segments.best")} />
            <RecordCard sport={item.sport} entries={item.leaderboard.filter(e => e.me)} label={t("segments.personal")} />
            <RecordCard sport={item.sport} entries={item.leaderboard.filter(e => e.category === "men")} label={t("segments.kom")} />
            <RecordCard sport={item.sport} entries={item.leaderboard.filter(e => e.category === "women")} label={t("segments.qom")} />
          </div>
        </div>
        <Rankings key={item.id} entries={item.leaderboard} />
        <Attempts key={"attempts-" + item.id} segment={item} {...controls} />
      </article>}
    </>}
  </>;
}

function RecordCard({ entries, label, sport }: { entries: Entry[]; label: string; sport: Segment["sport"] }) {
  const { t } = useTranslation();
  const best = entries[0]?.elapsed_ms;
  const names = new Set(entries.filter(e => e.elapsed_ms === best).map(e => e.alias));
  return <div className="rounded-xl bg-[var(--eh-subtle)] p-3">
    <h4 className={caption}>{label}</h4>
    {best !== undefined ? <>
      <strong className="my-1 block text-base">{time(best)}</strong>
      <p className={caption}>{Array.from(names).join(" · ")}</p>
      {entries.some(e => e.me && e.elapsed_ms === best) && <AwardShare title={label} headline={time(best)}
        scene={sport === "cycling" ? "ride" : "run"} caption={label + " · " + t("sport." + sport)} />}
    </> : <p className={caption}>{t("segments.noTime")}</p>}
  </div>;
}

function Rankings({ entries }: { entries: Entry[] }) {
  const { t } = useTranslation();
  const [category, setCategory] = useState("");
  const filtered = entries.filter(e => !category || e.category === category);
  let place = 1;
  return <section>
    <div className={row}>
      <h4>{t("segments.ranking")}</h4>
      <select aria-label={t("segments.filter")} value={category} className={INPUT + " sm:w-auto"}
        onChange={e => setCategory(e.target.value)}>
        <option value="">{t("segments.all")}</option>
        {["open", "men", "women"].map(c => <option key={c} value={c}>{t("segments." + c)}</option>)}
      </select>
    </div>
    <p className={BODY + " my-2"}>{t("segments.rules")}</p>
    {!filtered.length && <p className={caption}>{t("community.noResults")}</p>}
    <ol className="max-h-72 overflow-y-auto">
      {filtered.map((entry, index) => {
        if (index && entry.elapsed_ms !== filtered[index - 1].elapsed_ms) place = index + 1;
        return <li key={entry.category + "/" + entry.alias} className={"flex items-baseline gap-3 rounded-xl px-2 py-2 "
            + (entry.me ? "bg-[var(--eh-blush)] font-bold" : "")}>
          <span className={caption}>{place}</span>
          <div className="grow">{entry.alias}{entry.me && " · " + t("community.you")}
            <p className={caption}>{t("segments." + entry.category)}</p>
          </div>
          <strong className="shrink-0">{time(entry.elapsed_ms)}</strong>
        </li>;
      })}
    </ol>
  </section>;
}
