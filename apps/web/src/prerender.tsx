import { ToolsPage } from "./pages/ToolsPage";
import { WorkoutsPage } from "./pages/WorkoutsPage";
import { AgentsPage } from "./pages/AgentsPage";
import { renderToStaticMarkup } from "react-dom/server";
import i18n from "./i18n";
import { GuestWelcome } from "./components/GuestWelcome";
import { MethodologyPage } from "./pages/MethodologyPage";
import { PrivacyPage } from "./pages/PrivacyPage";
import { localizedPath, publicLanguage, publicPaths, setMetadata } from "./publicPages";
import { ResourcePage } from "./pages/ResourcePage";
import { resourceSections } from "./resources";
import { PublicNavigation } from "./components/PublicNavigation";
import { GitHubLink } from "./components/GitHubLink";
import { SECONDARY_BUTTON } from "./styles";

export { publicPaths };

export async function renderPage(doc: Document, path: string, origin: string) {
  const lang = publicLanguage(path)!;
  await i18n.changeLanguage(lang);
  setMetadata(doc, path, origin);
  // Start the local fonts with the stylesheet, before the browser measures the menu.
  for (const subset of lang === "ru" ? ["latin", "cyrillic"] : ["latin"]) {
    const font = doc.createElement("link");
    font.rel = "preload";
    font.setAttribute("as", "font");
    font.type = "font/woff2";
    font.crossOrigin = "anonymous";
    font.href = `/fonts/jetbrains-mono/${subset}.woff2`;
    doc.head.append(font);
  }
  const other = lang === "ru" ? "en" : "ru";
  const base = localizedPath(path, "ru");
  const Brand = path.endsWith("/") ? "h1" : "div";
  const root = doc.getElementById("root")!;
  root.innerHTML = renderToStaticMarkup(<div className="journal-shell" data-prerendered={path.endsWith("/") ? undefined : ""}>
    <header className="journal-header"><div className="journal-bar">
      <Brand className="journal-brand"><a href={localizedPath("/", lang)}>
        <svg viewBox="0 0 32 26" aria-hidden="true">
          <path d="M2 21 13 4l5 8m-8 9L21 4l9 17H17l4-6" />
        </svg>{i18n.t("brand.name")}
      </a></Brand>
      <div className="journal-header-tools">
        <GitHubLink fetchStars={false} />
        <a href={localizedPath(path, other)} hrefLang={other}
          className="rounded-[10px] bg-[var(--eh-subtle)] px-3 py-1.5 text-xs font-semibold">{other.toUpperCase()}</a>
      </div>
      <a href="#public-pages" className="flex size-11 items-center justify-center"
        aria-label={i18n.t("discovery.sections")}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18M3 12h18M3 18h18" /></svg>
      </a>
    </div></header>
    {!path.endsWith("/") && <div className="mx-auto flex max-w-5xl px-5 pt-4 sm:justify-end sm:px-6">
      <a className={SECONDARY_BUTTON} href={localizedPath("/", lang)}>{i18n.t("discovery.start")}</a>
    </div>}
    {resourceSections.has(base) ? <ResourcePage path={base} /> :
      path.endsWith("/library") ? <MethodologyPage /> :
      path.endsWith("/tools") ? <ToolsPage /> :
      path.endsWith("/workouts") ? <WorkoutsPage /> :
      path.endsWith("/ai") ? <AgentsPage origin={origin} /> :
      path.endsWith("/privacy") ? <PrivacyPage /> : <GuestWelcome />}
    {!path.endsWith("/") && <PublicNavigation />}
  </div>);
}
