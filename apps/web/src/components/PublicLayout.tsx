import { useTranslation } from "react-i18next";

import { Link } from "../router";
import { LanguageToggle } from "./LanguageToggle";
import { CARD, PAGE } from "../styles";

export function PublicLayout({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <div className="min-h-screen bg-[var(--eh-page)] text-[var(--eh-ink)]">
      <header className="mx-auto flex max-w-3xl items-end justify-between px-6 pb-6 pt-10">
        <div>
          <p className="text-xs uppercase tracking-[0.18em] text-[var(--eh-ink-3)]">{t("brand.kicker")}</p>
          <Link to="/" className="mt-1 block text-2xl font-medium tracking-tight">
            {t("brand.name")}
          </Link>
        </div>
        <LanguageToggle />
      </header>
      <main className={PAGE}>
        <div className="mx-auto max-w-3xl space-y-6">
          <div className={CARD}>{children}</div>
        </div>
      </main>
    </div>
  );
}
