import { useTranslation } from "react-i18next";
import { Link } from "../router";
import { PAGE } from "../styles";

const pages = [
  ["/tools", "tools.heading"], ["/workouts", "workouts.heading"], ["/guides", "guides.heading"],
  ["/widgets", "widgets.heading"], ["/integrations", "hub.heading"], ["/ai", "agents.heading"],
  ["/library", "publicPage.guide"],
];

export function PublicNavigation({ landing = false }: { landing?: boolean }) {
  const { t } = useTranslation();
  const className = "text-sm font-medium text-[var(--eh-ink)] underline-offset-4 hover:text-[var(--eh-salmon-deep)] hover:underline";
  const nav = <nav id="public-pages" aria-label={t("discovery.sections")} className="grid scroll-mt-28 gap-2.5 sm:grid-cols-2">
    {pages.map(([path, key]) => <Link className={className + " flex items-baseline gap-2"} key={path} to={path}>
      <span aria-hidden="true" className="text-[var(--eh-salmon-deep)]">↗</span>{t(key)}
    </Link>)}
    {!landing && <Link className={className} to="/privacy">{t("privacy.link")}</Link>}
  </nav>;
  if (landing) return <section className="mt-5 space-y-3 rounded-[14px] border border-[var(--eh-border)] bg-[var(--eh-bg)] p-5">
    <h2 className="text-xs font-medium uppercase tracking-[0.08em] text-[var(--eh-ink-3)]">{t("discovery.explore")}</h2>{nav}
  </section>;
  return <footer className={PAGE + " space-y-4 border-t border-[var(--eh-border)] print:hidden"}>
    <Link to="/" className={className}>{t("discovery.start")} →</Link>
    {nav}
  </footer>;
}
