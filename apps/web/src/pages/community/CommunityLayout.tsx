import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "../../router";

export const sharedViews = ["clubs", "challenges", "events", "stats", "segments"] as const;
export const localViews = ["group", "club", "feed", "share", "coach"] as const;
type LocalView = typeof localViews[number];
type View = LocalView | typeof sharedViews[number];

export function localPath(view: LocalView) {
  return view === "feed" ? "/clubs" : "/clubs?view=" + view;
}

function subscribe(update: () => void) {
  window.addEventListener("popstate", update);
  return () => window.removeEventListener("popstate", update);
}

export function useCommunitySearch() {
  return useSyncExternalStore(subscribe, () => location.search, () => "");
}

export function CommunityLayout({ active, children, hasSession }: {
  active: View; children: ReactNode; hasSession: boolean;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const local = localViews.some(view => view === active);
  const title = (view: View) => t(view === "clubs" ? "groups.directory" :
    localViews.some(v => view === v) ? "social.tab_" + view : "community.views." + view);

  return <main className="journal-page community-layout">
    <h2>{t("nav.community")}</h2>
    {hasSession ? <div className="community-grid">
      <nav aria-label={t("nav.community")}>
        <button className="community-menu" aria-controls="community-links" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>
          {active !== "challenges" && t(local ? "groups.local" : "groups.shared") + " · "}{title(active)}
          <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
            <path d="M4 7l6 6 6-6" stroke="currentColor" strokeWidth="2" fill="none" />
          </svg>
        </button>
        <div id="community-links" data-expanded={expanded} onClick={() => setExpanded(false)}>
          <Link to="/community" aria-current={active === "challenges" ? "page" : undefined}>{title("challenges")}</Link>
          <h3>{t("groups.shared")}</h3>
          {sharedViews.filter(view => view !== "challenges").map(view => <Link key={view} to={"/community?view=" + view}
            aria-current={active === view ? "page" : undefined}>{title(view)}</Link>)}
          <h3>{t("groups.local")}</h3>
          {localViews.map(view => <Link key={view} to={localPath(view)}
            aria-current={active === view ? "page" : undefined}>{title(view)}</Link>)}
        </div>
      </nav>
      <div className="min-w-0">
        <h3 className="community-heading">{title(active)}</h3>
        {children}
      </div>
    </div> : <p className="mt-4">{t("common.loginRequired")}</p>}
  </main>;
}
