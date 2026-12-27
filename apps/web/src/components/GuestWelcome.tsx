import { PublicNavigation } from "./PublicNavigation";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiError, apiRequest, type PublicStatus } from "../api";
import { Link } from "../router";
import { AuthPanel } from "./AuthPanel";
import { saveSessionToken } from "../authSession";
import {
  BODY,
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
  const repo = "https://github.com/dream77r/endurance-hunters";
  const docs = i18n.language === "ru" ? "docs/ru/" : "";
  const [loginOpen, setLoginOpen] = useState(false);
  const [publicStatus, setPublicStatus] = useState<PublicStatus | null>(null);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoError, setDemoError] = useState<string | null>(null);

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

  return (
    <main className={PAGE}>
      <section className="rounded-[14px] border border-[var(--eh-border)] bg-[var(--eh-bg)] p-6 sm:p-7">
        <div className="grid items-center gap-6 md:grid-cols-[2fr_1fr]">
          <div>
            <h2 className="max-w-2xl text-2xl font-medium tracking-[-0.03em] text-[var(--eh-ink)] sm:text-3xl">{t("publicPage.headline")}</h2>
            <p className={`mt-3 max-w-xl ${BODY}`}>{t("publicPage.intro")}</p>
          </div>
          <aside className="hidden rounded-[12px] border border-[var(--eh-border)] bg-[var(--eh-subtle)] p-4 md:block">
            <p className="text-[11px] uppercase tracking-[0.08em] text-[var(--eh-ink-3)]">{t("publicPage.sample")}</p>
            <strong className="mt-1 block font-semibold text-[var(--eh-ink)]">{t("publicPage.session")}</strong>
            <div className="my-3 h-1 rounded-full bg-[var(--eh-border)]">
              <div className="h-full w-[95%] rounded-full bg-[var(--eh-salmon)]" />
            </div>
            <p className={BODY}>{t("publicPage.planned")} · {t("publicPage.actual")}</p>
            <p className={`mt-1 ${MUTED}`}>{t("publicPage.note")}</p>
          </aside>
        </div>

        <div className="mt-6 flex flex-wrap items-start gap-3">
          {demoEnabled && !loginOpen && (
            <button type="button" className={PRIMARY_BUTTON}
              disabled={demoBusy} onClick={() => void enterDemo()}>
              {t(demoBusy ? "guest.demoOpening" : "guest.tryDemo")}
            </button>
          )}
          {import.meta.env.SSR ? <p className={MUTED}>{t("publicPage.js")}</p> : <AuthPanel
            journal
            open={loginOpen}
            setOpen={setLoginOpen}
            onChange={onSessionChange}
            serverStatus={publicStatus}
          />}
        </div>
        {demoEnabled && !loginOpen && <p className={`mt-3 ${MUTED}`}>{t("guest.demoHint")}</p>}
        {demoError ? (
          <p role="alert" className="mt-2 text-sm text-[var(--eh-error)]">
            {demoError}
          </p>
        ) : null}
      </section>

      <PublicNavigation landing />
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
          <div key={item.step} className="rounded-[14px] border border-[var(--eh-border)] bg-[var(--eh-bg)] p-5">
            <span className="text-[11px] font-medium tracking-[0.08em] text-[var(--eh-salmon-deep)]">
              0{item.step}
            </span>
            <strong className="mt-2 block text-sm font-semibold tracking-[-0.015em] text-[var(--eh-ink)]">{item.title}</strong>
            <p className={`mt-1.5 ${BODY}`}>{item.body}</p>
          </div>
        ))}
      </section>

      <section className="mt-6 space-y-2 border-t border-[var(--eh-border)] pt-5">
        <h2 className="text-base font-medium tracking-[-0.02em] text-[var(--eh-ink)]">{t("publicPage.source")}</h2>
        <p className={BODY}>{t("publicPage.sourceBody")}</p>
        <nav className="flex flex-wrap gap-4 text-xs font-medium text-[var(--eh-ink-2)] underline underline-offset-4">
          <a href={`${repo}/blob/main/${docs}README.md`}>{t("publicPage.install")}</a>
          <a href={repo}>{t("publicPage.code")}</a>
          <a href={`${repo}/blob/main/${docs}CONTRIBUTING.md`}>{t("publicPage.contribute")}</a>
          <a href={`${repo}/blob/main/LICENSE`}>AGPL-3.0-only</a>
        </nav>
      </section>
      <p className={`mt-4 ${MUTED}`}>
        <Link to="/privacy" className="underline">{t("privacy.link")}</Link>
      </p>
    </main>
  );
}
