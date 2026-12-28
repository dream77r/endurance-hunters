import { useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../../api";
import { Link } from "../../router";
import { BODY, CARD, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../styles";
import { NewChallenge } from "./Challenges";
import { ClubActions, Moderation, type ClubMode } from "./ClubAccess";
import { Events, type Session } from "./Events";
import { GroupStats, type SportStats } from "./GroupStats";
import { caption, clubLabel, ConfirmAction, field, row, type Profile, type Run } from "./shared";

export type Club = {
  id: string; name: string; role: "owner" | "member" | null; count: number;
  access?: ClubMode; pending?: boolean; invite_expires_at?: string | null; requests?: Profile[]; members?: Profile[];
  events: Session[]; stats: SportStats[]; stats_enabled: boolean;
};
export type GroupData = {
  groups: Club[]; global_enabled: boolean; global_stats: SportStats[]; awards: string[];
  rarity?: Record<string, number>; award_days?: Record<string, string>;
};

export function Groups({ view, data, run, withdrawals, origin }: {
  origin?: string | null; view: "clubs" | "events" | "stats"; data: GroupData; run: Run; withdrawals?: (string | null)[];
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const clubs = data.groups.filter(club => club.role);
  if (view === "events") return <Events clubs={clubs} run={run} />;
  if (view === "stats") return <GroupStats data={data} clubs={clubs} run={run} withdrawals={withdrawals} />;

  const invited = new URLSearchParams(location.search).get("group");
  const matches = data.groups.filter(c => c.name.toLowerCase().includes(search.toLowerCase().trim()));
  const sections = [
    { title: "groups.invited", items: matches.filter(c => c.id === invited) },
    { title: "groups.organized", items: matches.filter(c => c.id !== invited && c.role === "owner") },
    { title: "groups.mine", items: matches.filter(c => c.id !== invited && c.role === "member") },
    { title: "groups.directoryTitle", items: matches.filter(c => c.id !== invited && !c.role) },
  ];
  return <>
    <p className={BODY}>{t("groups.intro")}</p>
    <ClubActions run={run} reset={() => setSearch("")} />
    {invited && !data.groups.some(c => c.id === invited) && <p role="status">{t("award.inviteMissing")}</p>}
    {data.groups.length > 5 && <label className={field}>{t("groups.find")}
      <input type="search" className={INPUT} value={search} onChange={e => setSearch(e.target.value)} />
    </label>}
    {!matches.length && <p>{t(data.groups.length ? "groups.noMatch" : "groups.empty")}</p>}
    {sections.map(({ title, items }) => !!items.length && <section key={title} className="grid min-w-0 gap-3">
      <h4 className="mt-2">{t(title)} · {items.length}</h4>
      {items.map(club => <ClubCard key={club.id} club={club} run={run} origin={origin} />)}
    </section>)}
  </>;
}

function ClubCard({ club, run, origin }: { club: Club; run: Run; origin?: string | null }) {
  const { t } = useTranslation();
  const path = "/community/groups/" + encodeURIComponent(club.id);
  const groupQuery = "&group=" + encodeURIComponent(club.id);
  const access = club.access ?? "open";
  const act = (action: string, notice: string) => run(() => apiRequest(path + "/" + action, { body: {} }),
    "groups." + notice, { 404: "groups.changed" });
  return <article className={CARD + " grid min-w-0 gap-3"}>
    <header className={row}>
      <div>
        <h3>{clubLabel(club.name, club.id, club.access)}</h3>
        <p className={caption + " mt-1"}>{t("groups." + access)} · {t("groups.members", { count: club.count })}</p>
      </div>
      {club.role ? <strong className="club-role">{t("groups." + club.role)}</strong>
        : access === "open" ? <button className={PRIMARY_BUTTON} onClick={() => act("join", "joined")}>{t("groups.join")}</button>
        : access === "approval" && (club.pending
          ? <button className={SECONDARY_BUTTON} onClick={() => act("cancel", "cancelled")}>{t("groups.cancel")}</button>
          : <button className={PRIMARY_BUTTON} onClick={() => act("request", "requested")}>{t("groups.request")}</button>)}
    </header>
    {!club.role && access === "approval" && <p className={BODY}>{t(club.pending ? "groups.pending" : "groups.alias")}</p>}
    {club.role && <>
      <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        <Link className="journal-link" to={"/community?view=events" + groupQuery}>{t("groups.schedule")} →</Link>
        <Link className="journal-link" to={"/community?view=challenges" + groupQuery}>{t("groups.challenges")} →</Link>
        <Link className="journal-link" to={"/community?view=stats" + groupQuery}>{t("groups.standings")} →</Link>
      </div>
      {club.role === "owner" && access !== "open" && <Moderation club={club} run={run} path={path} />}
      <div className={row}>
        {origin && access !== "invite" && <details className="min-w-0 grow">
          <summary className="journal-link cursor-pointer">{t(access === "open" ? "award.invite" : "groups.requestLink")}</summary>
          <input className={INPUT} aria-label={t(access === "open" ? "award.invite" : "groups.requestLink")} readOnly
            onFocus={e => e.target.select()} value={origin + "/community?view=clubs" + groupQuery} />
        </details>}
        {club.role === "member" && <ConfirmAction label={t("groups.leave")}
          hint={t(access === "open" ? "groups.leaveHint" : "groups.closedLeave")}
          confirm={t("groups.confirmLeave")} onConfirm={() => act("leave", "left")} />}
      </div>
      {club.role === "owner" && <NewChallenge run={run} club={club} />}
    </>}
  </article>;
}
