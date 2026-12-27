import { useTranslation } from "react-i18next";
import { Link } from "../router";
import { BODY, CARD, PAGE, SECONDARY_BUTTON, SECTION_TITLE } from "../styles";

const repo = "https://github.com/dream77r/endurance-hunters";
const sources = repo + "/tree/main/integrations/";

const download = repo + "/releases/download/community-kit-v1.0.0/endurance-hunters-";
const packages: Record<string, string[]> = {
  browserBody: ["chromium.zip", "firefox.zip"],
  templatesBody: ["community-kit.zip"],
  indoor: ["indoor-rides.zip"],
  widgets: ["club-widgets.zip"],
  vscode: ["workouts.vsix"],
};

export function IntegrationsPage() {
  const { t, i18n } = useTranslation();
  const ru = i18n.resolvedLanguage === "ru";
  const items = [
    ["Obsidian", "obsidian", "obsidianAction", "https://community.obsidian.md/plugins/endurance-hunters"],
    ["ChatGPT · Codex · BB · OpenCode", "AI", "aiAction", "/ai"],
    ["FIT · GPX · TCX · ZWO · ERG · MRC", "filesTools", "openTool", "/tools/fit-converter"],
    ["Zwift · Intervals.icu · TrainerDay", "indoor", "indoorAction", "/workouts/builder"],
    [t("widgets.heading"), "widgets", "widgetAction", "/widgets"],
    [t("hub.partners"), "partnersBody", "partnerAction", "/tools/race-plan"],
    [t("hub.templates"), "templatesBody", "templateAction", repo + "/releases/tag/community-kit-v1.0.0"],
    ["CasaOS · Runtipi · Coolify · GHCR", "selfhosted", "manual", repo + "/tree/main/deploy/selfhosted"],
    ["AI Coach Benchmark & Dataset", "benchmark", "manual", repo + "/tree/main/benchmarks/ai-coach"],
    [t("hub.browser"), "browserBody", "manual", sources + "browser"],
    ["Raycast", "raycast", "manual", "https://github.com/dream77r/extensions/tree/endurance-hunters/extensions/endurance-hunters"],
    ["VS Code", "vscode", "manual", sources + "vscode"],
    ["Garmin Connect IQ", "garmin", "manual", sources + "connect-iq"],
    ["Python SDK", "sdk", "manual", sources + "sdk"],
    ["Home Assistant", "home", "manual", sources + "home-assistant"],
    ["Telegram", "telegram", "manual", sources + "telegram"],
    [t("hub.contribute"), "contributeBody", "contributeAction", repo + "/blob/main/docs/" + (ru ? "ru/" : "") + "community.md"],
  ];
  return <main className={PAGE + " space-y-6"}>
    <header className="max-w-3xl space-y-3">
      <h1 className="text-2xl font-bold">{t("hub.heading")}</h1>
      <p className={BODY}>{t("hub.intro")}</p>
    </header>
    <div className="grid gap-4 md:grid-cols-2">
      {items.map(([title, body, action, href]) => <article key={body} className={CARD + " flex min-w-0 flex-col items-start gap-4"}>
        <h2 className={SECTION_TITLE}>{title}</h2>
        <p className={BODY + " grow"}>{t("hub." + body)}</p>
        {packages[body] && <div className="flex flex-wrap gap-x-4 gap-y-2">
          {packages[body].map(file => <a key={file} className="text-sm font-bold underline underline-offset-4"
            href={download + file}>{t("hub.files." + file.split(".")[0])}</a>)}
        </div>}
        {href.startsWith("/") ?
          <Link to={href} className={SECONDARY_BUTTON}>{t("hub." + action)}</Link> :
          <a href={href} className={SECONDARY_BUTTON}>{t("hub." + action)}</a>}
      </article>)}
    </div>
  </main>;
}
