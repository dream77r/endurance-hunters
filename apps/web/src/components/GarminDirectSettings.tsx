import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiError, apiRequest } from "../api";
import { INPUT, LABEL, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";

const path = "/integrations/garmin/direct";
type Status = { available: boolean; connected: boolean; updated_at: string | null };
type LoginResult = Status & { mfa_required: boolean; challenge_id: string | null };

export function GarminDirectSettings() {
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState<Status | null>(null);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    void apiRequest<Status>(path, { signal: abort.signal }).then(data => {
      if (!abort.signal.aborted) setStatus(data);
    }).catch(() => { if (!abort.signal.aborted) setError("common.error"); });
    return () => abort.abort();
  }, [retry]);

  function errorKey(err: unknown, kind: "login" | "mfa" | "disconnect"): string {
    if (err instanceof ApiError && err.status === 422) {
      return kind === "mfa" ? "garminDirect.invalidMfa" : "garminDirect.badLogin";
    }
    if (err instanceof ApiError && err.status === 409) return "garminDirect.storage";
    if (err instanceof ApiError && err.status === 429) return "garminDirect.rateLimit";
    if (kind === "login" || kind === "mfa") return "garminDirect.loginFailed";
    return "garminDirect.failed";
  }

  async function login(email: string, password: string) {
    setBusy("login"); setError("");
    try {
      const result = await apiRequest<LoginResult>(path + "/login", {
        method: "POST",
        body: { email, password },
      });
      if (result.mfa_required && result.challenge_id) {
        setChallenge(result.challenge_id);
      } else {
        setStatus(result);
      }
    } catch (err) {
      setError(errorKey(err, "login"));
    } finally { setBusy(""); }
  }

  async function verifyMfa(code: string) {
    if (!challenge) return;
    setBusy("mfa"); setError("");
    try {
      const result = await apiRequest<Status>(path + "/mfa", {
        method: "POST",
        body: { challenge_id: challenge, code },
      });
      setStatus(result);
      setChallenge(null);
    } catch (err) {
      setError(errorKey(err, "mfa"));
      setChallenge(null);
    } finally { setBusy(""); }
  }

  async function disconnect() {
    setBusy("disconnect"); setError("");
    try {
      await apiRequest(path, { method: "DELETE" });
      setStatus(current => current ? { ...current, connected: false, updated_at: null } : current);
    } catch (err) {
      setError(errorKey(err, "disconnect"));
    } finally { setBusy(""); }
  }

  return <details className="journal-fold">
    <summary>{t("garminDirect.title")}</summary>
    <p className={MUTED}>{t("garminDirect.scope")}</p>
    {error && <p role="alert">{t(error)}</p>}
    {!status && (error ? <button className={SECONDARY_BUTTON} onClick={() => {
      setError(""); setRetry(n => n + 1);
    }}>{t("planner.retry")}</button> : <p role="status">{t("common.loading")}</p>)}
    {status?.connected ? <>
      <p role="status">{t("garminDirect.connected", {
        date: status.updated_at ? new Date(status.updated_at).toLocaleString(i18n.language) : "",
      })}</p>
      <button className={SECONDARY_BUTTON} disabled={!!busy} onClick={() => void disconnect()}>
        {t("garminDirect.disconnect")}
      </button>
    </> : status && (status.available ? (
      challenge ? <form key="mfa" className="mt-2 grid gap-2" onSubmit={e => {
        e.preventDefault();
        const code = String(new FormData(e.currentTarget).get("code") ?? "").trim();
        if (code) void verifyMfa(code);
      }}>
        <p>{t("garminDirect.mfaHint")}</p>
        <label className={LABEL}>{t("garminDirect.mfaCode")}
          <input name="code" className={INPUT} inputMode="numeric" autoComplete="one-time-code"
            required maxLength={16} /></label>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={PRIMARY_BUTTON} disabled={busy === "mfa"}>
            {t("garminDirect.confirmMfa")}
          </button>
          <button type="button" className={SECONDARY_BUTTON} disabled={!!busy}
            onClick={() => { setChallenge(null); setError(""); }}>
            {t("garminDirect.cancelMfa")}
          </button>
        </div>
      </form> : <form key="login" className="mt-2 grid gap-2" onSubmit={e => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        const email = String(data.get("email") ?? "").trim();
        const password = String(data.get("password") ?? "");
        if (!email || !password) {
          setError("garminDirect.badLogin");
          return;
        }
        void login(email, password);
      }}>
        <p className="text-sm font-semibold text-[var(--eh-ink)]">{t("garminDirect.loginTitle")}</p>
        <p className={MUTED}>{t("garminDirect.loginHint")}</p>
        <label className={LABEL}>{t("garminDirect.email")}
          <input name="email" className={INPUT} type="email" autoComplete="username" required /></label>
        <label className={LABEL}>{t("garminDirect.password")}
          <input name="password" className={INPUT} type="password"
            autoComplete="current-password" required /></label>
        <button type="submit" className={PRIMARY_BUTTON} disabled={busy === "login"}>
          {t("garminDirect.login")}
        </button>
      </form>
    ) : <p className={MUTED}>{t("garminDirect.storage")}</p>)}
  </details>;
}
