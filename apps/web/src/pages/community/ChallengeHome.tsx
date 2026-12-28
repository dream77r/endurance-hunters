import { useState } from "react";
import { useTranslation } from "react-i18next";
import { journalDate } from "../../format";
import { Link, navigate } from "../../router";
import { BODY, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../styles";
import { amount, goalPath, overview, phase, unit, useGoals, type Summary } from "./goals";
import { Progress } from "./TodayChallenges";
import { caption, row } from "./shared";

const tabs = ["mine", "find", "finished"] as const;
const filters = ["all", "personal", "groups"] as const;

function GoalRow({ item: original }: { item: Summary }) {
  const item = overview(original);
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const format = (value: number) => amount(value, item.mode, lang);
  const team = item.scoring === "team";
  const target = format(item.target_value) + " " + unit(item.mode, t);
  const state = phase(item);
  const info = [
    item !== original && t("goals.today"),
    item.progress_value == null || !item.joined ? target : t("goals.progress", { value: format(item.progress_value), target }),
    team ? t("goals.team") : item.rank ? t("goals.rank", { rank: item.rank, total: item.participant_count }) : item.club,
    state === "future" ? t("goals.starts", { date: journalDate(item.starts_on, lang) })
      : t("goals.until", { date: journalDate(item.ends_on, lang) }),
  ].filter(Boolean);
  return <Link className="goal-row" to={goalPath(item)}>
    <span className="min-w-0">
      <strong className="block truncate text-sm">{item.name}</strong>
      <span className={caption}>{info.join(" · ")}</span>
    </span>
    {item.joined && state !== "future" && <span className="goal-meter"><Progress item={item} /></span>}
    <span aria-hidden="true" className="goal-arrow">›</span>
  </Link>;
}

function Rows({ items, title }: { items: Summary[]; title?: string }) {
  const { t } = useTranslation();
  if (!items.length) return null;
  return <section className="mt-5">
    {title && <h4 className="mb-1">{t("goals." + title)}</h4>}
    {items.map(item => <GoalRow key={goalPath(item)} item={item} />)}
  </section>;
}

export function ChallengeHome() {
  const { t } = useTranslation();
  const { items, status, loading, failed, offline, retry } = useGoals();
  const [tab, setTab] = useState<typeof tabs[number]>("mine");
  const [filter, setFilter] = useState<typeof filters[number]>("all");
  const mine = items.filter(c => c.joined && phase(c) !== "past");
  const personal = mine.filter(c => c.scope === "personal");
  const groups = mine.filter(c => c.scope !== "personal");
  const counts = { all: mine.length, personal: personal.length, groups: groups.length };
  const showFilters = mine.length >= 4 && !!personal.length && !!groups.length;
  const finished = items.filter(c => c.joined && phase(c) === "past").reverse();
  const found = items.filter(c => !c.joined && phase(c) !== "past");
  const queued = status?.queued ?? 0;
  return <div className="mt-3">
    <div className={row}>
      <div className="goal-tabs" role="group" aria-label={t("community.views.challenges")}>
        {tabs.map(key => <button key={key} aria-pressed={key === tab} onClick={() => setTab(key)}>
          {t("goals." + key)}{key === "mine" && mine.length > 0 ? " (" + mine.length + ")" : ""}
        </button>)}
      </div>
      <Link className={PRIMARY_BUTTON} to="/community?create=1">{t("goals.create")}</Link>
    </div>
    {(failed || offline) && <p role="alert" className={BODY + " mt-3"}>
      {t(failed ? "goals.loadError" : "goals.offline")}{" "}
      <button className="journal-link" onClick={retry}>{t("common.retry")}</button>
    </p>}
    {loading && <p role="status" className={BODY + " mt-3"}>{t("common.loading")}</p>}
    {tab === "mine" && <>
      {showFilters && <div className="goal-filters" role="group" aria-label={t("goals.filter")}>
        {filters.map(key => <button key={key} aria-pressed={filter === key} onClick={() => setFilter(key)}>
          {t("goals." + key)} ({counts[key]})
        </button>)}
      </div>}
      {(!showFilters || filter !== "groups") && <Rows title="personal" items={personal} />}
      {(!showFilters || filter !== "personal") && <Rows title="groups" items={groups} />}
      {!loading && !failed && !mine.length && <div className="py-8">
        <h4>{t("goals.empty")}</h4>
        <p className={BODY + " mt-2"}>{t("goals.startHint")}</p>
        <button className="journal-link mt-3 text-sm" onClick={() => setTab("find")}>{t("goals.explore")} →</button>
      </div>}
    </>}
    {tab === "finished" && <>
      <Rows items={finished} />
      {!loading && !failed && !finished.length && <p className={BODY + " mt-5"}>{t("goals.noPast")}</p>}
    </>}
    {tab === "find" && <>
      <Rows items={found} title="available" />
      <h4 className="mt-6">{t("goals.templates")}</h4>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">
        {["step_days", "sleep", "workouts", "habit"].map(mode =>
          <Link key={mode} className={SECONDARY_BUTTON} to={"/community?create=1&preset=" + mode}>{t("goals.type." + mode)}</Link>)}
      </div>
      <details className="journal-fold mt-4">
        <summary>{t("goals.byId")}</summary>
        <form className="mt-3 flex gap-2" onSubmit={e => {
          e.preventDefault();
          const id = String(new FormData(e.currentTarget).get("id")).trim();
          if (id) navigate("/community?goal=" + encodeURIComponent(id));
        }}>
          <input name="id" className={INPUT} aria-label={t("social.challengesId")} required />
          <button className={SECONDARY_BUTTON}>{t("social.challengesOpen")}</button>
        </form>
      </details>
    </>}
    {(status?.server || status?.hub || offline) && <Link to="/community?network=1"
      className="journal-link mt-6 inline-block text-sm">
      {t("goals.network")}{queued > 0 ? " · " + t("community.queue", { count: queued }) : ""} →
    </Link>}
  </div>;
}
