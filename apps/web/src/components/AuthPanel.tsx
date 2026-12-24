/**
 * Compact sign-in block: passwordless Email (6-digit one-time code) and
 * Telegram Login. Passkey WebAuthn is intentionally hidden from the UI for
 * v0.1.0 while backend routes remain intact. The JWT is the only session
 * secret and lives in `eh_access_token`.
 */

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  clearSessionToken,
  isDemoSession,
  readSessionToken,
  saveSessionToken,
  SESSION_CLEARED_EVENT,
} from "../authSession";
import { ApiError, apiRequest, type PublicStatus } from "../api";
import { INPUT, LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";

type AccessToken = { user_id: string; access_token: string };
type TelegramPayload = string | { id_token?: string } | false | null | undefined;

type TelegramLoginWindow = Window & {
  Telegram?: {
    Login?: {
      auth: (
        options: { client_id: string; request_access?: string[]; nonce?: string },
        callback: (payload: TelegramPayload) => void,
      ) => void;
    };
  };
};

async function loadTelegramLogin(): Promise<NonNullable<NonNullable<TelegramLoginWindow["Telegram"]>["Login"]>> {
  const win = window as TelegramLoginWindow;
  if (win.Telegram?.Login?.auth) return win.Telegram.Login;
  const loaded = Promise.withResolvers<void>();
  const script = document.createElement("script");
  script.src = "https://oauth.telegram.org/js/telegram-login.js?3";
  script.async = true;
  script.onload = () => loaded.resolve();
  script.onerror = () => loaded.reject(new Error("telegram_script_failed"));
  document.head.appendChild(script);
  await loaded.promise;
  const login = (window as TelegramLoginWindow).Telegram?.Login;
  if (!login?.auth) throw new Error("telegram_unavailable");
  return login;
}

export function AuthPanel({ onChange, open, setOpen, journal = false, serverStatus, hideStatus = false }: {
  journal?: boolean;
  onChange?: (authenticated: boolean) => void;
  open: boolean;
  setOpen: (value: boolean) => void;
  serverStatus?: PublicStatus | null;
  hideStatus?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? "ru").startsWith("en") ? "en" : "ru";
  const [token, setToken] = useState<string | null>(() => readSessionToken());
  const [stage, setStage] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const actionInFlight = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [localStatus, setLocalStatus] = useState<PublicStatus | null>(null);
  const statusProvided = serverStatus !== undefined;

  useEffect(() => {
    if (statusProvided || (token && isDemoSession())) return;
    const abort = new AbortController();
    apiRequest<PublicStatus>("/public/status", { auth: false, signal: abort.signal })
      .then((status) => {
        if (!abort.signal.aborted && status) setLocalStatus(status);
      })
      .catch(() => { /* Unknown capabilities keep the email and Telegram options available. */ });
    return () => abort.abort();
  }, [statusProvided, token]);

  const capabilities = statusProvided ? serverStatus : localStatus;
  const telegramEnabled = capabilities?.telegram_enabled !== false;
  const emailOtpEnabled = capabilities?.email_registration_enabled !== false;

  useEffect(() => {
    if (emailOtpEnabled) return;
    setStage("email");
    setNotice(null);
  }, [emailOtpEnabled]);

  useEffect(() => {
    const onCleared = () => {
      setToken(null);
      onChange?.(false);
    };
    window.addEventListener(SESSION_CLEARED_EVENT, onCleared);
    return () => window.removeEventListener(SESSION_CLEARED_EVENT, onCleared);
  }, [onChange]);

  function beginAction(): boolean {
    if (actionInFlight.current) return false;
    actionInFlight.current = true;
    setBusy(true);
    setError(null);
    return true;
  }

  function finishAction() {
    actionInFlight.current = false;
    setBusy(false);
  }

  function acceptSession(session: AccessToken) {
    saveSessionToken(session.access_token, session.user_id);
    setToken(session.access_token);
    setOpen(false);
    setStage("email");
    setCode("");
    setNotice(null);
    setError(null);
    onChange?.(true);
  }

  function report(caught: unknown) {
    if (caught instanceof ApiError) {
      if (caught.status === 401) {
        setToken(null);
        setError(t("auth.error"));
        return;
      }
      if (caught.status === 503 && caught.detail === "Telegram Login is disabled") {
        setError(t("auth.telegramDisabled"));
        return;
      }
      if ([403, 404, 422, 429, 503].includes(caught.status)) {
        const message = t(`errors.${caught.status}`, { defaultValue: "" });
        if (message) {
          setError(message);
          return;
        }
      }
    }
    setError(t("auth.error"));
  }

  async function sendCode(resend = false) {
    if (!beginAction()) return;
    try {
      await apiRequest<void>("/auth/email/otp/start", {
        body: { email: email.trim(), locale },
        auth: false,
      });
      setNotice(t(resend ? "auth.otpResent" : "auth.otpSent"));
      setStage("code");
    } catch (caught) {
      report(caught);
    } finally {
      finishAction();
    }
  }

  async function verifyCode() {
    if (!beginAction()) return;
    try {
      acceptSession(
        await apiRequest<AccessToken>("/auth/email/otp/verify", {
          body: { email: email.trim(), code: code.trim() },
          auth: false,
        }),
      );
    } catch (caught) {
      setNotice(null);
      report(caught);
    } finally {
      finishAction();
    }
  }

  async function telegramLogin() {
    if (!beginAction()) return;
    try {
      const start = await apiRequest<{ request_id: string; nonce: string; client_id: string }>(
        "/auth/telegram/start",
        { body: {} },
      );
      const login = await loadTelegramLogin();
      const signed = Promise.withResolvers<string>();
      login.auth({ client_id: start.client_id, nonce: start.nonce }, (payload) => {
        if (typeof payload === "string" && payload) signed.resolve(payload);
        else if (payload && typeof payload === "object" && payload.id_token)
          signed.resolve(payload.id_token);
        else signed.reject(new Error("telegram_cancelled"));
      });
      const idToken = await signed.promise;
      acceptSession(
        await apiRequest<AccessToken>("/auth/telegram/finish", {
          body: { request_id: start.request_id, id_token: idToken },
        }),
      );
    } catch (caught) {
      report(caught);
    } finally {
      finishAction();
    }
  }

  function signOut() {
    clearSessionToken();
    setToken(null);
    setOpen(false);
    setStage("email");
    setCode("");
    setNotice(null);
    setError(null);
    onChange?.(false);
  }

  if (token && isDemoSession()) {
    return (
      <button type="button" className="text-sm underline" onClick={signOut}>
        {t("auth.signOut")}
      </button>
    );
  }

  return (
    <div className={journal ? "grid min-w-0 gap-3" : "flex min-w-0 flex-1 flex-col items-start gap-2 sm:items-end"}>
      <div className="flex flex-wrap items-center gap-2">
        {token ? (
          <>
            {!hideStatus && (
              <span className="text-xs text-[var(--eh-ink-3)]">
                {t("auth.signedIn")}
              </span>
            )}
            <button type="button" className={SECONDARY_BUTTON} onClick={signOut}>
              {t("auth.signOut")}
            </button>
          </>
        ) : (
          <button
            type="button"
            className={journal ? PRIMARY_BUTTON : SECONDARY_BUTTON}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            {t(open ? "common.close" : journal ? "today.signIn" : "auth.signIn")}
          </button>
        )}
      </div>

      {open && !token ? (
        <form
          className="w-72 max-w-full space-y-3 rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-bg)] p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || !emailOtpEnabled) return;
            if (stage === "email") void sendCode();
            else void verifyCode();
          }}
        >
          {emailOtpEnabled ? (
            <>
              <label className="block space-y-1">
                <span className={LABEL}>{t("auth.email")}</span>
                <input
                  className={INPUT}
                  type="email"
                  autoComplete="email"
                  autoFocus={journal && stage === "email"}
                  required
                  disabled={busy || stage === "code"}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </label>

              {stage === "code" ? (
                <label className="block space-y-1">
                  <span className={LABEL}>{t("auth.code")}</span>
                  <input
                    className={INPUT}
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    pattern="[0-9]{6}"
                    maxLength={6}
                    placeholder="123456"
                    required
                    disabled={busy}
                    value={code}
                    onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                  />
                </label>
              ) : (
                <p className="text-[11px] text-[var(--eh-ink-3)]">{t("auth.otpHint")}</p>
              )}

              <button type="submit" className={`${PRIMARY_BUTTON} w-full`} disabled={busy}>
                {t(stage === "email" ? "auth.sendCode" : "auth.signIn")}
              </button>

              {stage === "code" ? (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    disabled={busy}
                    onClick={() => void sendCode(true)}
                  >
                    {t("auth.resendCode")}
                  </button>
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    disabled={busy}
                    onClick={() => {
                      setStage("email");
                      setCode("");
                      setNotice(null);
                      setError(null);
                    }}
                  >
                    {t("auth.changeEmail")}
                  </button>
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-[11px] text-[var(--eh-ink-3)]">{t("auth.registerUnavailable")}</p>
          )}

          {telegramEnabled ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className={`${SECONDARY_BUTTON} w-full`} onClick={telegramLogin} disabled={busy}>
                {t("auth.telegram")}
              </button>
            </div>
          ) : null}

          {notice ? <p className="text-xs text-[var(--eh-ink-2)]">{notice}</p> : null}
          {error ? (
            <p role="alert" className="text-xs text-[var(--eh-error)]">
              {error}
            </p>
          ) : null}
          <p className="text-[11px] text-[var(--eh-ink-3)]">{t("auth.sessionOnly")}</p>
        </form>
      ) : null}
    </div>
  );
}
