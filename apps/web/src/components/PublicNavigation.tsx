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
  const className = "text-sm font-semibold underline-offset-4 hover:underline";
  const nav = <nav id="public-pages" aria-label={t("discovery.sections")} className="grid scroll-mt-28 gap-3 sm:grid-cols-2">
    {pages.map(([path, key]) => <Link className={className + " flex items-baseline gap-2"} key={path} to={path}>
      <span aria-hidden="true" className="text-[var(--eh-salmon-deep)]">↗</span>{t(key)}
    </Link>)}
    {!landing && <Link className={className} to="/privacy">{t("privacy.link")}</Link>}
  </nav>;
  if (landing) return <section className="mt-6 space-y-4 rounded-2xl bg-[var(--eh-subtle)] p-5">
    <h2 className="font-bold">{t("discovery.explore")}</h2>{nav}
  </section>;
  return <footer className={PAGE + " space-y-4 border-t border-[var(--eh-border)] print:hidden"}>
    <Link to="/" className={className}>{t("discovery.start")} →</Link>
    {nav}
  </footer>;
}
