import { resourceSections } from "./resources";
/**
 * Minimal history-API router. No dependency: the shell renders one calm page
 * and the URL stays shareable (`/c/:slug`, `/coaches/:id/showcase`).
 */

import { useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from "react";

import { useTranslation } from "react-i18next";
import { localizedPath, publicLanguage } from "./publicPages";

export type Route =
  | { name: "today" }
  | { name: "calendar" }
  | { name: "ai_coach" }
  | { name: "stats" }
  | { name: "resource"; path: string }
  | { name: "tools" }
  | { name: "workouts" }
  | { name: "library" }
  | { name: "clubs" }
  | { name: "community" }
  | { name: "pro" }
  | { name: "settings" }
  | { name: "admin" }
  | { name: "agents" }
  | { name: "privacy" }
  | { name: "challenge"; slug: string }
  | { name: "coach"; coachId: string };

export function parseRoute(pathname: string): Route {
  if (publicLanguage(pathname) === "en") pathname = localizedPath(pathname, "ru");
  if (resourceSections.has(pathname)) return { name: "resource", path: pathname };
  const challenge = /^\/c\/([^/]+)\/?$/.exec(pathname);
  if (challenge) return { name: "challenge", slug: decodeURIComponent(challenge[1]) };
  const coach = /^\/coaches\/([^/]+)\/showcase\/?$/.exec(pathname);
  if (coach) return { name: "coach", coachId: decodeURIComponent(coach[1]) };
  switch (pathname) {
    case "/calendar":
      return { name: "calendar" };
    case "/coach":
      return { name: "ai_coach" };
    case "/stats":
      return { name: "stats" };
    case "/tools":
      return { name: "tools" };
    case "/workouts":
      return { name: "workouts" };
    case "/library":
      return { name: "library" };
    case "/clubs":
      return { name: "clubs" };
    case "/community":
    case "/community/":
      return { name: "community" };
    case "/pro":
      return { name: "pro" };
    case "/settings":
      return { name: "settings" };
    case "/admin":
    case "/admin/":
    case "/dream":
    case "/dream/":
      return { name: "admin" };
    case "/ai":
      return { name: "agents" };
    case "/privacy":
      return { name: "privacy" };
    default:
      return { name: "today" };
  }
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.pathname));
  useEffect(() => {
    const update = () => setRoute(parseRoute(window.location.pathname));
    window.addEventListener("popstate", update);
    return () => window.removeEventListener("popstate", update);
  }, []);
  useEffect(() => {
    const { pathname, search, hash } = window.location;
    if (route.name === "admin" && pathname !== "/dream") {
      window.history.replaceState(window.history.state, "", "/dream" + search + hash);
    }
  }, [route]);
  return route;
}

export function navigate(to: string): void {
  if (window.location.pathname + window.location.search + window.location.hash === to) return;
  window.history.pushState({}, "", to);
  if (document.scrollingElement) document.scrollingElement.scrollTop = 0;
  window.dispatchEvent(new PopStateEvent("popstate"));
}

type LinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string };

export function Link({ to, onClick, children, ...rest }: LinkProps) {
  const { i18n } = useTranslation();
  to = localizedPath(to, i18n.resolvedLanguage ?? "ru");
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    onClick?.(event);
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigate(to);
  }
  return (
    <a {...rest} href={to} onClick={handleClick}>
      {children}
    </a>
  );
}
