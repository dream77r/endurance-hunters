import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { RouteFallback } from "./components/RouteFallback";
import i18n from "./i18n";
import { publicLanguage, setMetadata } from "./publicPages";
import { readSessionToken, SESSION_CHANGED_EVENT } from "./authSession";
import "./index.css";
import { useRoute } from "./router";
import { initTheme } from "./theme";

const OAuthConsent = lazy(() => import("./OAuthConsent"));
const PublicChallengePage = lazy(() =>
  import("./pages/PublicChallengePage").then(module => ({ default: module.PublicChallengePage })),
);
const CoachShowcasePage = lazy(() =>
  import("./pages/CoachShowcasePage").then(module => ({ default: module.CoachShowcasePage })),
);

function Root() {
  const route = useRoute();
  if (window.location.pathname === "/oauth/consent") {
    return <Suspense fallback={<RouteFallback />}><OAuthConsent /></Suspense>;
  }
  if (route.name === "challenge") {
    return <Suspense fallback={<RouteFallback />}><PublicChallengePage slug={route.slug} /></Suspense>;
  }
  if (route.name === "coach") {
    return <Suspense fallback={<RouteFallback />}><CoachShowcasePage coachId={route.coachId} /></Suspense>;
  }
  return <App />;
}

function syncPage() {
  const path = window.location.pathname;
  const lang = publicLanguage(path);
  const diary = (path === "/" || path === "/en/") && readSessionToken();
  setMetadata(document, diary ? "" : path, import.meta.env.VITE_PUBLIC_ORIGIN ?? "");
  if (lang && !diary && lang !== i18n.resolvedLanguage) void i18n.changeLanguage(lang);
  document.documentElement.lang = i18n.resolvedLanguage ?? "ru";
}

syncPage();
window.addEventListener("popstate", syncPage);
window.addEventListener(SESSION_CHANGED_EVENT, syncPage);

const container = document.getElementById("root");

if (!container) {
  throw new Error("Root container #root is missing in index.html");
}

initTheme();

createRoot(container).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
