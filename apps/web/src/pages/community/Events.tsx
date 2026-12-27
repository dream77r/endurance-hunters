import { Fragment, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../../api";
import { Link } from "../../router";
import { BODY, CARD, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../styles";
import type { Club } from "./Groups";
import { caption, clubLabel, ConfirmAction, field, line, row, type Run } from "./shared";

export type Session = {
  id: string; starts_at: string; sport: string; place: string; capacity: number; count: number;
  joined: boolean; attended: boolean; participants: { id: string; alias: string; attended: boolean }[];
};

export function Events({ clubs, run }: { clubs: Club[]; run: Run }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState(new URLSearchParams(location.search).get("group"));
  const club = selected ? clubs.find(c => c.id === selected) : clubs[0];
  const [, update] = useState(0);
  const now = Date.now();
  const sessions = [...(club?.events ?? [])].sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  const upcoming = sessions.filter(s => Date.parse(s.starts_at) > now);
  const past = sessions.filter(s => Date.parse(s.starts_at) <= now).reverse();
  const next = upcoming[0]?.starts_at;
  useEffect(() => {
    if (!next) return;
    const tick = () => update(value => value + 1);
    // Reschedule distant sessions before the browser timer's signed 32-bit limit.
    const interval = Math.min(2_147_483_647, Math.max(1, Date.parse(next) - Date.now()));
    const timer = window.setTimeout(tick, interval);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [next, now]);
  if (!club) return <div className={CARD}>
    <p className={BODY}>{t(selected ? "groups.changed" : "events.noClubs")}</p>
    <Link className="journal-link" to="/community?view=clubs">{t("groups.find")} →</Link>
  </div>;
  const owner = club.role === "owner";
  return <>
    {clubs.length > 1 ? <label className={field}>{t("events.club")}
      <select className={INPUT} value={club.id} onChange={e => setSelected(e.target.value)}>
        {clubs.map(c => <option key={c.id} value={c.id}>{clubLabel(c.name, c.id, c.access)}</option>)}
      </select>
    </label> : <h3>{clubLabel(club.name, club.id, club.access)}</h3>}
    {owner && <NewEvent key={club.id} club={club} run={run} />}
    <p className={BODY}>{t("events.intro", { zone: Intl.DateTimeFormat().resolvedOptions().timeZone })}</p>
    {!upcoming.length && <p>{t("events.empty")}</p>}
    {[...upcoming, ...past].map(item => <Fragment key={item.id}>
      {item === past[0] && <h3>{t("events.past")}</h3>}
      <EventCard item={item} owner={owner} run={run} past={Date.parse(item.starts_at) <= now} />
    </Fragment>)}
  </>;
}

function NewEvent({ club, run }: { club: Club; run: Run }) {
  const { t } = useTranslation();
  return <details className="journal-fold">
    <summary>{t("events.new")}</summary>
    <p className={BODY}>{t("events.newHint", { club: clubLabel(club.name, club.id, club.access) })}</p>
    <form className="mt-3 grid gap-4 sm:grid-cols-2" onSubmit={e => {
      e.preventDefault();
      const form = e.currentTarget;
      const data = new FormData(form);
      const starts_at = new Date(String(data.get("starts_at"))).toISOString();
      void run(async () => {
        await apiRequest("/community/groups/" + encodeURIComponent(club.id) + "/events", { body: {
          starts_at, sport: data.get("sport"), place: String(data.get("place")).trim(), capacity: Number(data.get("capacity")),
        } });
        form.reset();
        form.closest("details")?.removeAttribute("open");
      }, "events.created", { 422: "events.invalid" });
    }}>
      <label className={field}>{t("community.sport")}
        <select className={INPUT} name="sport">
          {["running", "cycling", "swimming"].map(s => <option key={s} value={s}>{t("sport." + s)}</option>)}
        </select>
      </label>
      <label className={field}>{t("events.start")}<input className={INPUT + " min-w-0"} type="datetime-local" name="starts_at" required /></label>
      <label className={field}>{t("events.place")}<input className={INPUT} name="place" required maxLength={200} /></label>
      <label className={field}>{t("events.capacity")}<input className={INPUT} name="capacity" type="number"
        min={1} max={500} defaultValue={20} required /></label>
      <button className={PRIMARY_BUTTON}>{t("events.create")}</button>
    </form>
  </details>;
}

function EventCard({ item, owner, past, run }: { item: Session; owner: boolean; past: boolean; run: Run }) {
  const { t, i18n } = useTranslation();
  const path = "/community/events/" + encodeURIComponent(item.id);
  const full = item.count >= item.capacity;
  return <article className={CARD + " grid gap-3"}>
    <header className={row}>
      <div>
        <p className={caption}>{t("sport." + item.sport)} · <time dateTime={item.starts_at}>
          {new Date(item.starts_at).toLocaleString(i18n.language, { dateStyle: "medium", timeStyle: "short" })}
        </time></p>
        <h3>{item.place}</h3>
      </div>
      <strong>{t("events.number", { count: item.count, capacity: item.capacity })}</strong>
    </header>
    {!past ? <div className={row}>
      <button className={item.joined ? SECONDARY_BUTTON : PRIMARY_BUTTON} disabled={!item.joined && full}
        onClick={() => run(() => apiRequest(path + (item.joined ? "/leave" : "/join"), { body: {} }),
          item.joined ? "events.left" : "events.joined", { 409: "events.changed" })}>
        {t(item.joined ? "events.leave" : full ? "events.full" : "events.join")}
      </button>
      {owner && <ConfirmAction label={t("events.cancel")} hint={t("events.cancelHint")}
        confirm={t("events.confirm")} onConfirm={() => run(() => apiRequest(path + "/cancel", { body: {} }), "events.cancelled")} />}
    </div> : item.joined && <p className={BODY}>{t(item.attended ? "events.attended" : "events.unmarked")}</p>}
    {owner && <details>
      <summary className="journal-link cursor-pointer">{t("events.participants")}</summary>
      {!item.participants.length && <p className={BODY}>{t("events.none")}</p>}
      {item.participants.map(person => <div key={person.id} className={line}>
        <span>{person.alias}{person.attended && " ✓"}</span>
        {past && <button className={SECONDARY_BUTTON} onClick={() => run(() => apiRequest(path + "/attendance",
          { body: { profile_id: person.id, attended: !person.attended } }), "common.saved")}>
          {t(person.attended ? "events.undo" : "events.mark")}</button>}
      </div>)}
    </details>}
  </article>;
}
