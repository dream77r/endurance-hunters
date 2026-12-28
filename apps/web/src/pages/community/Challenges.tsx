import { Pin } from "./TodayChallenges";
import { networkSummary } from "./goals";
import { AwardShare } from "../../components/AwardShare";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest, ApiError } from "../../api";
import { Link } from "../../router";
import type { Club } from "./Groups";
import { SportIcon } from "../../components/StatsIcons";
import { isoDayOffset, journalDate, todayIso } from "../../format";
import { BODY, CARD, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../styles";
import { caption, clubLabel, row, line, field, errorKey, type Profile, type Delivery, type SegmentDelivery, type Run, type BoardControls } from "./shared";

type Contribution = { day: string; distance_m: number; fingerprint: string };
type Candidate = Contribution & {
  id: string; sport: string; start_at: string; status: "available" | "queued" | "sent" | "withdrawing" | "withdrawn" | "rejected";
};
type Challenge = {
  id: string; club: string; club_id?: string; access?: Club["access"]; name: string; sport: string; timezone: string;
  starts_on: string; ends_on: string; target_m: number; joined: boolean; accepting?: boolean;
  my_m: number; total_m: number; earned: boolean; contributions: Contribution[];
  leaderboard: { alias: string; distance_m: number; me: boolean }[];
};
export type Dashboard = { profile: Profile; challenges: Challenge[] };

export function DashboardView({ board, run, status, fail }: BoardControls & { board: Dashboard }) {
  const { t, i18n } = useTranslation();
  const [selected, setSelected] = useState(() => new URLSearchParams(location.search).get("challenge"));
  const group = new URLSearchParams(location.search).get("group");
  const challenges = group ? board.challenges.filter(item => item.club_id === group) : board.challenges;
  const match = challenges.find(c => c.id === selected);
  if (selected && !match) return <div className={row}>
    <p role="status">{t("community.unavailableInvite")}</p>
    <button className={SECONDARY_BUTTON} onClick={() => setSelected(null)}>{t("community.views.challenges")}</button>
  </div>;
  const current = match ?? challenges[0];
  if (!current) return <>
    <p>{t(group ? "groups.emptyChallenges" : "community.empty")}</p>
    <Link className="journal-link" to="/community?view=clubs">{t("groups.createAtClub")} →</Link>
  </>;
  return (
    <>
      {challenges.length > 1 && (
        <label className={field}>{t("community.challenge")}
          <select className={INPUT} value={current.id} onChange={e => setSelected(e.target.value)}>
            {challenges.map(c => <option key={c.id} value={c.id}>
              {clubLabel(c.club, c.club_id, c.access)} · {c.name} · {journalDate(c.starts_on, i18n.language)}
            </option>)}
          </select>
        </label>
      )}
      <ChallengeCard key={current.id} item={current} run={run} status={status} fail={fail} />
      <Link className="journal-link text-sm" to="/community?view=clubs">{t("groups.createAtClub")} →</Link>
    </>
  );
}

function ChallengeCard({ item, run, status, fail }: BoardControls & { item: Challenge }) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const language = i18n.language;
  const path = "/community/challenges/" + encodeURIComponent(item.id);
  const distance = (meters: number) => (meters / 1000).toLocaleString(language) + " " + t("unit.km");
  const sport = t("sport." + item.sport);
  const standings = item.leaderboard;
  let place = 1;
  return (
    <article className={CARD}>
      <header className={row}>
        <div className="flex min-w-0 items-center gap-3">
          <span className="shrink-0 rounded-xl bg-[var(--eh-blush)] p-3 text-[var(--eh-salmon-deep)]">
            <SportIcon sport={item.sport === "cycling" ? "bike" : item.sport === "swimming" ? "swim" : "run"} size={24} />
          </span>
          <div>
            <p className={caption}>{clubLabel(item.club, item.club_id, item.access)} · {sport}</p>
            <h3>{item.name}</h3>
          </div>
        </div>
        <p className={caption}>
          {journalDate(item.starts_on, language)} — {journalDate(item.ends_on, language)} · {item.timezone}
        </p>
      </header>
      {(item.access ?? "open") === "open" ? <details className="my-2">
        <summary className="journal-link cursor-pointer">{t("community.invite")}</summary>
        <input aria-label={t("community.invite")} className={INPUT} readOnly onFocus={e => e.target.select()}
          value={(status.hub ? location.origin : status.server) + "/community?challenge=" + encodeURIComponent(item.id)} />
      </details> : <p className={caption + " mt-2"}>{t("groups.closedChallenge", { name: clubLabel(item.club, item.club_id, item.access) })}</p>}
      {!item.joined ? (
        <div className={row + " mt-5"}>
          <div>
            <strong>{t("community.goal")} · {distance(item.target_m)}</strong>
            <p className={BODY + " mt-1 max-w-xl"}>{t("community.joinHint")}</p>
          </div>
          <button className={PRIMARY_BUTTON} onClick={() => run(
            () => apiRequest(path + "/join", { body: {} }), "community.joined",
          )}>{t("community.join")}</button>
        </div>
      ) : (
        <>
          <div className="my-6 grid gap-6 md:grid-cols-2 md:gap-10">
            <section>
              <h4>{t("community.goal")}</h4>
              <div className="my-2 flex flex-wrap items-baseline gap-2">
                <strong className="text-3xl">{distance(item.my_m)}</strong>
                <span className={BODY}>{t("community.of", { target: distance(item.target_m) })}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-[var(--eh-subtle)]">
                <div className="h-full rounded-full bg-[var(--eh-salmon)]"
                  style={{ width: Math.min(100, 100 * item.my_m / item.target_m) + "%" }} />
              </div>
              <div className={row + " mt-4"}>
                <span>{t("community.clubTotal")}</span>
                <strong>{distance(item.total_m)}</strong>
              </div>
              {item.earned && (
                <div className="mt-3 flex flex-wrap items-center gap-3">
                <strong className="inline-flex items-center gap-2 rounded-xl bg-[var(--eh-blush)] px-3 py-2">
                  <svg width="18" height="21" viewBox="0 0 22 26" fill="none" aria-hidden="true"
                    stroke="var(--eh-salmon-deep)" strokeWidth="1.8" strokeLinejoin="round">
                    <path d="m5 15-2 9 5-2 3 3 3-3 5 2-2-9" /><circle cx="11" cy="10" r="8.5" />
                    <path d="m7 10 2.5 3 5-6" />
                  </svg>
                  {t("community.earned")}
                </strong>
                <AwardShare title={t("community.earned")} headline={distance(item.my_m)}
                  scene={item.sport === "cycling" ? "ride" : item.sport === "swimming" ? "swim" : "run"}
                  caption={t("award.challenge", { sport })} />
                </div>
              )}
            </section>
            <section>
              <h4 className="mb-2">{t("community.ranking")}</h4>
              {!standings.length && <p className={BODY}>{t("community.noResults")}</p>}
              <ol className="max-h-60 overflow-y-auto">
                {standings.map((entry, index) => {
                  if (index && entry.distance_m !== standings[index - 1].distance_m) place = index + 1;
                  return (
                    <li key={entry.alias} className={"flex items-baseline gap-3 rounded-lg px-3 py-2 " +
                      (entry.me ? "bg-[var(--eh-blush)] font-bold" : "")}>
                      <span className={caption}>{place}</span>
                      <span>{entry.alias}{entry.me && " · " + t("community.you")}</span>
                      <strong className="ml-auto shrink-0">{distance(entry.distance_m)}</strong>
                    </li>
                  );
                })}
              </ol>
            </section>
          </div>
          <Pin item={networkSummary(item)} />
          {item.accepting === false && <p className={BODY}>{t("community.closed")}</p>}
          <button className={SECONDARY_BUTTON} onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
            {t("community.activities")}
            <span className="ml-3" aria-hidden="true">{expanded ? "−" : "+"}</span>
          </button>
          {expanded && <Workouts item={item} path={path} run={run} fail={fail} deliveries={status.deliveries} />}
        </>
      )}
    </article>
  );
}

type WorkoutProps = { item: Challenge; path: string; run: Run; fail: (error: unknown) => void; deliveries?: Delivery[] };
type Workout = Contribution & { status: Candidate["status"]; id?: string; start_at?: string };

function WorkoutDetails({ day, distance_m, sport, start_at }: {
  day: string | null; distance_m: number | null; sport: string | null; start_at?: string | null;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  return (
    <div>
      <span>{[day && journalDate(day, locale), sport && t("sport." + sport),
        distance_m != null && distance_m.toLocaleString(locale) + " " + t("unit.m")].filter(Boolean).join(" · ")}</span>
      {start_at && <p className={caption}>{t("community.localStart")} · <time dateTime={start_at}>
        {new Date(start_at).toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}
      </time></p>}
    </div>
  );
}

function Confirmation({ consent, segment, confirm, cancel }: { consent?: string; segment?: boolean; confirm: () => void; cancel: () => void }) {
  const { t } = useTranslation();
  return <div className="w-full rounded-xl bg-[var(--eh-subtle)] p-4">
    <p className={BODY}>{consent ?? t(segment ? "segments.withdrawHint" : "community.withdrawHint")}</p>
    <div className="mt-3 flex flex-wrap gap-3">
      <button className={PRIMARY_BUTTON} onClick={confirm}>{t(consent ? "community.send" : segment ? "segments.confirmWithdraw" : "community.confirmWithdraw")}</button>
      <button className="journal-link" onClick={cancel}>{t("common.cancel")}</button>
    </div>
  </div>;
}

export function DeliveryQueue({ deliveries, run }: { deliveries: (Delivery | SegmentDelivery)[]; run: Run }) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<string>();
  return (
    <section className={CARD}>
      <h3 className="mb-2">{t(deliveries[0]?.status === "sent" ? "community.previouslySent" : "community.pendingChanges")}</h3>
      {deliveries.map(job => {
        const segment = "segment_id" in job;
        const key = (segment ? "segments/" + encodeURIComponent(job.segment_id) + "/attempts/"
          : "challenges/" + encodeURIComponent(job.challenge_id) + "/contributions/") + encodeURIComponent(job.fingerprint);
        return <div key={key} className={line}>
          <div>
            <strong>{segment ? [t("segments.segment"), job.name].filter(Boolean).join(" · ")
              : [job.club, job.name].filter(Boolean).join(" · ") || t("community.challenge")}</strong>
            {(segment || !job.day) && <span className={caption}> · #{job.fingerprint.slice(0, 8)}</span>}
            {!segment && <WorkoutDetails {...job} />}
          </div>
          <span className={caption}>{t("community." + job.status)}</span>
          {job.status !== "withdrawing" && (choice === key ? (
            <Confirmation segment={segment} cancel={() => setChoice(undefined)} confirm={() => {
              setChoice(undefined);
              void run(() => apiRequest("/community/" + key, { method: "DELETE" }));
            }} />
          ) : <button className="journal-link" onClick={() => setChoice(key)}>{t("community.withdraw")}</button>)}
        </div>;
      })}
    </section>
  );
}

function Workouts({ item, path, run, fail, deliveries }: WorkoutProps) {
  const { t } = useTranslation();
  const [activities, setActivities] = useState<Candidate[]>();
  const [pending, setPending] = useState<Record<string, Workout>>({});
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [choice, setChoice] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setChoice(undefined);
    setError("");
    apiRequest<{ activities: Candidate[] }>(path + "/candidates", { signal })
      .then(data => {
        if (signal.aborted) return;
        setPending({});
        setActivities(data.activities);
      })
      .catch(e => {
        if (signal.aborted) return;
        if (e instanceof ApiError && e.status === 403) fail(e);
        else setError(errorKey(e));
      });
    return () => controller.abort();
  }, [item, path, retry]);

  // A profile can withdraw results originally published by a different diary.
  const queued = new Set(deliveries?.filter(d => d.challenge_id === item.id).map(d => d.fingerprint));
  const rows = new Map<string, Workout>();
  const starts = new Set<string>();
  const duplicates = new Set<string>();
  for (const c of activities ?? []) {
    // Distinct recordings can have the same start and fingerprint but different distances.
    if (!queued.has(c.fingerprint) && !pending[c.fingerprint]) {
      if (starts.has(c.fingerprint)) duplicates.add(c.fingerprint);
      starts.add(c.fingerprint);
      rows.set(c.status === "available" || c.status === "rejected" ? c.id : c.fingerprint, c);
    }
  }
  for (const c of item.contributions) {
    if (!queued.has(c.fingerprint) && !rows.has(c.fingerprint)) rows.set(c.fingerprint, { ...c, status: "sent" });
  }
  for (const c of Object.values(pending)) if (!queued.has(c.fingerprint)) rows.set(c.fingerprint, c);
  return (
    <section className="mt-4">
      <p className={BODY + " mb-3"}>{t("community.eligible")}</p>
      {error ? <div className={row}>
        <p role="alert">{t(error)}</p>
        <button className={SECONDARY_BUTTON} onClick={() => setRetry(value => value + 1)}>{t("common.retry")}</button>
      </div> : !activities ? <p role="status">{t("common.loading")}</p> :
        !rows.size && !queued.size ? <p>{t("community.noActivities")}</p> : null}
      {Array.from(rows.entries()).map(([key, { day, distance_m, fingerprint, status, id, start_at }]) => {
        const share = status === "available";
        return (
          <div key={key} className={line}>
            <div>
              <WorkoutDetails day={day} distance_m={distance_m} sport={item.sport} start_at={start_at} />
              {id && <a className="journal-link text-xs" target="_blank" rel="noreferrer"
                href={"/pro?activity=" + encodeURIComponent(id)}>
                {t("community.diary")}{duplicates.has(fingerprint) && " · " + id.slice(0, 8)} ↗
              </a>}
            </div>
            {!share && <span className={caption}>{t("community." + status)}</span>}
            {status !== "rejected" && status !== "withdrawn" && status !== "withdrawing" && (choice === key ? (
              <Confirmation consent={share ? t("community.consent", { club: clubLabel(item.club, item.club_id, item.access), name: item.name }) : undefined}
                cancel={() => setChoice(undefined)} confirm={() => {
                  setChoice(undefined);
                  void run(async () => {
                    const response = await apiRequest<{ queued?: boolean }>(
                      share ? path + "/share" : path + "/contributions/" + encodeURIComponent(fingerprint),
                      share ? { body: { activity_id: id, consent: true, day, distance_m, fingerprint } }
                        : { method: "DELETE" },
                    );
                    if (response.queued) {
                      setPending(old => ({ ...old, [fingerprint]: {
                        day, distance_m, fingerprint, start_at, status: share ? "queued" : "withdrawing",
                      } }));
                    }
                  });
                }} />
            ) : <button className="journal-link" onClick={() => setChoice(key)}>
              {t(share ? "community.share" : "community.withdraw")}
            </button>)}
          </div>
        );
      })}
    </section>
  );
}

export function NewChallenge({ run, club }: { run: Run; club: Club }) {
  const { t } = useTranslation();
  const today = todayIso();
  return (
    <details className="journal-fold">
      <summary>{t("community.create")}</summary>
      <p className={BODY}>{t((club.access ?? "open") === "open" ? "groups.challenge" : "groups.closedChallenge", { name: clubLabel(club.name, club.id, club.access) })}</p>
      <form className="mt-3 grid gap-4 sm:grid-cols-2" onSubmit={e => {
        e.preventDefault();
        const form = e.currentTarget;
        const data = new FormData(form);
        const value = (key: string) => String(data.get(key)).trim();
        void run(async () => {
          const path = "/community/groups/" + encodeURIComponent(club.id) + "/challenges";
          await apiRequest(path, { body: {
            name: value("name"), sport: value("sport"), target_m: Number(value("target")),
            starts_on: value("start"), ends_on: value("end"), timezone: value("zone"),
          } });
          form.reset();
          form.closest("details")?.removeAttribute("open");
        }, (club.access ?? "open") === "open" ? "community.created" : "groups.added", { 409: "community.duplicate" });
      }}>
        <label className={field}>{t("community.challenge")}<input className={INPUT} name="name" required maxLength={96} /></label>
        <label className={field}>{t("community.sport")}
          <select className={INPUT} name="sport">
            {["running", "cycling", "swimming"].map(sport => <option key={sport} value={sport}>{t("sport." + sport)}</option>)}
          </select>
        </label>
        <label className={field}>{t("community.meters")}
          <input className={INPUT} type="number" name="target" required min={1} max={100000000} />
        </label>
        <label className={field}>{t("community.start")}<input className={INPUT} name="start" type="date" required defaultValue={today} /></label>
        <label className={field}>{t("community.end")}<input className={INPUT} name="end" type="date" required defaultValue={isoDayOffset(today, 6)} /></label>
        <label className={field}>{t("social.clubsTimezone")}
          <input className={INPUT} name="zone" required maxLength={64} defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone} />
        </label>
        <button className={PRIMARY_BUTTON + " self-end"}>{t("community.publish")}</button>
      </form>
    </details>
  );
}
