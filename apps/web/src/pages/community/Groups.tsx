import { useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../../api";
import { Link } from "../../router";
import { BODY, CARD, INPUT, PRIMARY_BUTTON } from "../../styles";
import { NewChallenge } from "./Challenges";
import { Events, type Session } from "./Events";
import { GroupStats, type SportStats } from "./GroupStats";
import { caption, ConfirmAction, field, row, type Run } from "./shared";

export type Club = {
  id: string; name: string; role: "owner" | "member" | null; count: number;
  events: Session[]; stats: SportStats[]; stats_enabled: boolean;
};
export type GroupData = {
  groups: Club[]; global_enabled: boolean; global_stats: SportStats[]; awards: string[];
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
  const priority = (c: Club) => c.id === invited ? 2 : Number(!!c.role);
  const matches = data.groups.filter(c => c.name.toLowerCase().includes(search.toLowerCase().trim()));
  return <>
    <p className={BODY}>{t("groups.intro")}</p>
    {invited && !data.groups.some(c => c.id === invited) && <p role="status">{t("award.inviteMissing")}</p>}
    {data.groups.length > 5 && <label className={field}>{t("groups.find")}
      <input type="search" className={INPUT} value={search} onChange={e => setSearch(e.target.value)} />
    </label>}
    {!matches.length && <p>{t(data.groups.length ? "groups.noMatch" : "groups.empty")}</p>}
    {matches.sort((a, b) => priority(b) - priority(a)).map(club => {
      const path = "/community/groups/" + encodeURIComponent(club.id);
      const groupQuery = "&group=" + encodeURIComponent(club.id);
      return <article key={club.id} className={CARD + " grid gap-3"}>
        <header className={row}>
          <div>
            <h3>{club.name}</h3>
            <p className={caption}>{t("groups.members", { count: club.count })}</p>
          </div>
          {club.role ? <strong className="rounded-xl bg-[var(--eh-blush)] px-3 py-2">{t("groups." + club.role)}</strong>
            : <button className={PRIMARY_BUTTON} onClick={() => run(() => apiRequest(path + "/join", { body: {} }),
              "groups.joined")}>{t("groups.join")}</button>}
        </header>
        {club.role && <div className={row}>
          <div className="flex flex-wrap gap-x-6">
            <Link className="journal-link" to={"/community?view=events" + groupQuery}>{t("groups.schedule")} →</Link>
            <Link className="journal-link" to={"/community?view=stats" + groupQuery}>{t("groups.standings")} →</Link>
          </div>
          {club.role === "member" && <ConfirmAction label={t("groups.leave")} hint={t("groups.leaveHint")}
            confirm={t("groups.confirmLeave")} onConfirm={() => run(() => apiRequest(path + "/leave", { body: {} }), "groups.left")} />}
        </div>}
        {club.role && origin && <details>
          <summary className="journal-link cursor-pointer">{t("award.invite")}</summary>
          <input className={INPUT} aria-label={t("award.invite")} readOnly onFocus={e => e.target.select()}
            value={origin + "/community?view=clubs" + groupQuery} />
        </details>}
        {club.role === "owner" && <NewChallenge run={run} club={club} />}
      </article>;
    })}
    <details className="journal-fold">
      <summary>{t("groups.new")}</summary>
      <form className="grid gap-3" onSubmit={e => {
        e.preventDefault();
        const form = e.currentTarget;
        const name = String(new FormData(form).get("name")).trim();
        if (!name) return;
        void run(async () => {
          await apiRequest("/community/groups", { body: { name } });
          form.reset();
          setSearch("");
          form.closest("details")?.removeAttribute("open");
        }, "groups.created", { 409: "groups.duplicate" });
      }}>
        <p className={BODY}>{t("groups.newHint")}</p>
        <label className={field}>{t("community.club")}<input className={INPUT} name="name" maxLength={64} required pattern=".*\S.*" /></label>
        <button className={PRIMARY_BUTTON + " justify-self-start"}>{t("groups.publish")}</button>
      </form>
    </details>
  </>;
}
