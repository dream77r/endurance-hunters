import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiError, apiRequest, type PublicStatus } from "../api";
import { Link } from "../router";
import { AuthPanel } from "./AuthPanel";
import { saveSessionToken } from "../authSession";
import {
  BODY,
  INPUT,
  LABEL,
  MUTED,
  PAGE,
  PRIMARY_BUTTON,
} from "../styles";

type GuestWelcomeProps = {
  onSessionChange?: (authenticated: boolean) => void;
};

const statusRetryDelays = [1000, 4000, 10000];

export function GuestWelcome({ onSessionChange }: GuestWelcomeProps) {
  const { t, i18n } = useTranslation();
  const [loginOpen, setLoginOpen] = useState(false);
  const [publicStatus, setPublicStatus] = useState<PublicStatus | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);

  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"athlete" | "coach">("athlete");
  const [note, setNote] = useState("");
  const [waitlistBusy, setWaitlistBusy] = useState(false);
  const [waitlistDone, setWaitlistDone] = useState(false);
  const [waitlistError, setWaitlistError] = useState<string | null>(null);

  useEffect(() => {
    const abort = new AbortController();
    let timer: number | undefined;
    async function checkStatus(attempt: number) {
      try {
        const status = await apiRequest<PublicStatus>("/public/status", {
          auth: false,
          signal: abort.signal,
        });
        if (!abort.signal.aborted && status) setPublicStatus(status);
      } catch (error) {
        const temporary = error instanceof TypeError || (error instanceof ApiError &&
          (error.status >= 500 || error.status === 408 || error.status === 429));
        if (!abort.signal.aborted && temporary && attempt < statusRetryDelays.length) {
          timer = window.setTimeout(() => void checkStatus(attempt + 1), statusRetryDelays[attempt]);
        }
      }
    }
    void checkStatus(0);
    return () => {
      abort.abort();
      window.clearTimeout(timer);
    };
  }, []);

  const demoEnabled = publicStatus?.demo_enabled === true;

  async function enterDemo() {
    if (demoBusy) return;
    setDemoBusy(true);
    setDemoError(null);
    try {
      const session = await apiRequest<{ user_id: string; access_token: string }>("/auth/demo", {
        method: "POST",
        auth: false,
      });
      saveSessionToken(session.access_token, session.user_id, true);
      onSessionChange?.(true);
    } catch (caught) {
      const code = caught instanceof ApiError ? caught.status : 0;
      setDemoError(t(`errors.${code}`, { defaultValue: t("errors.default") }));
    } finally {
      setDemoBusy(false);
    }
  }

  async function submitWaitlist(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (waitlistBusy) return;
    setWaitlistBusy(true);
    setWaitlistError(null);
    try {
      const locale = i18n.language.startsWith("en") ? "en" : "ru";
      await apiRequest<{ joined: boolean; role: string }>("/waitlist", {
        auth: false,
        body: { email, role, locale, note: note.trim() || null },
      });
      setWaitlistDone(true);
      setEmail("");
      setNote("");
    } catch (caught) {
      const code = caught instanceof ApiError ? caught.status : 0;
      setWaitlistError(t(`errors.${code}`, { defaultValue: t("errors.default") }));
    } finally {
      setWaitlistBusy(false);
    }
  }

  return (
    <main className={PAGE}>
      <section className="rounded-[18px] border border-[var(--eh-border)] bg-[var(--eh-bg)] p-6 sm:p-8">
        <h2 className="max-w-2xl text-2xl font-bold tracking-tight text-[var(--eh-ink)] sm:text-3xl">{t("morning.title")}</h2>
        <p className={`mt-3 max-w-xl ${BODY}`}>{t("today.welcome")}</p>

        <div className="mt-6 flex flex-wrap items-start gap-3">
          {demoEnabled && !loginOpen && (
            <button type="button" className={PRIMARY_BUTTON}
              disabled={demoBusy} onClick={() => void enterDemo()}>
              {t(demoBusy ? "guest.demoOpening" : "guest.tryDemo")}
            </button>
          )}
          <AuthPanel
            journal
            open={loginOpen}
            setOpen={setLoginOpen}
            onChange={onSessionChange}
            serverStatus={publicStatus}
          />
        </div>
        {demoEnabled && !loginOpen && <p className={`mt-3 ${MUTED}`}>{t("guest.demoHint")}</p>}
        {demoError ? (
          <p role="alert" className="mt-2 text-sm text-[var(--eh-error)]">
            {demoError}
          </p>
        ) : null}
      </section>

      <section className="mt-4 grid gap-3 sm:grid-cols-3">
        {[
          {
            step: "1",
            title: t("guest.pillarMorningTitle"),
            body: t("guest.pillarMorningBody"),
          },
          {
            step: "2",
            title: t("guest.pillarPlanTitle"),
            body: t("guest.pillarPlanBody"),
          },
          {
            step: "3",
            title: t("guest.pillarAiTitle"),
            body: t("guest.pillarAiBody"),
          },
        ].map((item) => (
          <div key={item.step} className="rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-bg)] p-5">
            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full border border-[var(--eh-blush-border)] bg-[var(--eh-blush)] text-xs font-bold text-[var(--eh-salmon-deep)]">
              {item.step}
            </span>
            <strong className="mt-2.5 block text-sm font-bold text-[var(--eh-ink)]">{item.title}</strong>
            <p className={`mt-1.5 ${BODY}`}>{item.body}</p>
          </div>
        ))}
      </section>

      <details className="journal-fold mt-4">
        <summary>{t("guest.waitlist.title")}</summary>
        <p className={BODY}>{t("guest.waitlist.subtitle")}</p>

        {waitlistDone ? (
          <p role="status" className="mt-4 text-sm font-semibold text-[var(--eh-salmon-deep)]">
            {t("guest.waitlist.success")}
          </p>
        ) : (
          <form
            className="mt-4 grid max-w-2xl gap-3 sm:grid-cols-2"
            onSubmit={(event) => void submitWaitlist(event)}
          >
            <label className="grid gap-1">
              <span className={LABEL}>{t("guest.waitlist.email")}</span>
              <input
                type="email"
                required
                className={INPUT}
                placeholder="you@example.com"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </label>
            <label className="grid gap-1">
              <span className={LABEL}>{t("guest.waitlist.role")}</span>
              <select
                className={INPUT}
                value={role}
                onChange={(event) => setRole(event.target.value as "athlete" | "coach")}
              >
                <option value="athlete">{t("guest.waitlist.roleAthlete")}</option>
                <option value="coach">{t("guest.waitlist.roleCoach")}</option>
              </select>
            </label>
            <label className="grid gap-1 sm:col-span-2">
              <span className={LABEL}>{t("guest.waitlist.note")}</span>
              <input
                className={INPUT}
                maxLength={280}
                placeholder={t("guest.waitlist.notePlaceholder")}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
            <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
              <button type="submit" className={PRIMARY_BUTTON} disabled={waitlistBusy}>
                {t("guest.waitlist.submit")}
              </button>
              <span className={MUTED}>{t("guest.waitlist.privacy")}</span>
            </div>
            {waitlistError ? (
              <p role="alert" className="text-sm text-[var(--eh-error)] sm:col-span-2">
                {waitlistError}
              </p>
            ) : null}
          </form>
        )}
      </details>
      <p className={`mt-4 ${MUTED}`}>
        <Link to="/privacy" className="underline">{t("privacy.link")}</Link>
      </p>
    </main>
  );
}
