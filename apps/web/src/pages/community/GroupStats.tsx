import { YearReview } from "../../components/YearReview";
import { AwardTile } from "../../components/AwardShare";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../../api";
import { BODY, CARD, INPUT, SECONDARY_BUTTON } from "../../styles";
import type { Club, GroupData } from "./Groups";
import { caption, clubLabel, ConfirmAction, field, row, type Run } from "./shared";

export type SportStats = {
  sport: string; distance_m: number; activities: number;
  leaderboard: { alias: string; distance_m: number; activities: number; me: boolean }[];
};

export function GroupStats({ data, clubs, run, withdrawals }: {
  data: GroupData; clubs: Club[]; run: Run; withdrawals?: (string | null)[];
}) {
  const { t, i18n } = useTranslation();
  const [selection, setSelection] = useState(new URLSearchParams(location.search).get("group"));
  const club = clubs.find(c => c.id === selection);
  const stats = club?.stats ?? data.global_stats;
  const attended = clubs.flatMap(c => c.events).filter(e => e.attended)
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  const visits = attended.length;
  const visitDate = (n: number) => attended[n-1] &&
    new Date(attended[n-1].starts_at).toLocaleDateString(i18n.language, { dateStyle: "medium" });
  const enabled = club?.stats_enabled ?? data.global_enabled;
  const withdrawing = withdrawals?.includes(club?.id ?? null);
  const path = club ? "/community/groups/" + encodeURIComponent(club.id) + "/stats" : "/community/groups/global";
  // The server may have applied a choice before the connection failed. Keep
  // offering opt-out until a fresh overview confirms this audience's status.
  const [changes, setChanges] = useState<{ board: GroupData; paths: string[] }>();
  if (selection && !club) return <p role="status">{t("groups.changed")}</p>;
  const unknown = changes?.board === data && changes.paths.includes(path);
  const change = () => run(async () => {
    setChanges(previous => ({ board: data, paths: [
      ...(previous?.board === data ? previous.paths : []), path,
    ] }));
    await apiRequest(path, { body: { enabled: !(enabled || unknown) } });
  }, "common.saved");
  return <>
    <YearReview rarity={data.rarity}/>
    <section className={CARD}>
      <div className={row}>
        <h3>{t("groupStats.awards")}</h3>
        <span className={caption}>{t("groupStats.onlyYou")}</span>
      </div>
      <ul className="mt-3 grid grid-cols-1 gap-3 min-[400px]:grid-cols-2 md:grid-cols-4">
        {["first_5k", "century_ride", "swim_1k", "group_training"].map(code => {
          const earned = data.awards.includes(code);
          const day = data.award_days?.[code];
          const date = code === "group_training" ? visitDate(1) : day &&
            new Date(day).toLocaleDateString(i18n.language, { dateStyle: "medium", timeZone: "UTC" });
          return <AwardTile key={code} code={code} title={t("groupStats." + code)} earned={earned}
            date={earned ? date : undefined} rarity={data.rarity?.[code]}
            status={t(earned ? "groupStats.earned" : "groupStats.goal")} detail={t("groupStats." + code + "Hint")} />;
        })}
        {[5, 10, 25, 50].map(target => {
          const code = "visits" + target;
          const earned = visits >= target;
          return <AwardTile key={code} code={code} title={t("groupStats." + code)} earned={earned}
            date={visitDate(target)} status={earned ? t("groupStats.earned") : visits + " / " + target}
            detail={t("groupStats.visitsHint", { target })} />;
        })}
      </ul>
    </section>
    <section className={CARD + " grid gap-4"}>
      <label className={field}>{t("groupStats.standings")}
        <select className={INPUT} value={club?.id ?? ""} onChange={e => setSelection(e.target.value)}>
          <option value="">{t("groupStats.all")}</option>
          {clubs.map(c => <option key={c.id} value={c.id}>{clubLabel(c.name, c.id, c.access)}</option>)}
        </select>
      </label>
      {withdrawing ? <p className={BODY}>{t("community.withdrawing")}</p> : <div className={row}>
        <p className={BODY}>{t(unknown ? "groupStats.unconfirmed" : enabled ? "groupStats.visible" : "groupStats.hidden")}</p>
        {enabled || unknown ? <button className={SECONDARY_BUTTON} onClick={change}>{t("groupStats.hide")}</button>
          : <ConfirmAction key={path} label={t(club ? "groupStats.showClub" : "groupStats.showAll")}
            hint={t(club ? "groupStats.clubHint" : "groupStats.globalHint", { name: club && clubLabel(club.name, club.id, club.access) })}
            confirm={t("groupStats.confirm")} onConfirm={change} />}
      </div>}
      {!stats.length && <p>{t("community.noResults")}</p>}
      {stats.map(s => <SportTable key={s.sport} stats={s} />)}
    </section>
  </>;
}

function SportTable({ stats }: { stats: SportStats }) {
  const { t, i18n } = useTranslation();
  const distance = (meters: number) => (meters / 1000).toLocaleString(i18n.language) + " " + t("unit.km");
  let place = 1;
  return <section className="border-t border-[var(--eh-border)] pt-4">
    <header className={row}>
      <h3>{t("sport." + stats.sport)}</h3>
      <div>{t("groupStats.activities", { count: stats.activities })} · <strong>{distance(stats.distance_m)}</strong></div>
    </header>
    <ol className="mt-2 max-h-72 overflow-y-auto">
      {stats.leaderboard.map((record, i) => {
        if (i && record.distance_m !== stats.leaderboard[i - 1].distance_m) place = i + 1;
        return <li key={record.alias} className={"flex items-baseline gap-3 rounded-xl px-2 py-2 " +
          (record.me ? "bg-[var(--eh-blush)] font-bold" : "")}>
          <span className={caption}>{place}</span>
          <div className="grow">{record.alias}{record.me && " · " + t("community.you")}
            <p className={caption}>{t("groupStats.activities", { count: record.activities })}</p>
          </div>
          <strong className="shrink-0">{distance(record.distance_m)}</strong>
        </li>;
      })}
    </ol>
  </section>;
}
