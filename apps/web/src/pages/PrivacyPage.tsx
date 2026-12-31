import { extensions } from "../extensions";
import { useTranslation } from "react-i18next";

import { Link } from "../router";
import { BODY, CARD, MUTED, PAGE } from "../styles";

const SECTIONS = [
  "operator",
  "data",
  "purposes",
  "sharing",
  "ai",
  "cookies",
  "storage",
  "rights",
  "changes",
] as const;

export function PrivacyPage() {
  const { t } = useTranslation();
  return (
    <main className={PAGE}>
      <article className={CARD}>
        <h1 className="text-[var(--eh-ink)]">{t("privacy.title")}</h1>
        {extensions.Privacy && <extensions.Privacy />}
        <p className={`mt-2 ${MUTED}`}>{t("privacy.updated")}</p>
        <p className={`mt-4 whitespace-pre-line ${BODY}`}>{t("privacy.intro")}</p>
        <div className="mt-6 grid gap-5">
          {SECTIONS.map((section) => (
            <section key={section}>
              <h3 className="text-[var(--eh-ink)]">{t(`privacy.${section}Title`)}</h3>
              <p className={`mt-1 whitespace-pre-line ${BODY}`}>
                {t(`privacy.${section}Body`)}
              </p>
            </section>
          ))}
        </div>
        <div className="mt-6 border-t border-[var(--eh-border)] pt-4">
          <Link to="/" className="font-semibold text-[var(--eh-salmon-deep)] underline underline-offset-4">
            {t("privacy.back")}
          </Link>
        </div>
      </article>
    </main>
  );
}
