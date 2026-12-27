import { ToolsPage } from "./pages/ToolsPage";
import { WorkoutsPage } from "./pages/WorkoutsPage";
import { AgentsPage } from "./pages/AgentsPage";
import { renderToStaticMarkup } from "react-dom/server";
import i18n from "./i18n";
import { GuestWelcome } from "./components/GuestWelcome";
import { MethodologyPage } from "./pages/MethodologyPage";
import { PrivacyPage } from "./pages/PrivacyPage";
import { localizedPath, publicLanguage, publicPaths, setMetadata } from "./publicPages";
import { PAGE } from "./styles";

export { publicPaths };

export async function renderPage(doc: Document, path: string, origin: string) {
  const lang = publicLanguage(path)!;
  await i18n.changeLanguage(lang);
  setMetadata(doc, path, origin);
  const other = lang === "ru" ? "en" : "ru";
  const root = doc.getElementById("root")!;
  root.innerHTML = renderToStaticMarkup(<div className="journal-shell">
    <header className="journal-header"><div className="journal-bar">
      <h1><a href={localizedPath("/", lang)}>Endurance Hunters</a></h1>
      <a href={localizedPath(path, other)} hrefLang={other}>{other.toUpperCase()}</a>
    </div></header>
    {path.endsWith("/library") ? <MethodologyPage /> :
      path.endsWith("/tools") ? <ToolsPage /> :
      path.endsWith("/workouts") ? <WorkoutsPage /> :
      path.endsWith("/ai") ? <AgentsPage origin={origin} /> :
      path.endsWith("/privacy") ? <PrivacyPage /> : <GuestWelcome />}
    {!path.endsWith("/") && <footer className={PAGE + " flex flex-wrap gap-5 underline"}>
      <a href={localizedPath("/tools", lang)}>{i18n.t("tools.heading")}</a>
      <a href={localizedPath("/workouts", lang)}>{i18n.t("workouts.heading")}</a>
      <a href={localizedPath("/library", lang)}>{i18n.t("methodology.title")}</a>
      <a href={localizedPath("/privacy", lang)}>{i18n.t("privacy.link")}</a>
    </footer>}
  </div>);
}
