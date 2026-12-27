import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { apiRequest, ApiError } from "../api";
import { SportIcon } from "../components/StatsIcons";
import { isoDayOffset, journalDate, todayIso } from "../format";
import { Link } from "../router";
import { BODY, CARD, INPUT, LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";

type Profile = { id: string; alias: string };
type Account = { profile: Profile | null; devices: { id: string; label: string; created_at: string }[] };
type Delivery = {
  challenge_id: string; fingerprint: string; status: "queued" | "withdrawing";
  start_at: string | null; day: string | null; distance_m: number | null;
  sport: string | null; club: string | null; name: string | null;
};
type Status = {
  server: string | null; hub: boolean; connected: boolean; pending: boolean;
  queued: number; profile: Profile | null; deliveries?: Delivery[];
};
type Contribution = { day: string; distance_m: number; fingerprint: string };
type Candidate = Contribution & {
  id: string; sport: string; start_at: string; status: "available" | "queued" | "sent" | "withdrawing" | "withdrawn" | "rejected";
};
type Challenge = {
  id: string; club: string; name: string; sport: string; timezone: string;
  starts_on: string; ends_on: string; target_m: number; joined: boolean;
  my_m: number; total_m: number; earned: boolean; contributions: Contribution[];
  leaderboard: { alias: string; distance_m: number; me: boolean }[];
};
type Dashboard = { profile: Profile; challenges: Challenge[] };
type Code = { user_code: string; expires_in: number };
type Run = (action?: () => Promise<unknown>, message?: string, errors?: Record<number, string>) => Promise<void>;

type Controls = { run: Run; status: Status };
type BoardControls = Controls & { fail: (error: unknown) => void };

const row = "flex flex-wrap items-center justify-between gap-3";
const line = row + " border-t border-[var(--eh-border)] py-2";
const caption = "text-xs text-[var(--eh-ink-2)]";
const field = LABEL + " grid min-w-0 gap-1";

function errorKey(error: unknown, overrides?: Record<number, string>) {
  if (!(error instanceof ApiError)) return "community.unavailable";
  const defaults: Record<number, string> = {
    403: "community.revoked", 409: "community.conflict", 410: "community.withdrawn",
    422: "community.invalid", 429: "community.limit", 503: "community.unavailable",
  };
  return overrides?.[error.status] ?? defaults[error.status] ?? "errors.default";
}

export function CommunityPage({ hasSession }: { hasSession: boolean }) {
  const { t } = useTranslation();
  return (
    <main className="journal-page">
      <header className={row}>
        <h2>{t("nav.community")}</h2>
        {hasSession && <Link className="journal-link" to="/clubs">{t("community.local")} →</Link>}
      </header>
      {hasSession ? <Community /> : <p className="mt-4">{t("common.loginRequired")}</p>}
    </main>
  );
}

function Community() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status>();
  const [account, setAccount] = useState<Account>();
  const [board, setBoard] = useState<Dashboard>();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(true);

  function fail(error: unknown, errors?: Record<number, string>) {
    if (error instanceof ApiError && error.status === 403) setBoard(undefined);
    setError(errorKey(error, errors));
  }

  async function refresh(signal?: AbortSignal, localOnly = false) {
    const state = await apiRequest<Status>("/community/status", { signal });
    const hub = state.hub ? await apiRequest<Account>("/community-hub/account", { signal }) : undefined;
    if (signal?.aborted) return;
    setStatus(state);
    setAccount(hub);
    if (state.hub ? hub?.profile : state.connected) {
      const identity = hub?.profile ?? state.profile;
      // Keep the open board during outages, but never across profiles.
      setBoard(old => old?.profile.id === identity?.id ? old : undefined);
      if (localOnly) return;
      const next = await apiRequest<Dashboard>("/community/dashboard", { signal });
      if (!signal?.aborted) setBoard(next);
    } else {
      setBoard(undefined);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal)
      .catch(e => { if (!controller.signal.aborted) fail(e); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, []);

  const run: Run = async (action, message, errors) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      try {
        await action?.();
      } catch (e) {
        fail(e, errors);
        // A failed sync may still have updated local withdrawals or changed the active profile.
        if (e instanceof ApiError && (e.status === 503 || e.status === 403)) await refresh(undefined, true);
        return;
      }
      await refresh();
      if (message) setNotice(message);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const profile = board?.profile ?? account?.profile ?? status?.profile;
  const connected = status?.hub ? !!account?.profile : status?.connected;
  return (
    <fieldset className="mt-4 grid min-w-0 gap-4" disabled={busy} aria-busy={busy}>
      {error && <div className={row}>
        <p role="alert" className="text-sm text-[var(--eh-error)]">{t(error)}</p>
        <button className={SECONDARY_BUTTON} onClick={() => run()}>{t("common.retry")}</button>
      </div>}
      {!status && busy && <p role="status">{t("common.loading")}</p>}
      {notice && <p role="status" className={BODY}>{t(notice)}</p>}
      {status && <>
        {connected && <div className={row}>
          <div className="min-w-0">
            <strong>{profile?.alias}</strong>
            {status.server && <span className={caption}> · {status.server}</span>}
            {status.queued > 0 && <p role="status" className={BODY}>{t("community.queue", { count: status.queued })}</p>}
          </div>
          <button className={SECONDARY_BUTTON} onClick={() => run(
            () => apiRequest("/community/sync", { body: {} }), "community.updated",
          )}>{t("community.sync")}</button>
        </div>}
        {account ? <HubAccount key={"account-" + account.profile?.id} account={account} run={run} />
          : <Connection key={status.server} status={status} run={run} revoked={error === "community.revoked"} />}
        {connected && !!status.deliveries?.length && (
          <DeliveryQueue key={"deliveries-" + profile?.id} deliveries={status.deliveries} run={run} />
        )}
        {board && <DashboardView key={board.profile.id} board={board} run={run} status={status} fail={fail} />}
        {account?.profile && <NewChallenge key={"new-" + account.profile.id} run={run} />}
      </>}
    </fieldset>
  );
}

function Connection({ status, run, revoked }: Controls & { revoked: boolean }) {
  const { t } = useTranslation();
  const [label, setLabel] = useState("");
  const [code, setCode] = useState<Code>();
  const [manual, setManual] = useState(false);
  if (!status.server) return <p className={BODY}>{t("community.disabled")}</p>;
  const hubLink = <a className="journal-link" href={status.server + "/community"} target="_blank" rel="noreferrer">
    {t("community.openHub", { server: status.server })} ↗
  </a>;
  const warning = (revoked || manual) && <div className={BODY} role="status">
    <p>{t("community.manualWithdrawal")}</p>{hubLink}
  </div>;
  if (status.connected) return (
    <>
      {warning}
      <details className="journal-fold">
        <summary>{t("community.connection")}</summary>
        <p className={BODY}>{t("community.disconnectHint")}</p>
        <button className={SECONDARY_BUTTON + " mt-3"} onClick={() => run(async () => {
          const result = await apiRequest<{ manual_withdrawal?: boolean }>("/community/connection", { method: "DELETE" });
          setManual(!!result.manual_withdrawal);
          setCode(undefined);
        }, "community.disconnected")}>{t("community.disconnect")}</button>
      </details>
    </>
  );
  return (
    <section className={CARD + " grid gap-4"}>
      {warning}
      <h3>{t("community.connect")}</h3>
      <p className={BODY}>{t("community.connectHint", { server: status.server })}</p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={e => {
        e.preventDefault();
        void run(async () => {
          const next = await apiRequest<Code>("/community/connect", { body: { label: label.trim() } });
          setCode(next);
          setManual(false);
        });
      }}>
        <label className={field}>{t("community.device")}
          <input className={INPUT} required maxLength={64} value={label} onChange={e => setLabel(e.target.value)} />
        </label>
        <button disabled={!label.trim()} className={code ? SECONDARY_BUTTON : PRIMARY_BUTTON}>
          {t(status.pending ? "community.newCode" : "community.requestCode")}
        </button>
      </form>
      {(code || status.pending) && <div className="grid justify-items-start gap-2">
        {code && <>
          <strong className="select-all text-2xl tracking-widest" role="status">{code.user_code}</strong>
          <p className={BODY}>{t("community.valid", { minutes: Math.ceil(code.expires_in / 60) })}</p>
        </>}
        {hubLink}
        <p className={BODY}>{t("community.confirmHint")}</p>
        <button className={PRIMARY_BUTTON} onClick={() => run(
          () => apiRequest("/community/claim", { body: {} }), "community.linked",
          { 409: "community.pending", 410: "community.expired" },
        )}>{t("community.claim")}</button>
      </div>}
    </section>
  );
}

function HubAccount({ account, run }: { account: Account; run: Run }) {
  const { t, i18n } = useTranslation();
  const [alias, setAlias] = useState(account.profile?.alias ?? "");
  const [code, setCode] = useState("");
  const edit = <form className="grid justify-items-start gap-3" onSubmit={e => {
    e.preventDefault();
    void run(() => apiRequest("/community-hub/profile", { body: { alias: alias.trim() } }),
      "common.saved", { 409: "community.taken" });
  }}>
    <p className={BODY}>{t("community.aliasHint")}</p>
    <label className={field}>{t("community.alias")}
      <input className={INPUT} required minLength={2} maxLength={32} pattern="[^@]+"
        value={alias} onChange={e => setAlias(e.target.value)} />
    </label>
    <button className={PRIMARY_BUTTON} disabled={alias.trim().length < 2}>
      {t(account.profile ? "common.save" : "community.createProfile")}
    </button>
  </form>;
  if (!account.profile) return <section className={CARD}>
    <h3 className="mb-2">{t("community.createProfile")}</h3>{edit}
  </section>;
  return (
    <details className="journal-fold">
      <summary>{t("community.devices")}</summary>
      <form className="grid gap-3 pb-4" onSubmit={e => {
        e.preventDefault();
        void run(async () => {
          await apiRequest("/community-hub/approve", { body: { user_code: code } });
          setCode("");
        }, "community.approved", { 404: "community.invalidCode", 410: "community.invalidCode" });
      }}>
        <p className={BODY}>{t("community.approveHint")}</p>
        <div className="flex flex-wrap items-end gap-3">
          <label className={field}>{t("community.code")}
            <input className={INPUT} autoComplete="off" value={code} required pattern="[A-Z0-9]{10}" maxLength={10}
              onChange={e => setCode(e.target.value.trim().toUpperCase())} />
          </label>
          <button className={PRIMARY_BUTTON} disabled={!/^[A-Z0-9]{10}$/.test(code)}>{t("community.approve")}</button>
        </div>
      </form>
      {account.devices.map(device => <div className={line} key={device.id}>
        <div><strong>{device.label}</strong> · {journalDate(device.created_at, i18n.language)}</div>
        <button className={SECONDARY_BUTTON} onClick={() => run(
          () => apiRequest("/community-hub/devices/" + encodeURIComponent(device.id), { method: "DELETE" }),
          "community.revokedDevice",
        )}>{t("community.revoke")}</button>
      </div>)}
      <details className="border-t border-[var(--eh-border)]">
        <summary className="cursor-pointer py-3 font-semibold">{t("community.editAlias")}</summary>
        {edit}
      </details>
    </details>
  );
}

function DashboardView({ board, run, status, fail }: BoardControls & { board: Dashboard }) {
  const { t, i18n } = useTranslation();
  const [selected, setSelected] = useState(() => new URLSearchParams(location.search).get("challenge"));
  const { challenges } = board;
  const current = challenges.find(c => c.id === selected) ?? challenges[0];
  if (!current) return <p>{t("community.empty")}</p>;
  return (
    <>
      {challenges.length > 1 && (
        <label className={field}>{t("community.challenge")}
          <select className={INPUT} value={current.id} onChange={e => setSelected(e.target.value)}>
            {challenges.map(c => <option key={c.id} value={c.id}>
              {c.club} · {c.name} · {journalDate(c.starts_on, i18n.language)}
            </option>)}
          </select>
        </label>
      )}
      <ChallengeCard key={current.id} item={current} run={run} status={status} fail={fail} />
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
            <p className={caption}>{item.club} · {sport}</p>
            <h3>{item.name}</h3>
          </div>
        </div>
        <p className={caption}>
          {journalDate(item.starts_on, language)} — {journalDate(item.ends_on, language)} · {item.timezone}
        </p>
      </header>
      <details className="my-2">
        <summary className="journal-link cursor-pointer">{t("community.invite")}</summary>
        <input aria-label={t("community.invite")} className={INPUT} readOnly onFocus={e => e.target.select()}
          value={(status.hub ? location.origin : status.server) + "/community?challenge=" + encodeURIComponent(item.id)} />
      </details>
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
                <strong className="mt-3 inline-flex items-center gap-2 rounded-xl bg-[var(--eh-blush)] px-3 py-2">
                  <svg width="18" height="21" viewBox="0 0 22 26" fill="none" aria-hidden="true"
                    stroke="var(--eh-salmon-deep)" strokeWidth="1.8" strokeLinejoin="round">
                    <path d="m5 15-2 9 5-2 3 3 3-3 5 2-2-9" /><circle cx="11" cy="10" r="8.5" />
                    <path d="m7 10 2.5 3 5-6" />
                  </svg>
                  {t("community.earned")}
                </strong>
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

function Confirmation({ consent, confirm, cancel }: { consent?: string; confirm: () => void; cancel: () => void }) {
  const { t } = useTranslation();
  return <div className="w-full rounded-xl bg-[var(--eh-subtle)] p-4">
    <p className={BODY}>{consent ?? t("community.withdrawHint")}</p>
    <div className="mt-3 flex flex-wrap gap-3">
      <button className={PRIMARY_BUTTON} onClick={confirm}>{t(consent ? "community.send" : "community.confirmWithdraw")}</button>
      <button className="journal-link" onClick={cancel}>{t("common.cancel")}</button>
    </div>
  </div>;
}

function DeliveryQueue({ deliveries, run }: { deliveries: Delivery[]; run: Run }) {
  const { t } = useTranslation();
  const [choice, setChoice] = useState<string>();
  return (
    <section className={CARD}>
      <h3 className="mb-2">{t("community.pendingChanges")}</h3>
      {deliveries.map(job => {
        const key = job.challenge_id + "/" + job.fingerprint;
        return <div key={key} className={line}>
          <div>
            <strong>{[job.club, job.name].filter(Boolean).join(" · ") || t("community.challenge")}</strong>
            {!job.day && <span className={caption}> · #{job.fingerprint.slice(0, 8)}</span>}
            <WorkoutDetails {...job} />
          </div>
          <span className={caption}>{t("community." + job.status)}</span>
          {job.status === "queued" && (choice === key ? (
            <Confirmation cancel={() => setChoice(undefined)} confirm={() => {
              setChoice(undefined);
              void run(() => apiRequest("/community/challenges/" + encodeURIComponent(job.challenge_id)
                + "/contributions/" + encodeURIComponent(job.fingerprint), { method: "DELETE" }));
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
              <Confirmation consent={share ? t("community.consent", { club: item.club, name: item.name }) : undefined}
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

function NewChallenge({ run }: { run: Run }) {
  const { t } = useTranslation();
  const today = todayIso();
  return (
    <details className="journal-fold">
      <summary>{t("community.create")}</summary>
      <p className={BODY}>{t("community.public")}</p>
      <form className="mt-3 grid gap-4 sm:grid-cols-2" onSubmit={e => {
        e.preventDefault();
        const form = e.currentTarget;
        const data = new FormData(form);
        const value = (key: string) => String(data.get(key)).trim();
        void run(async () => {
          await apiRequest("/community-hub/challenges", { body: {
            club: value("club"), name: value("name"), sport: value("sport"), target_m: Number(value("target")),
            starts_on: value("start"), ends_on: value("end"), timezone: value("zone"),
          } });
          form.reset();
          form.closest("details")?.removeAttribute("open");
        }, "community.created", { 409: "community.duplicate" });
      }}>
        <label className={field}>{t("community.club")}<input className={INPUT} name="club" required maxLength={64} /></label>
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
