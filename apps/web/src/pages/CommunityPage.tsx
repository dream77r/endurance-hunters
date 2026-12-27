import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest, ApiError } from "../api";
import { Link } from "../router";
import { BODY, SECONDARY_BUTTON } from "../styles";
import { HubAccount, Connection } from "./community/Connection";
import { DeliveryQueue, DashboardView, NewChallenge, type Dashboard } from "./community/Challenges";
import { Groups, type GroupData } from "./community/Groups";
import { Segments, type SegmentData } from "./community/Segments";
import { caption, row, errorKey, type Account, type Delivery, type SegmentDelivery, type Status, type Run } from "./community/shared";

const views = ["challenges", "clubs", "events", "stats", "segments"] as const;
type View = typeof views[number];
type Panel = { profileId?: string } & (
  | { type: "challenges"; data: Dashboard }
  | { type: "groups"; data: GroupData }
  | { type: "segments"; data: SegmentData }
);

function subscribe(update: () => void) {
  window.addEventListener("popstate", update);
  return () => window.removeEventListener("popstate", update);
}

export function CommunityPage({ hasSession }: { hasSession: boolean }) {
  const { t } = useTranslation();
  const search = useSyncExternalStore(subscribe, () => location.search, () => "");
  const params = new URLSearchParams(search);
  const view = views.find(v => v === params.get("view")) ?? "challenges";
  return (
    <main className="journal-page">
      <header className={row}>
        <h2>{t("nav.community")}</h2>
        {hasSession && <Link className="journal-link" to="/clubs">{t("community.local")} →</Link>}
      </header>
      {hasSession ? <Community key={search} view={view} /> : <p className="mt-4">{t("common.loginRequired")}</p>}
    </main>
  );
}

function Community({ view }: { view: View }) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<Status>();
  const [account, setAccount] = useState<Account>();
  const [panel, setPanel] = useState<Panel>();
  const [sent, setSent] = useState<(Delivery | SegmentDelivery)[]>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(true);
  const lifetime = useRef<AbortSignal | null>(null);

  function fail(error: unknown, errors?: Record<number, string>) {
    if (error instanceof ApiError && error.status === 403) setPanel(undefined);
    setError(errorKey(error, errors));
  }

  async function refresh(signal: AbortSignal, localOnly = false) {
    if (signal.aborted) return;
    const state = await apiRequest<Status>("/community/status", { signal });
    const hub = state.hub ? await apiRequest<Account>("/community-hub/account", { signal }) : undefined;
    if (signal.aborted) return;
    setStatus(state);
    setSent([]);
    setAccount(hub);
    if (state.hub ? hub?.profile : state.connected) {
      const identity = hub?.profile ?? state.profile;
      // Keep the open board during outages, but never across profiles.
      const profileId = identity?.id;
      setPanel(old => old?.profileId === profileId ? old : undefined);
      if (localOnly) return;
      try {
        if (view === "challenges") {
          const data = await apiRequest<Dashboard>("/community/dashboard", { signal });
          if (!signal.aborted) setPanel({ type: "challenges", profileId, data });
        } else if (view === "segments") {
          const data = await apiRequest<SegmentData>("/community/segments", { signal });
          if (!signal.aborted) setPanel({ type: "segments", profileId, data });
        } else {
          const data = await apiRequest<GroupData>("/community/groups", { signal });
          if (!signal.aborted) setPanel({ type: "groups", profileId, data });
        }
      } catch (e) {
        if (!signal.aborted && !state.hub && e instanceof ApiError && e.status === 503) {
          const list = await apiRequest<(Delivery | SegmentDelivery)[]>("/community/published", { signal });
          if (!signal.aborted && Array.isArray(list)) setSent(list);
        }
        throw e;
      }
    } else {
      setPanel(undefined);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller.signal;
    refresh(controller.signal)
      .catch(e => { if (!controller.signal.aborted) fail(e); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, []);

  const run: Run = async (action, message, errors) => {
    const signal = lifetime.current;
    if (busy || !signal || signal.aborted) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      try {
        await action?.();
      } catch (e) {
        fail(e, errors);
        // A failed sync may still have updated local withdrawals or changed the active profile.
        if (e instanceof ApiError && (e.status === 503 || e.status === 403)) await refresh(signal, true);
        return;
      }
      await refresh(signal);
      if (message) setNotice(message);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const profile = panel?.type === "challenges" ? panel.data.profile : account?.profile ?? status?.profile;
  const deliveries = [...(status?.deliveries ?? []), ...(status?.segment_deliveries ?? [])];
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
        {connected && <nav aria-label={t("nav.community")} className="community-tabs community-views">
          {views.map(item => <Link key={item} to={item === "challenges" ? "/community" : "/community?view=" + item}
            aria-current={view === item ? "page" : undefined}>{t("community.views." + item)}</Link>)}
        </nav>}
        {connected && deliveries.length > 0 && (
          <DeliveryQueue key={"deliveries-" + profile?.id} deliveries={deliveries} run={run} />
        )}
        {connected && sent.length > 0 && <DeliveryQueue key={"sent-" + profile?.id} deliveries={sent} run={run} />}
        {connected && !!status.stats_withdrawals?.length && <p role="status"
          className={BODY + " rounded-xl bg-[var(--eh-blush)] p-4"}>
          {t("groupStats.pending", { count: status.stats_withdrawals.length })}
        </p>}
        {panel?.type === "challenges" && <DashboardView key={panel.profileId} board={panel.data} run={run} status={status} fail={fail} />}
        {panel?.type === "groups" && (view === "clubs" || view === "events" || view === "stats") &&
          <Groups key={panel.profileId} origin={status?.hub ? location.origin : status?.server} view={view} data={panel.data} run={run} withdrawals={status.stats_withdrawals} />}
        {panel?.type === "segments" && <Segments key={panel.profileId + "/" + panel.data.reviewer}
          data={panel.data} run={run} status={status} fail={fail} />}
        {view === "challenges" && account?.profile && <NewChallenge key={"new-" + account.profile.id} run={run} />}
      </>}
    </fieldset>
  );
}
