import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { guideSlugs, guideUpdated } from "../guides/catalog";
import { GuidesPage } from "../guides/GuidesPage";
import { IntegrationsPage } from "../pages/IntegrationsPage";
import i18n from "../i18n";
import { buildPlan } from "../tools/plan";
import { clock, triathlon } from "../tools/race";

function article(slug: string) {
  expect(guideSlugs).toContain(slug);
  const html = renderToStaticMarkup(<GuidesPage slug={slug} />);
  return new DOMParser().parseFromString(html, "text/html").querySelector("article")!;
}

it.each(["en", "ru"])("keeps race calculations and localized preset links in static %s HTML", async lang => {
  await i18n.changeLanguage(lang);
  const race = article("race-day");
  const half = triathlon([1900, 90, 21.1], 120, 36, 300, 210, 180);
  const examples = [
    ["race-plan#marathon", buildPlan(42.195, 12600, 5, 20, "09:00")!.moving],
    ["race-plan#bike", buildPlan(100, 14400, 20, 120, "09:00")!.moving],
    ["triathlon#half", half[3]],
    ["race-plan#ultra", buildPlan(50, 21600, 5, 60, "09:00")!.moving],
  ] as const;
  for (const [path, seconds] of examples) {
    const href = (lang === "ru" ? "" : "/en") + "/tools/" + path;
    const link = race.querySelector(`a[href="${href}"]`);
    expect(link?.textContent?.trim().length).toBeGreaterThan(8);
    expect(link?.closest("section")?.textContent).toContain(clock(seconds));
  }
});

it.each(["en", "ru"])("cites pricing and import documentation for the %s comparison", async lang => {
  await i18n.changeLanguage(lang);
  const comparison = article("compare-training-diaries");
  for (const url of ["https://runalyze.com/pricing", "https://www.intervals.icu/pricing/",
    "https://github.com/dream77r/endurance-hunters"]) {
    expect(comparison.querySelector(`a[href^="${url}"]`)).toBeTruthy();
  }
  expect(comparison.textContent).toContain("Supporter");
  expect(comparison.textContent).toContain("FIT");
  expect(comparison.querySelector("table")).toBeTruthy();
  expect(comparison.querySelectorAll("h2").length).toBeGreaterThanOrEqual(5);
  expect(comparison.textContent).toContain("GoldenCheetah");
  expect(comparison.textContent).toContain("Endurain");
  expect(comparison.textContent).toContain("OpenAthlete");
});

it.each(["en", "ru"])("renders H2 structure and update dates for all 6 enhanced %s guides", async lang => {
  await i18n.changeLanguage(lang);
  for (const [slug, date] of Object.entries(guideUpdated)) {
    const doc = article(slug);
    expect(doc.querySelectorAll("h2").length, slug).toBeGreaterThanOrEqual(4);
    expect(doc.textContent, slug).toContain(date);
  }
  expect(article("trainingpeaks-alternative").querySelector("table")).toBeTruthy();
});

it.each(["en", "ru"])("links live Raycast Store and keeps Obsidian directory in %s integrations", async lang => {
  await i18n.changeLanguage(lang);
  const html = renderToStaticMarkup(<IntegrationsPage />);
  const doc = new DOMParser().parseFromString(html, "text/html");
  expect(doc.querySelector('a[href="https://www.raycast.com/igor_dream/endurance-hunters"]')).toBeTruthy();
  expect(doc.querySelector('a[href="https://community.obsidian.md/plugins/endurance-hunters"]')).toBeTruthy();
  expect(html).not.toContain("dream77r/extensions");
});
