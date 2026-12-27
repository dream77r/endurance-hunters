import { useTranslation } from "react-i18next";
import { Link } from "../router";
import { BODY, CARD, MUTED, PAGE } from "../styles";

const repo = "https://github.com/dream77r/endurance-hunters";

export function connectionExamples(origin: string) {
  const hosted = ["https://endurance-hunters.ru", "https://endurance-hunters.org"].includes(origin);
  const url = hosted ? "https://endurance-hunters.org/api/mcp" : "https://your-domain.example/api/mcp";
  return {
    hosted, url,
    claudeCode: `claude mcp add --transport http endurance ${url}`,
    codex: `codex mcp add endurance --url ${url}\ncodex mcp login endurance`,
    opencode: JSON.stringify({ mcp: { endurance: { type: "remote", url } } }, null, 2),
    cursor: JSON.stringify({ mcpServers: { endurance: { url } } }, null, 2),
    bb: `bb mcp-gateway add ${url} --name "Endurance Hunters" --slug endurance --home project`,
  };
}

export function AgentsPage({ origin }: { origin: string }) {
  const { t } = useTranslation();
  const examples = connectionExamples(origin);
  const link = "font-semibold underline underline-offset-4";
  return (
    <main className={PAGE}>
      <article className={CARD + " space-y-6 break-words"}>
        <header>
          <h2>{t("agents.heading")}</h2>
          <p className={BODY}>{t("agents.intro")}</p>
        </header>
        <section className="space-y-2">
          <h3>{t("agents.local")}</h3>
          <p className={BODY}>{t("agents.pace")}</p>
          <a className={link} href={repo + "/tree/main/integrations/skills"}>{t("agents.skills")}</a>
        </section>
        <section className="space-y-3">
          <h3>{t("agents.connect")}</h3>
          <p className={BODY}>{t(examples.hosted ? "agents.hosted" : "agents.self")}</p>
          <code className="block select-all break-all">{examples.url}</code>
          <p className={BODY}>{t("agents.web")}</p>
          {([
            ["Claude Code", examples.claudeCode], ["Codex CLI", examples.codex],
            ["OpenCode · opencode.json", examples.opencode], ["Cursor · mcp.json", examples.cursor],
            ["BB", examples.bb],
          ] as const).map(([name, snippet]) => (
            <details className="border-t border-[var(--eh-border)] pt-3" key={name}>
              <summary className="cursor-pointer font-semibold">{name}</summary>
              <pre className="mt-3 select-all whitespace-pre-wrap break-all text-sm">{snippet}</pre>
            </details>
          ))}
        </section>
        <section className="space-y-2">
          <h3>{t("agents.access")}</h3>
          <p className={BODY}>{t("agents.consent")}</p>
          <blockquote className="border-l-2 border-[var(--eh-salmon-deep)] pl-4">{t("agents.try")}</blockquote>
          <p className={MUTED}>{t("agents.stop")}</p>
          <Link className={link} to="/privacy">{t("privacy.link")}</Link>
        </section>
        <section id="support" className="space-y-2">
          <h3>{t("agents.support")}</h3>
          <p className={BODY}>{t("agents.safe")}</p>
          <a className={link} href={repo + "/issues"}>GitHub Issues</a>
        </section>
        <Link className={link + " block"} to="/">{t("privacy.back")}</Link>
      </article>
    </main>
  );
}
