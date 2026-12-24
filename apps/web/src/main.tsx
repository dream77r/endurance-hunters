import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { RouteFallback } from "./components/RouteFallback";
import "./i18n";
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
