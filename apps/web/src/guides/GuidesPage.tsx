import { useTranslation } from "react-i18next";
import { Link } from "../router";
import { BODY, CARD, PAGE, SECONDARY_BUTTON, SECTION_TITLE } from "../styles";
import { guideSlugs, guideUpdated } from "./catalog";

const strava = "https://support.strava.com/en-us/articles/15401919-how-do-i-export-my-strava-data";
const project = "https://github.com/dream77r/endurance-hunters";
const goldenCheetah = "https://github.com/GoldenCheetah/GoldenCheetah";
const endurain = "https://github.com/endurain-project/endurain";
const fitTrackee = "https://github.com/SamR1/FitTrackee";
const openAthlete = "https://github.com/openathleteorg/openathlete";
const workoutTracker = "https://github.com/jovandeginste/workout-tracker";
const roadRules = "https://worldathletics.org/download/download?filename=d88c772f-56b5-4945-a3a9-0a9d53a8b29d.pdf&urlslug=Competition+and+Technical+Rules+%E2%80%93+2024+Edition#page=252";
type Guide = { next: string; sources: string[]; sectionLinks?: string[] };
const guides: Record<typeof guideSlugs[number], Guide> = {
  "trainingpeaks-alternative": {
    next: "/guides/docker-self-host",
    sectionLinks: ["", "/tools/triathlon", "/tools/workout-converter", "/guides/docker-self-host", ""],
    sources: [
      "https://www.trainingpeaks.com/get-started-coach/",
      "https://www.intervals.icu/pricing/",
      goldenCheetah,
      openAthlete,
      project,
    ],
  },
  "intervals-icu-alternative": {
    next: "/guides/docker-self-host",
    sectionLinks: ["", "/tools/fit-converter", "", "/ai", ""],
    sources: [
      "https://www.intervals.icu/features/open-api/",
      "https://www.intervals.icu/pricing/",
      project,
      goldenCheetah,
      openAthlete,
    ],
  },
  "strava-archive": { next: "/guides/fit-gpx-tcx", sources: [strava] },
  "fit-gpx-tcx": {
    next: "/tools/fit-converter",
    sources: [
      "https://developer.garmin.com/fit/file-types/activity",
      "https://www.topografix.com/GPX.asp",
      strava,
    ],
  },
  "docker-self-host": {
    next: "/guides/strava-archive",
    sectionLinks: ["", "", "/integrations", "", ""],
    sources: [
      project + "#try-it-locally",
      "https://docs.docker.com/reference/cli/docker/compose/up/",
      endurain,
      fitTrackee,
      workoutTracker,
    ],
  },
  "mcp-weekly-review": {
    next: "/ai",
    sectionLinks: ["", "", "", "/tools/summary", ""],
    sources: [
      project + "/blob/main/integrations/TOOLS.md",
      "https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization",
    ],
  },
  "chatgpt-claude-ai-coach": {
    next: "/ai",
    sectionLinks: ["", "/guides/mcp-weekly-review", "/integrations", ""],
    sources: [
      "https://modelcontextprotocol.io/registry/about",
      "https://developers.openai.com/plugins/concepts/plugins",
      "https://claude.com/docs/directory/publish",
      project + "/blob/main/integrations/TOOLS.md",
    ],
  },
  "10k-pacing": {
    next: "/tools/pace",
    sources: [roadRules],
  },
  "marathon-pacing-330": {
    next: "/tools/race-plan#marathon",
    sources: [roadRules],
  },
  "half-ironman-5h": {
    next: "/tools/triathlon#half",
    sources: [
      "https://www.ironman.com/training/getting-started/first-ironman-703-triathlon-experience",
    ],
  },
  "zwift-zwo": { next: "/workouts", sources: ["https://support.zwift.com/en_us/-ryGOTVEPs"] },
  "compare-training-diaries": {
    next: "/guides/fit-gpx-tcx",
    sectionLinks: ["/tools/fit-converter", "", "", "", "/guides/docker-self-host", ""],
    sources: [
      project,
      "https://www.intervals.icu/pricing/",
      "https://www.intervals.icu/features/open-api/",
      "https://runalyze.com/help/article/how-to-import-activities-and-health-data?_locale=en",
      "https://runalyze.com/pricing",
      goldenCheetah,
      endurain,
      fitTrackee,
      openAthlete,
      workoutTracker,
    ],
  },
  "race-day": {
    next: "/tools/race-plan",
    sectionLinks: [
      "/tools/race-plan#marathon",
      "/tools/race-plan#bike",
      "/tools/triathlon#half",
      "/tools/race-plan#ultra",
    ],
    sources: [
      roadRules,
      "https://www.ironman.com/training/getting-started/first-ironman-703-triathlon-experience",
    ],
  },
};

export function GuidesPage({ slug }: { slug?: string }) {
  const { t } = useTranslation();
  const current = guideSlugs.find(id => id === slug);
  if (!current) {
    return (
      <main className={PAGE + " space-y-6"}>
        <header className="max-w-2xl space-y-2">
          <h1>{t("guides.heading")}</h1>
          <p className={BODY}>{t("guides.intro")}</p>
        </header>
        <ul className="grid gap-4 md:grid-cols-2">
          {guideSlugs.map(id => (
            <li key={id} className={CARD + " space-y-2"}>
              <h2 className={SECTION_TITLE}>
                <Link className="underline underline-offset-4" to={"/guides/" + id}>
                  {t(`guides.${id}.heading`)}
                </Link>
              </h2>
              <p className={BODY}>{t(`guides.${id}.intro`)}</p>
            </li>
          ))}
        </ul>
      </main>
    );
  }

  const { next, sources, sectionLinks } = guides[current];
  const updated = guideUpdated[current];
  const key = "guides." + current;
  const sections = t(key + ".sections", { returnObjects: true }) as {
    title: string; body: string; link?: string;
  }[];
  const rawTable = t(key + ".table", { returnObjects: true, defaultValue: null }) as
    | { headers: string[]; rows: string[][] }
    | null;
  const table = rawTable && Array.isArray(rawTable.headers) && Array.isArray(rawTable.rows) ? rawTable : null;
  return (
    <main
      className={
        (table ? "mx-auto max-w-5xl" : "mx-auto max-w-3xl") +
        " space-y-6 px-5 py-8 sm:px-6 sm:py-10"
      }
    >
      <Link className={BODY + " underline underline-offset-4"} to="/guides">{t("guides.heading")}</Link>
      <article className="space-y-6">
        <header className="max-w-3xl space-y-3">
          <h1 className="text-2xl font-bold tracking-[-0.02em] text-[var(--eh-ink)] sm:text-3xl">
            {t(key + ".heading")}
          </h1>
          <p className="text-base leading-relaxed text-[var(--eh-ink-2)]">{t(key + ".intro")}</p>
          {updated && (
            <p className="text-xs text-[var(--eh-ink-3)]">
              {t("guides.updated", { date: updated })}
            </p>
          )}
        </header>
        {table && (
          <div className="overflow-x-auto rounded-[16px] border border-[var(--eh-border)] bg-[var(--eh-surface)] [overflow-wrap:normal] break-normal">
            <table className="w-full min-w-[780px] border-collapse text-left text-xs leading-relaxed sm:text-[13px]">
              <thead>
                <tr className="border-b border-[var(--eh-border)] bg-[var(--eh-subtle)]">
                  {table.headers.map((head, headIndex) => (
                    <th
                      key={head}
                      scope="col"
                      className={
                        (headIndex === 0 ? "w-[175px] whitespace-nowrap " : "") +
                        "px-4 py-3 text-xs font-semibold text-[var(--eh-ink)]"
                      }
                    >
                      {head}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map(row => (
                  <tr
                    key={row[0]}
                    className="border-b border-[var(--eh-border)] last:border-b-0 odd:bg-transparent even:bg-[var(--eh-subtle)]/35"
                  >
                    {row.map((cell, cellIndex) => (
                      <td
                        key={`${row[0]}-${cellIndex}`}
                        className={
                          cellIndex === 0
                            ? "align-top whitespace-nowrap px-4 py-3 font-semibold text-[var(--eh-ink)]"
                            : "align-top px-4 py-3 text-[var(--eh-ink-2)]"
                        }
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="max-w-3xl space-y-6 [overflow-wrap:anywhere]">
          {sections.map(({ title, body, link }, index) => (
            <section key={title} className="space-y-2">
              <h2 className={SECTION_TITLE}>{title}</h2>
              <p className="text-sm leading-6">{body}</p>
              {link && sectionLinks?.[index] && (
                <Link className="inline-block font-semibold underline underline-offset-4" to={sectionLinks[index]}>
                  {link}
                </Link>
              )}
            </section>
          ))}
          <Link to={next} className={SECONDARY_BUTTON}>{t(key + ".action")}</Link>
          <footer className="space-y-2 border-t border-[var(--eh-border)] pt-4">
            <h2 className={SECTION_TITLE}>{t("guides.sources")}</h2>
            <ul className={BODY + " space-y-2"}>
              {sources.map((href, index) => (
                <li key={href}>
                  <a className="underline underline-offset-4" href={href}>
                    {t(`${key}.references.${index}`)}
                  </a>
                </li>
              ))}
            </ul>
          </footer>
        </div>
      </article>
    </main>
  );
}
