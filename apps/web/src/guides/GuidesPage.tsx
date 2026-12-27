import { useTranslation } from "react-i18next";
import { Link } from "../router";
import { BODY, CARD, PAGE, SECONDARY_BUTTON, SECTION_TITLE } from "../styles";
import { guideSlugs } from "./catalog";

const strava = "https://support.strava.com/en-us/articles/15401919-how-do-i-export-my-strava-data";
const project = "https://github.com/dream77r/endurance-hunters";
const roadRules = "https://worldathletics.org/download/download?filename=d88c772f-56b5-4945-a3a9-0a9d53a8b29d.pdf&urlslug=Competition+and+Technical+Rules+%E2%80%93+2024+Edition#page=252";
type Guide = { next: string; sources: string[]; sectionLinks?: string[] };
const guides: Record<typeof guideSlugs[number], Guide> = {
  "trainingpeaks-alternative": {
    next: "/guides/docker-self-host",
    sources: [
      "https://www.trainingpeaks.com/get-started-coach/",
      "https://forum.intervals.icu/t/customized-charts/38768",
      "https://runalyze.com/help/article/vo2max",
    ],
  },
  "intervals-icu-alternative": {
    next: "/guides/docker-self-host",
    sources: [
      "https://www.intervals.icu/features/open-api/",
      "https://www.intervals.icu/pricing/",
      project,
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
    sources: [project + "#try-it-locally", "https://docs.docker.com/reference/cli/docker/compose/up/"],
  },
  "mcp-weekly-review": {
    next: "/ai",
    sources: [
      project + "/blob/main/integrations/TOOLS.md",
      "https://modelcontextprotocol.io/specification/2025-06-18/basic/authorization",
    ],
  },
  "chatgpt-claude-ai-coach": {
    next: "/ai",
    sources: [
      "https://modelcontextprotocol.io/registry/about",
      "https://developers.openai.com/plugins/concepts/plugins",
      "https://claude.com/docs/directory/publish",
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
    sources: [
      project,
      "https://www.intervals.icu/pricing/",
      "https://www.intervals.icu/features/open-api/",
      "https://runalyze.com/help/article/how-to-import-activities-and-health-data?_locale=en",
      "https://runalyze.com/pricing",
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
              <h3 className={SECTION_TITLE}>
                <Link className="underline underline-offset-4" to={"/guides/" + id}>
                  {t(`guides.${id}.heading`)}
                </Link>
              </h3>
              <p className={BODY}>{t(`guides.${id}.intro`)}</p>
            </li>
          ))}
        </ul>
      </main>
    );
  }

  const { next, sources, sectionLinks } = guides[current];
  const key = "guides." + current;
  const sections = t(key + ".sections", { returnObjects: true }) as {
    title: string; body: string; link?: string;
  }[];
  return (
    <main className="mx-auto max-w-3xl space-y-6 px-5 py-8 [overflow-wrap:anywhere] sm:px-6 sm:py-10">
      <Link className={BODY + " underline underline-offset-4"} to="/guides">{t("guides.heading")}</Link>
      <article className="space-y-6">
        <header className="space-y-3">
          <h1>{t(key + ".heading")}</h1>
          <p className="text-base leading-relaxed">{t(key + ".intro")}</p>
        </header>
        {sections.map(({ title, body, link }, index) => (
          <section key={title} className="space-y-2">
            <h3 className={SECTION_TITLE}>{title}</h3>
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
          <h3 className={SECTION_TITLE}>{t("guides.sources")}</h3>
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
      </article>
    </main>
  );
}
