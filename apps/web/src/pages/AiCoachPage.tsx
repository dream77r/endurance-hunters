import { useTranslation } from "react-i18next";

import { isDemoSession } from "../authSession";
import { AiCoachChat } from "../components/AiCoachChat";
import { CARD, MUTED } from "../styles";

export function AiCoachPage({ hasSession }: { hasSession: boolean }) {
  const { t } = useTranslation();
  const onboarding =
    new URLSearchParams(window.location.search).get("onboarding") === "1";
  const demo = hasSession && isDemoSession();
  return (
    <main className="journal-page max-w-3xl space-y-4">
      <header>
        <h2>{t("aiChat.pageTitle")}</h2>
        <p className={`mt-1 ${MUTED}`}>{t("aiChat.pageSubtitle")}</p>
      </header>
      {demo ? (
        <section className={`${CARD} space-y-2 p-6`}>
          <h3 className="text-base font-semibold">{t("aiChat.demoNoticeTitle")}</h3>
          <p className={MUTED}>{t("aiChat.demoNoticeBody")}</p>
        </section>
      ) : (
        <AiCoachChat hasSession={hasSession} onboarding={onboarding} />
      )}
    </main>
  );
}
