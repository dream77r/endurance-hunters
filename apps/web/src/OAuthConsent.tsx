import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import {
  clearSessionToken,
  fromBase64Url,
  readSessionToken,
  saveSessionToken,
  toBase64Url,
} from "./authSession";

type Consent = {
  client_name: string;
  scopes: string[];
  parameters: { redirect_uri: string; state?: string } & Record<string, string>;
};

type TelegramAuthPayload = string | { id_token?: string } | false | null | undefined;

type TelegramLoginWindow = Window & {
  Telegram?: {
    Login?: {
      auth: (
        options: { client_id: string; request_access?: string[]; nonce?: string },
        callback: (payload: TelegramAuthPayload) => void,
      ) => void;
    };
  };
};

type RawPasskeyOptions = {
  challenge: string;
  rpId?: string;
  timeout?: number;
  userVerification?: UserVerificationRequirement;
  allowCredentials?: Array<{
    id: string;
    type: PublicKeyCredentialType;
    transports?: AuthenticatorTransport[];
  }>;
};

function callbackUrl(consent: Consent, key: "code" | "error", value: string) {
  const url = new URL(consent.parameters.redirect_uri);
  url.searchParams.set(key, value);
  if (consent.parameters.state !== undefined) url.searchParams.set("state", consent.parameters.state);
  return url.href;
}

async function loadTelegramLogin(): Promise<NonNullable<NonNullable<TelegramLoginWindow["Telegram"]>["Login"]>> {
  const win = window as TelegramLoginWindow;
  if (win.Telegram?.Login?.auth) return win.Telegram.Login;
  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src^="https://oauth.telegram.org/js/telegram-login.js"]',
    );
    if (existing) {
      if ((window as TelegramLoginWindow).Telegram?.Login?.auth) {
        resolve();
        return;
      }
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("telegram_script_failed")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://oauth.telegram.org/js/telegram-login.js?3";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("telegram_script_failed"));
    document.head.appendChild(script);
  });
  const login = (window as TelegramLoginWindow).Telegram?.Login;
  if (!login?.auth) throw new Error("telegram_unavailable");
  return login;
}

export default function OAuthConsent() {
  const { t, i18n } = useTranslation();
  const [consent, setConsent] = useState<Consent>();
  const [sessionToken, setSessionToken] = useState<string | null>(() => readSessionToken());
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const abort = new AbortController();
    async function load() {
      const response = await fetch("/api/v1/oauth/authorize" + window.location.search, {
        headers: { Accept: "application/json" },
        signal: abort.signal,
      });
      if (!response.ok) throw new Error();
      setConsent(await response.json());
    }
    void load().catch(() => {
      if (!abort.signal.aborted) setError(true);
    });
    return () => abort.abort();
  }, []);

  async function authorizeWithToken(token: string) {
    if (!consent) return;
    const result = await fetch("/api/v1/oauth/authorize", {
      method: "POST",
      headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(consent.parameters),
    });
    if (result.status === 401) {
      clearSessionToken();
      setSessionToken(null);
      throw new Error("unauthorized");
    }
    if (!result.ok) throw new Error("authorize_failed");
    saveSessionToken(token);
    setSessionToken(token);
    const grant = await result.json();
    window.location.replace(callbackUrl(consent, "code", grant.code));
  }

  async function approve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!consent || busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(false);
    try {
      const login = await fetch("/api/v1/auth/email/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: form.get("email"), password: form.get("password") }),
      });
      if (!login.ok) throw new Error();
      const session = await login.json();
      saveSessionToken(session.access_token);
      setSessionToken(session.access_token);
      await authorizeWithToken(session.access_token);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  async function approveActiveSession() {
    if (!consent || !sessionToken || busy) return;
    setBusy(true);
    setError(false);
    try {
      await authorizeWithToken(sessionToken);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  async function approveWithTelegram() {
    if (!consent || busy) return;
    setBusy(true);
    setError(false);
    try {
      const startResp = await fetch("/api/v1/auth/telegram/start", { method: "POST" });
      if (!startResp.ok) throw new Error();
      const start = (await startResp.json()) as {
        request_id: string;
        nonce: string;
        client_id: string;
      };
      const tgLogin = await loadTelegramLogin();
      const idToken = await new Promise<string>((resolve, reject) => {
        tgLogin.auth(
          { client_id: start.client_id, request_access: [], nonce: start.nonce },
          (payload) => {
            const token =
              typeof payload === "string"
                ? payload
                : payload && typeof payload === "object"
                  ? payload.id_token
                  : undefined;
            if (!token) {
              reject(new Error("telegram_denied"));
              return;
            }
            resolve(token);
          },
        );
      });
      const finishResp = await fetch("/api/v1/auth/telegram/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: start.request_id, id_token: idToken }),
      });
      if (!finishResp.ok) throw new Error();
      const session = await finishResp.json();
      saveSessionToken(session.access_token);
      setSessionToken(session.access_token);
      await authorizeWithToken(session.access_token);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  async function approveWithPasskey() {
    if (!consent || busy || !navigator.credentials?.get) {
      setError(true);
      return;
    }
    setBusy(true);
    setError(false);
    try {
      const startResp = await fetch("/api/v1/auth/passkeys/login/start", { method: "POST" });
      if (!startResp.ok) throw new Error();
      const start = (await startResp.json()) as {
        request_id: string;
        options: RawPasskeyOptions;
      };
      const publicKey: PublicKeyCredentialRequestOptions = {
        challenge: fromBase64Url(start.options.challenge),
        ...(start.options.rpId ? { rpId: start.options.rpId } : {}),
        ...(start.options.timeout ? { timeout: start.options.timeout } : {}),
        ...(start.options.userVerification
          ? { userVerification: start.options.userVerification }
          : {}),
        ...(start.options.allowCredentials
          ? {
              allowCredentials: start.options.allowCredentials.map((item) => ({
                ...item,
                id: fromBase64Url(item.id),
              })),
            }
          : {}),
      };
      const asserted = (await navigator.credentials.get({
        publicKey,
      })) as PublicKeyCredential | null;
      if (!asserted) throw new Error();
      const response = asserted.response as AuthenticatorAssertionResponse;
      const credential = {
        id: asserted.id,
        rawId: toBase64Url(asserted.rawId),
        type: asserted.type,
        response: {
          authenticatorData: toBase64Url(response.authenticatorData),
          clientDataJSON: toBase64Url(response.clientDataJSON),
          signature: toBase64Url(response.signature),
          ...(response.userHandle ? { userHandle: toBase64Url(response.userHandle) } : {}),
        },
      };
      const finishResp = await fetch("/api/v1/auth/passkeys/login/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: start.request_id, credential }),
      });
      if (!finishResp.ok) throw new Error();
      const session = await finishResp.json();
      saveSessionToken(session.access_token);
      setSessionToken(session.access_token);
      await authorizeWithToken(session.access_token);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto max-w-lg p-8 text-[var(--eh-ink)]">
      <button
        type="button"
        className="rounded-xl border border-[var(--eh-border-strong)] bg-[var(--eh-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--eh-ink-2)]"
        onClick={() => void i18n.changeLanguage(i18n.language === "ru" ? "en" : "ru")}
      >
        {i18n.language === "ru" ? "EN" : "RU"}
      </button>
      <h1 className="my-4 text-2xl">{t("consent.title")}</h1>
      {consent && (
        <>
          <p className="break-words">
            {consent.client_name} · {consent.parameters.redirect_uri}
          </p>
          <ul className="my-4 list-inside list-disc">
            {consent.scopes.map((scope) => (
              <li key={scope}>{t("consent." + scope.replace(":", "_"))}</li>
            ))}
          </ul>
          {sessionToken ? (
            <div className="grid gap-3">
              <button
                type="button"
                className="rounded bg-[var(--eh-ink)] p-2 text-[var(--eh-bg)]"
                disabled={busy}
                onClick={() => void approveActiveSession()}
              >
                {t("consent.allowSession")}
              </button>
              <button
                type="button"
                className="rounded border border-[var(--eh-border-strong)] p-2 text-[var(--eh-ink-2)]"
                disabled={busy}
                onClick={() => {
                  clearSessionToken();
                  setSessionToken(null);
                  setError(false);
                }}
              >
                {t("consent.switchAccount")}
              </button>
              <a href={callbackUrl(consent, "error", "access_denied")}>{t("consent.cancel")}</a>
            </div>
          ) : (
            <>
              <form onSubmit={approve} method="post" className="grid gap-3">
                <label>
                  {t("consent.email")}{" "}
                  <input
                    className="rounded border border-[var(--eh-border-strong)] bg-[var(--eh-subtle)] px-2 py-1 text-[var(--eh-ink)]"
                    name="email"
                    type="email"
                    autoComplete="username"
                    required
                  />
                </label>
                <label>
                  {t("consent.password")}{" "}
                  <input
                    className="rounded border border-[var(--eh-border-strong)] bg-[var(--eh-subtle)] px-2 py-1 text-[var(--eh-ink)]"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    required
                  />
                </label>
                <button className="rounded bg-[var(--eh-ink)] p-2 text-[var(--eh-bg)]" disabled={busy}>
                  {t("consent.allow")}
                </button>
                <a href={callbackUrl(consent, "error", "access_denied")}>{t("consent.cancel")}</a>
              </form>
              <div className="mt-5 grid gap-2 border-t border-[var(--eh-border)] pt-4">
                <p className="text-xs uppercase tracking-wider text-[var(--eh-ink-2)]">
                  {t("consent.orSignIn")}
                </p>
                <button
                  type="button"
                  className="rounded border border-[var(--eh-border-strong)] p-2 text-[var(--eh-ink)]"
                  disabled={busy}
                  onClick={() => void approveWithTelegram()}
                >
                  {t("consent.telegramAllow")}
                </button>
                <button
                  type="button"
                  className="rounded border border-[var(--eh-border-strong)] p-2 text-[var(--eh-ink)]"
                  disabled={busy}
                  onClick={() => void approveWithPasskey()}
                >
                  {t("consent.passkeyAllow")}
                </button>
              </div>
            </>
          )}
        </>
      )}
      {error && <p role="alert">{t("consent.error")}</p>}
    </main>
  );
}
