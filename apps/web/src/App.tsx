import { PublicNavigation } from "./components/PublicNavigation";
import { extensions } from "./extensions";
import { AgentsPage } from "./pages/AgentsPage";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { apiRequest, isUserProfile, type Navigator, type UserProfile } from "./api";
import { AuthPanel } from "./components/AuthPanel";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { GitHubLink } from "./components/GitHubLink";
import { BrandMark } from "./components/BrandMark";
import { LanguageToggle } from "./components/LanguageToggle";
import { OnboardingTour, TOUR_DONE_KEY } from "./components/OnboardingTour";
import {
  ProfileAvatar,
  profilePrimaryText,
  profileSecondaryText,
} from "./components/ProfileIdentity";
import { RouteFallback } from "./components/RouteFallback";
import { ThemeToggle } from "./components/ThemeToggle";
import { isDemoSession, readSessionToken, readSessionUserId, SESSION_CLEARED_EVENT } from "./authSession";
import { Link, navigate, useRoute, type Route } from "./router";
import { PrivacyPage } from "./pages/PrivacyPage";
import { TodayWindowPage } from "./pages/TodayWindowPage";

const FeedbackModal = lazy(() =>
  import("./components/FeedbackModal").then(module => ({ default: module.FeedbackModal })),
);
const AdminPage = lazy(() =>
  import("./pages/AdminPage").then(module => ({ default: module.AdminPage })),
);
const AiCoachPage = lazy(() =>
  import("./pages/AiCoachPage").then(module => ({ default: module.AiCoachPage })),
);
const CalendarAndNavigatorPage = lazy(() =>
  import("./pages/CalendarAndNavigatorPage").then(module => ({ default: module.CalendarAndNavigatorPage })),
);
const ResourcePage = lazy(() =>
  import("./pages/ResourcePage").then(module => ({ default: module.ResourcePage })),
);
const ToolsPage = lazy(() =>
  import("./pages/ToolsPage").then(module => ({ default: module.ToolsPage })),
);
const WorkoutsPage = lazy(() =>
  import("./pages/WorkoutsPage").then(module => ({ default: module.WorkoutsPage })),
);
const MethodologyPage = lazy(() =>
  import("./pages/MethodologyPage").then(module => ({ default: module.MethodologyPage })),
);
const ProAnalyticsPage = lazy(() =>
  import("./pages/ProAnalyticsPage").then(module => ({ default: module.ProAnalyticsPage })),
);
const SettingsIntegrationsPage = lazy(() =>
  import("./pages/SettingsIntegrationsPage").then(module => ({ default: module.SettingsIntegrationsPage })),
);
const SocialClubsPage = lazy(() =>
  import("./pages/SocialClubsPage").then(module => ({ default: module.SocialClubsPage })),
);
const CommunityPage = lazy(() =>
  import("./pages/CommunityPage").then(module => ({ default: module.CommunityPage })),
);

const destinations = {
  today: "/", week: "/calendar", coach: "/coach", library: "/library", thresholds: "/calendar?tool=thresholds",
  summary: "/stats", trends: "/pro", activity: "/pro?view=session",
  clubs: "/community?view=clubs", challenges: "/community", meetings: "/community?view=events",
  awards: "/community?view=stats", records: "/community?view=segments", group: "/clubs?view=group",
  localClub: "/clubs?view=club", feed: "/clubs", share: "/clubs?view=share", survey: "/clubs?view=coach",
  profile: "/settings#profile", appearance: "/settings#appearance", garmin: "/settings#garmin",
  files: "/settings#device-files", cloud: "/settings#wearables-sync", intervals: "/settings#intervals",
  assistant: "/settings#ai-coach", facts: "/settings#athlete-facts", history: "/settings#activities-history",
  priority: "/settings#priority", tokens: "/settings#tokens",
};

function ActionSearch({ close }: { close: () => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const normalize = (value: string) => value.toLowerCase().replaceAll("ё", "е").replaceAll("₂", "2").trim();
  const words = normalize(query).split(/\s+/);
  const results = query.trim() ? Object.entries(destinations).filter(([key]) =>
    words.every(word => normalize(t("find." + key)).includes(word))) : [];
  return <div className="action-search">
    <input type="search" aria-label={t("find.label")} placeholder={t("find.label")}
      value={query} onChange={event => setQuery(event.target.value)}
      onKeyDown={event => {
        if (event.key === "Enter" && results.length && !event.nativeEvent.isComposing) {
          close();
          setQuery("");
          navigate(results[0][1]);
        }
      }} />
    {query.trim() && <nav aria-label={t("find.label")}>
      {!results.length && <p role="status">{t("find.empty")}</p>}
      {results.map(([key, to]) => <Link key={key} to={to} onClick={() => { close(); setQuery(""); }}>
        {t("find." + key)}
      </Link>)}
    </nav>}
  </div>;
}

const NAV: Array<{ to: string; key: string; route: Route["name"] }> = [
  { to: "/", key: "today", route: "today" },
  { to: "/calendar", key: "calendar", route: "calendar" },
  { to: "/coach", key: "coach", route: "ai_coach" },
  { to: "/stats", key: "stats", route: "stats" },
  { to: "/library", key: "library", route: "library" },
  { to: "/community", key: "community", route: "community" },
  { to: "/settings", key: "settings", route: "settings" },
];

const icons: Record<string, string> = {
  today: "M3 17h18M6 20h12M7 14a5 5 0 0 1 10 0M12 3v3M4 6l2 2m14-2-2 2M2 12h2m16 0h2",
  calendar: "M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18M8 15h2",
  coach: "M4 6h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-5 3v-3H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Zm4 5h8m-8 3h5",
  stats: "M5 19v-7m7 7V5m7 14v-10M3 19h18",
  settings: "M3 7h4m4 0h10M3 17h10m4 0h4M7 7a2 2 0 1 0 4 0 2 2 0 0 0-4 0m6 10a2 2 0 1 0 4 0 2 2 0 0 0-4 0",
};

const menuIcons: Record<string, string> = {
  community: "M4 20v-2a5 5 0 0 1 5-5h2a5 5 0 0 1 5 5v2M10 3a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Zm7 1a3 3 0 0 1 0 6m0 3a5 5 0 0 1 4 5v2",
  library: "M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2V4Zm20 0h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7V4Z",
  pro: "M3 17l6-6 4 4 8-8m0 0h-5m5 0v5",
  tips: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm-2.3-11.5a2.5 2.5 0 0 1 4.8.8c0 1.7-2.5 2-2.5 3.4m0 3.3h.01",
  feedback: "M8 7a4 4 0 0 1 8 0v1h-8V7Zm-1 4h10v4a5 5 0 0 1-10 0v-4ZM4 9l3 2m13-2-3 2M3 14h4m10 0h4M5 19l2.5-2M19 19l-2.5-2M9 4 7.5 2.5M15 4l1.5-1.5",
};

function PageBoundary({ children }: { children: ReactNode }) {
  // On the first visit React can leave the built HTML in place until the lazy
  // page resolves. A fallback would replace the article with a loading message.
  // The diary keeps the same boundary when switching between its tabs.
  const [hasArticle] = useState(() => Boolean(document.querySelector("#root > [data-prerendered]")));
  return hasArticle ? children : <Suspense fallback={<RouteFallback />}>{children}</Suspense>;
}

export default function App() {
  const { t } = useTranslation();
  const route = useRoute();
  const [loginOpen, setLoginOpen] = useState(false);
  const [hasSession, setHasSession] = useState(() => readSessionToken() !== null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [tourDone, setTourDone] = useState(() => {
    try {
      return window.localStorage.getItem(TOUR_DONE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [tourRequested, setTourRequested] = useState(false);
  const [tourRun, setTourRun] = useState(0);
  const [feedbackOpen, setFeedbackOpen] = useState(false);

  function handleSessionChange(authenticated: boolean) {
    setHasSession(authenticated);
    if (authenticated) setSessionExpired(false);
    else {
      setTourRequested(false);
      setProfile(null);
    }
  }

  const closeTour = useCallback(() => {
    try {
      window.localStorage.setItem(TOUR_DONE_KEY, "1");
    } catch {
      /* The tour still closes for this session. */
    }
    setTourDone(true);
    setTourRequested(false);
  }, []);

  const demo = hasSession && isDemoSession();
  const calendarOpen = route.name === "calendar";
  const morning = route.name === "today";
  const isPublicSection = ["resource", "tools", "workouts", "agents", "library", "privacy"].includes(route.name);
  const Brand = isPublicSection ? "div" : "h1";
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function dismiss(event: Event) {
      if (menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) {
        menu.current.open = false;
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("focusin", dismiss);
    };
  }, []);
  const [draft, setDraft] = useState<Navigator>();
  useEffect(() => {
    if (!calendarOpen || !hasSession) setDraft(undefined);
  }, [calendarOpen, hasSession]);
  useEffect(() => {
    function onExpired() {
      setHasSession(false);
      setLoginOpen(false);
      setSessionExpired(true);
      setTourRequested(false);
      setDraft(undefined);
      if (!/^\/(community|clubs)\/?$/.test(location.pathname)) navigate("/");
    }
    window.addEventListener(SESSION_CLEARED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_CLEARED_EVENT, onExpired);
  }, []);
  const primary = hasSession && !demo;
  useEffect(() => {
    if (!primary) {
      setProfile(null);
      return;
    }
    const abort = new AbortController();
    apiRequest<unknown>("/profile", { signal: abort.signal })
      .then((data) => {
        if (!abort.signal.aborted && isUserProfile(data)) setProfile(data);
      })
      .catch(() => { /* Keep menu usable if profile endpoint is unavailable. */ });
    return () => abort.abort();
  }, [primary]);
  const inCommunity = route.name === "community" || route.name === "clubs";
  const showTour = primary && (tourRequested || (!tourDone && !inCommunity));
  const account = (
    <AuthPanel
      key={demo ? "demo" : "account"}
      onChange={handleSessionChange}
      open={loginOpen}
      setOpen={setLoginOpen}
      hideStatus={primary}
    />
  );
  const links = (daily: boolean) => (
    <ul>
      {NAV.filter(item => (item.key !== "community" || primary) &&
        (hasSession || (item.key !== "pro" && item.key !== "stats")) && (!primary || Boolean(icons[item.key]) === daily))
        .map(item => {
          const active = route.name === item.route || (item.key === "community" && inCommunity) || (item.key === "stats" && route.name === "pro");
          const iconPath = daily ? icons[item.key] : (menuIcons[item.key] ?? icons[item.key]);
          return (
        <li key={item.key}>
          <Link to={item.to} data-nav-key={item.key} aria-current={active ? "page" : undefined}>
            {iconPath && <svg aria-hidden="true" viewBox="0 0 24 24"><path d={iconPath} /></svg>}
            {t(daily && item.key === "pro" ? "pro.title" : daily && item.key === "clubs" ? "social.clubsTitle" : `nav.${item.key}`)}
          </Link>
        </li>
          );
        })}
    </ul>
  );
  return (
    <div data-calendar={calendarOpen} data-daily={primary} className="journal-shell">
      <header className="journal-header">
        <div className="journal-bar">
          <Brand className="journal-brand"><Link to="/">
            <BrandMark />{t("brand.name")}
          </Link></Brand>
          {primary && <nav className="daily-nav" aria-label={t("nav.label")}>{links(true)}</nav>}
          {!primary && (
            <div className="journal-header-tools">
              <GitHubLink />
              <ThemeToggle />
              <LanguageToggle />
            </div>
          )}
          {demo && account}
          <details ref={menu} key={route.name + String(hasSession)} className="journal-menu"
            onKeyDown={e => {
              if (e.key === "Escape") {
                e.currentTarget.open = false;
                e.currentTarget.querySelector("summary")?.focus();
              }
            }}>
            <summary>
              {primary && profile ? (
                <span className="journal-menu-avatar" aria-hidden="true">
                  <ProfileAvatar profile={profile} />
                </span>
              ) : (
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18" /></svg>
              )}
              <span className={primary ? "" : "sr-only"}>{t(primary ? "nav.more" : "nav.label")}</span>
            </summary>
            <div>
              {primary && <ActionSearch close={() => { if (menu.current) menu.current.open = false; }} />}
              <nav aria-label={t(primary ? "nav.more" : "nav.label")}>{links(false)}</nav>
              {primary && (
                <button
                  type="button"
                  className="journal-tips-button"
                  onClick={() => {
                    if (menu.current) menu.current.open = false;
                    setTourRequested(true);
                    setTourRun((value) => value + 1);
                  }}
                >
                  <svg aria-hidden="true" viewBox="0 0 24 24"><path d={menuIcons.tips} /></svg>
                  {t("tour.showTips")}
                </button>
              )}
              <button
                type="button"
                className="journal-tips-button"
                onClick={() => {
                  if (menu.current) menu.current.open = false;
                  setFeedbackOpen(true);
                }}
              >
                <svg aria-hidden="true" viewBox="0 0 24 24"><path d={menuIcons.feedback} /></svg>
                {t("feedback.menuButton")}
              </button>
              {primary && profile && (
                <div className="journal-profile-section">
                  <Link
                    to="/settings#profile"
                    className="journal-profile-card"
                    onClick={() => {
                      if (menu.current) menu.current.open = false;
                    }}
                  >
                    <ProfileAvatar profile={profile} />
                    <span className="journal-profile-meta">
                      <strong>{profilePrimaryText(profile)}</strong>
                      <span>{profileSecondaryText(profile, t)}</span>
                    </span>
                  </Link>
                </div>
              )}
              {primary && <div className="journal-profile"><GitHubLink /><ThemeToggle /><LanguageToggle />{account}</div>}
              {!primary && <div className="journal-profile"><GitHubLink /><ThemeToggle /></div>}
            </div>
          </details>
        </div>
      </header>
      {sessionExpired && !hasSession && (
        <p role="status" className="mx-auto max-w-5xl px-4 py-2 text-sm text-[var(--eh-ink-2)]">
          {t("auth.sessionExpired")}
        </p>
      )}
      {!hasSession && !morning && <div className="mx-auto max-w-5xl px-5 pt-4 sm:px-6">{account}</div>}
      {demo && <p className="mx-auto max-w-5xl px-5 py-2 text-sm sm:px-6">{t("guest.readOnly")}</p>}

      <ErrorBoundary resetKey={route.name + String(hasSession)}>
        {primary && profile && !inCommunity && extensions.Session &&
          <extensions.Session key={profile.id} user={profile.id} page={route.name} />}
        <PageBoundary key={isPublicSection ? route.name : "diary"}>
          {route.name === "calendar" ? (
            <CalendarAndNavigatorPage suggestion={draft} key={hasSession ? "athlete" : "guest"} hasSession={hasSession} />
          ) : route.name === "ai_coach" ? (
            <AiCoachPage key={hasSession ? "athlete" : "guest"} hasSession={hasSession} />
          ) : route.name === "resource" ? (
            <ResourcePage key={route.path} path={route.path} />
          ) : route.name === "tools" ? (
            <ToolsPage />
          ) : route.name === "workouts" ? (
            <WorkoutsPage />
          ) : route.name === "library" ? (
            <MethodologyPage onPrepare={primary ? recommendation => {
              setDraft(recommendation);
              navigate("/calendar");
            } : undefined} />
          ) : route.name === "clubs" ? (
            <SocialClubsPage key={hasSession ? "athlete" : "guest"} hasSession={hasSession} />
          ) : route.name === "community" ? (
            <CommunityPage
              key={profile?.id ?? readSessionUserId()}
              hasSession={primary}
              profileTimezone={profile?.timezone}
            />
          ) : route.name === "stats" || route.name === "pro" ? (
            <ProAnalyticsPage
              key={hasSession ? "athlete" : "guest"}
              hasSession={hasSession}
              initialTab={route.name === "stats" ? "summary" : "analytics"}
            />
          ) : route.name === "settings" ? (
            <SettingsIntegrationsPage
              key={hasSession ? "athlete" : "guest"}
              hasSession={hasSession}
              profile={profile}
              onProfileChange={setProfile}
            />
          ) : route.name === "admin" ? (
            <AdminPage
              key={hasSession ? "athlete" : "guest"}
              hasSession={hasSession}
              profileTimezone={profile?.timezone}
            />
          ) : route.name === "agents" ? (
            <AgentsPage origin={import.meta.env.VITE_PUBLIC_ORIGIN ?? ""} />
          ) : route.name === "privacy" ? (
            <PrivacyPage />
          ) : (
            <TodayWindowPage
              key={hasSession ? "athlete" : "guest"}
              hasSession={hasSession}
              onSessionChange={handleSessionChange}
            />
          )}
        </PageBoundary>
      </ErrorBoundary>
      {isPublicSection && <PublicNavigation />}
      {showTour && <OnboardingTour key={tourRun} onDone={closeTour} />}
      {feedbackOpen && (
        <ErrorBoundary resetKey={route.name}>
          <Suspense fallback={<RouteFallback />}>
            <FeedbackModal
              open
              onClose={() => setFeedbackOpen(false)}
              hasSession={hasSession}
              defaultEmail={profile?.email}
            />
          </Suspense>
        </ErrorBoundary>
      )}
    </div>
  );
}
