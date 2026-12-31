import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { apiRequest, type Plan } from "../api";
import { isoDayOffset, todayIso } from "../format";
import { INPUT, LABEL, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";

type IntervalsConfig = {
  configured: boolean;
  key_hint: string | null;
  athlete_id?: string | null;
  auth_mode?: "oauth" | "api_key" | null;
  oauth_available?: boolean;
  updated_at?: string | null;
};

type ImportResult = {
  imported: number;
  existing: number;
  skipped: number;
  wellness?: Record<string, number>;
  events?: Record<string, number>;
};

export function IntervalsPanel({
  hasSession,
  plans,
  onError,
  onNotice,
  onImported,
}: {
  hasSession: boolean;
  plans: Plan[];
  onError: (caught: unknown) => void;
  onNotice: (message: string | null) => void;
  onImported: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [cfg, setCfg] = useState<IntervalsConfig | null>(null);
  const [key, setKey] = useState("");
  const [athleteId, setAthleteId] = useState("");
  const [showKeyForm, setShowKeyForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    include_wellness: true,
    plan_id: "",
    oldest: isoDayOffset(todayIso(), -30),
    newest: todayIso(),
  });

  useEffect(() => {
    if (!hasSession) return;
    const abort = new AbortController();
    void apiRequest<IntervalsConfig>("/integrations/intervals/config", { signal: abort.signal })
      .then((data) => {
        if (abort.signal.aborted) return;
        setCfg(data);
        setAthleteId(data.athlete_id ?? "");
      })
      .catch(() => {
        if (!abort.signal.aborted) setCfg({ configured: false, key_hint: null, athlete_id: null });
      });
    return () => abort.abort();
  }, [hasSession]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const result = params.get("intervals");
    if (!result) return;
    params.delete("intervals");
    const nextSearch = params.toString();
    window.history.replaceState(
      {},
      "",
      window.location.pathname + (nextSearch ? `?${nextSearch}` : "") + window.location.hash,
    );
    if (result === "denied") onNotice(t("settings.intervalsOauthDenied"));
    else if (result === "conflict") onNotice(t("settings.intervalsOauthConflict"));
    else if (result === "error") onNotice(t("settings.intervalsOauthError"));
    else if (result === "connected") onNotice(t("settings.intervalsSavedOk"));
  }, [t, onNotice]);

  async function startOAuth() {
    if (!hasSession || busy) return;
    setBusy(true);
    onNotice(null);
    try {
      const data = await apiRequest<{ authorize_url: string }>(
        "/integrations/intervals/oauth/start",
        { method: "POST" },
      );
      window.location.assign(data.authorize_url);
    } catch (caught) {
      onError(caught);
      setBusy(false);
    }
  }

  async function saveConnection(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!hasSession || busy) return;
    if (!cfg?.configured && !key.trim()) return;
    if (cfg?.configured && !key.trim() && athleteId.trim() === (cfg.athlete_id ?? "")) return;
    setBusy(true);
    onNotice(null);
    try {
      const payload: { api_key?: string; athlete_id?: string } = {};
      if (key.trim()) payload.api_key = key.trim();
      if (athleteId.trim()) payload.athlete_id = athleteId.trim();
      const saved = await apiRequest<IntervalsConfig>("/integrations/intervals/config", {
        method: "PUT",
        body: payload,
      });
      setCfg(saved);
      setAthleteId(saved.athlete_id ?? "");
      setKey("");
      setShowKeyForm(false);
      onNotice(t("settings.intervalsSavedOk"));
    } catch (caught) {
      onError(caught);
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (busy) return;
    setBusy(true);
    onNotice(null);
    try {
      await apiRequest<void>("/integrations/intervals/config", { method: "DELETE" });
      setCfg({ configured: false, key_hint: null, athlete_id: null, auth_mode: null });
      setAthleteId("");
      setKey("");
      setShowKeyForm(false);
      onNotice(t("settings.intervalsDisconnected"));
    } catch (caught) {
      onError(caught);
    } finally {
      setBusy(false);
    }
  }

  async function runImport(range?: { oldest: string; newest: string }) {
    if (!hasSession || busy || !cfg?.configured) return;
    setBusy(true);
    onNotice(null);
    try {
      const result = await apiRequest<ImportResult>("/integrations/intervals/import", {
        body: {
          include_wellness: form.include_wellness,
          plan_id: form.plan_id || null,
          athlete_id: athleteId.trim() || undefined,
          oldest: range?.oldest ?? form.oldest,
          newest: range?.newest ?? form.newest,
        },
      });
      const summary = t("settings.intervalsResult", result);
      onNotice(
        [
          summary,
          result.wellness && t("settings.wearablesResult", result.wellness),
          result.events && t("settings.eventsResult", result.events),
        ]
          .filter(Boolean)
          .join(" "),
      );
      await onImported();
    } catch (caught) {
      onError(caught);
    } finally {
      setBusy(false);
    }
  }

  const oauthAvailable = Boolean(cfg?.oauth_available);
  const connectedLabel =
    cfg?.auth_mode === "oauth"
      ? t("settings.intervalsOauthConnected")
      : t("settings.intervalsVaultConnected", { hint: cfg?.key_hint ?? "" });

  return (
    <section id="intervals" className="settings-card" aria-labelledby="intervals-title">
      <div className="settings-card-head">
        <div className="min-w-0">
          <h4 id="intervals-title" className="settings-card-title">{t("settings.intervalsTitle")}</h4>
          <p className={`mt-1 ${MUTED}`}>{t("settings.intervalsVaultHint")}</p>
        </div>
        {hasSession && cfg ? (
          <span className={cfg.configured ? "settings-pill settings-pill-ok" : "settings-pill"}>
            {cfg.configured ? t("settings.cloudLinked") : t("settings.statusNotConnected")}
          </span>
        ) : null}
      </div>
      {!hasSession ? (
        <p className={`mt-2 ${MUTED}`}>{t("settings.loginRequired")}</p>
      ) : (
        <>
          <div className="mt-3 rounded-xl border border-[var(--eh-border)] bg-[var(--eh-subtle)] p-3.5 space-y-2.5">
            <p className="text-sm font-semibold text-[var(--eh-ink)]">
              {t("settings.intervalsVaultTitle")}
            </p>
            {cfg?.configured ? (
              <div className="flex flex-wrap items-center gap-2 text-sm text-[var(--eh-ink)]">
                <div className="basis-full flex flex-wrap items-center gap-x-2 text-xs text-[var(--eh-ink-2)]">
                  <span>{connectedLabel}</span>
                  {cfg.athlete_id ? (
                    <span>{t("settings.intervalsAthleteSaved", { athlete: cfg.athlete_id })}</span>
                  ) : null}
                </div>
                <button
                  type="button"
                  className={`${SECONDARY_BUTTON} !border !border-[var(--eh-border)] !bg-[var(--eh-bg)] !min-h-[36px] !px-3 text-xs`}
                  disabled={busy}
                  onClick={() =>
                    void runImport({
                      oldest: isoDayOffset(todayIso(), -30),
                      newest: todayIso(),
                    })
                  }
                >
                  {t("settings.intervalsRefresh")}
                </button>
                {oauthAvailable ? (
                  <button
                    type="button"
                    className={`${SECONDARY_BUTTON} !border !border-[var(--eh-border)] !bg-[var(--eh-bg)] !min-h-[36px] !px-3 text-xs`}
                    disabled={busy}
                    onClick={() => void startOAuth()}
                  >
                    {t("settings.intervalsReconnect")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className={`${SECONDARY_BUTTON} !border !border-[var(--eh-border)] !bg-[var(--eh-bg)] !min-h-[36px] !px-3 text-xs`}
                  disabled={busy}
                  onClick={() => setShowKeyForm((open) => !open)}
                >
                  {cfg.auth_mode === "oauth"
                    ? t("settings.intervalsApiKey")
                    : t("settings.intervalsEdit")}
                </button>
                <button
                  type="button"
                  className={`${SECONDARY_BUTTON} !border !border-[var(--eh-border)] !bg-[var(--eh-bg)] !min-h-[36px] !px-3 text-xs`}
                  disabled={busy}
                  onClick={() => void disconnect()}
                >
                  {t("settings.intervalsVaultRemove")}
                </button>
              </div>
            ) : null}
            {cfg && !cfg.configured ? (
              <div className="flex flex-wrap items-center gap-2">
                {oauthAvailable ? (
                  <button
                    type="button"
                    className={PRIMARY_BUTTON}
                    disabled={busy}
                    onClick={() => void startOAuth()}
                  >
                    {t("settings.intervalsConnect")}
                  </button>
                ) : null}
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  disabled={busy}
                  onClick={() => setShowKeyForm((open) => !open)}
                >
                  {t("settings.intervalsApiKey")}
                </button>
              </div>
            ) : null}
            {!cfg ? <p className={MUTED}>{t("common.loading")}</p> : null}
            {cfg && showKeyForm ? (
              <form
                className="grid gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end"
                onSubmit={(event) => void saveConnection(event)}
              >
                <label className="grid gap-1">
                  <span className={LABEL}>{t("settings.intervalsAthlete")}</span>
                  <input
                    className={INPUT}
                    placeholder="i12345"
                    required
                    value={athleteId}
                    onChange={(event) => setAthleteId(event.target.value)}
                  />
                </label>
                <label className="grid gap-1">
                  <span className={LABEL}>{t("settings.intervalsKey")}</span>
                  <input
                    className={INPUT}
                    type="password"
                    autoComplete="off"
                    required={!cfg.configured || cfg.auth_mode === "oauth"}
                    minLength={8}
                    placeholder={
                      cfg.configured
                        ? t("settings.intervalsKeyKeep")
                        : t("settings.intervalsKeyPlaceholder")
                    }
                    value={key}
                    onChange={(event) => setKey(event.target.value)}
                  />
                </label>
                <button type="submit" className={SECONDARY_BUTTON} disabled={busy}>
                  {t("settings.intervalsVaultSave")}
                </button>
              </form>
            ) : null}
          </div>
          {cfg && !cfg.configured ? (
            <ol className="mt-2 grid gap-2 text-sm text-[var(--eh-ink-2)]">
              <li className="flex flex-wrap items-center gap-2">
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--eh-blush)] text-xs font-semibold text-[var(--eh-salmon-deep)]">
                  1
                </span>
                <span>{t("settings.intervalsStep1")}</span>
                <a
                  className="font-semibold text-[var(--eh-salmon-deep)] underline underline-offset-4"
                  href="https://intervals.icu/settings#developer"
                  target="_blank"
                  rel="noreferrer"
                >
                  {t("settings.intervalsOpenSettings")}
                </a>
              </li>
              <li className="flex items-start gap-2">
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--eh-blush)] text-xs font-semibold text-[var(--eh-salmon-deep)]">
                  2
                </span>
                <span>{t("settings.intervalsStep2")}</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--eh-blush)] text-xs font-semibold text-[var(--eh-salmon-deep)]">
                  3
                </span>
                <span>{t("settings.intervalsStep3")}</span>
              </li>
            </ol>
          ) : null}
          {cfg?.configured ? (
            <>
              <form
                className="mt-3 grid gap-3 sm:grid-cols-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void runImport();
                }}
              >
                <label className="grid gap-1">
                  <span className={LABEL}>{t("settings.intervalsOldest")}</span>
                  <input
                    className={INPUT}
                    type="date"
                    value={form.oldest}
                    onChange={(event) => setForm({ ...form, oldest: event.target.value })}
                  />
                </label>
                <label className="grid gap-1">
                  <span className={LABEL}>{t("settings.intervalsNewest")}</span>
                  <input
                    className={INPUT}
                    type="date"
                    value={form.newest}
                    onChange={(event) => setForm({ ...form, newest: event.target.value })}
                  />
                </label>
                <label className="grid gap-1 sm:col-span-2">
                  <span className={LABEL}>{t("settings.eventsPlan")}</span>
                  <select
                    className={INPUT}
                    value={form.plan_id}
                    onChange={(event) => setForm({ ...form, plan_id: event.target.value })}
                  >
                    <option value="">{t("settings.eventsOff")}</option>
                    {plans?.map((plan) => (
                      <option key={plan.id} value={plan.id}>
                        {plan.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex items-center gap-2 sm:col-span-2">
                  <input
                    type="checkbox"
                    checked={form.include_wellness}
                    onChange={(event) =>
                      setForm({ ...form, include_wellness: event.target.checked })
                    }
                  />
                  {t("settings.includeWellness")}
                </label>
                <div className="sm:col-span-2">
                  <button type="submit" className={PRIMARY_BUTTON} disabled={busy}>
                    {t("settings.intervalsImport")}
                  </button>
                </div>
              </form>
              <p className="mt-2 text-[11px] text-[var(--eh-ink-3)]">{t("settings.intervalsNoStore")}</p>
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
