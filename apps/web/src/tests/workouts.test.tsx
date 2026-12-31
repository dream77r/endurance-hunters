import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import i18n from "../i18n";
import { WorkoutsPage } from "../pages/WorkoutsPage";
import { rides } from "../workouts/rides";

function download(article: Element, filename: string) {
  const href = article.querySelector(`a[download="${filename}"]`)?.getAttribute("href") ?? "";
  expect(href).toMatch(/^data:/);
  return decodeURIComponent(href.slice(href.indexOf(",") + 1));
}

it.each(["ru", "en"])("renders complete %s workouts and matching files without JS", async (language) => {
  await i18n.changeLanguage(language);
  const doc = new DOMParser().parseFromString(renderToStaticMarkup(<WorkoutsPage />), "text/html");
  expect(doc.body.textContent).not.toContain("workouts.");
  expect(doc.querySelector("h1")?.textContent).toMatch(language === "ru" ? /велотренировки/i : /cycling workouts/i);
  expect(doc.querySelectorAll("article")).toHaveLength(rides.length);
  const names = new Set<string>();
  for (const { id, steps } of rides) {
    const article = doc.getElementById(id)!;
    expect(article.querySelector(`a[href="${language === "ru" ? "" : "/en"}/workouts/builder#${id}"]`)).toBeTruthy();
    const xml = new DOMParser().parseFromString(download(article, id + ".zwo"), "application/xml");
    expect(xml.querySelector("workout_file > sportType")?.textContent).toBe("bike");
    const name = xml.querySelector("workout_file > name")!.textContent!;
    expect(name).toMatch(/^[a-zA-Z0-9 ]+$/);
    names.add(name);
    const blocks = xml.querySelectorAll("workout > SteadyState");
    expect(blocks).toHaveLength(steps.length);
    const mrc = download(article, id + ".mrc").trim().split(/\r?\n/);
    expect(mrc.slice(0, 8)).toEqual([
      "[COURSE HEADER]", "VERSION = 2", "UNITS = METRIC", "DESCRIPTION = " + name,
      "FILE NAME = " + id + ".mrc", "MINUTES PERCENT", "[END COURSE HEADER]", "[COURSE DATA]",
    ]);
    let elapsed = 0;
    const rows = [];
    for (const [index, [minutes, percent]] of steps.entries()) {
      expect(minutes).toBeGreaterThan(0);
      expect(Number(blocks[index].getAttribute("Duration"))).toBe(minutes * 60);
      expect(Number(blocks[index].getAttribute("Power"))).toBe(percent / 100);
      rows.push(`${elapsed}\t${percent}`, `${elapsed + minutes}\t${percent}`);
      elapsed += minutes;
    }
    expect(mrc.slice(8)).toEqual([...rows, "[END COURSE DATA]"]);
    expect(article.querySelector("time")?.dateTime).toBe(`PT${elapsed}M`);
    expect(article.querySelectorAll("ol li")).toHaveLength(steps.length);
  }
  expect(names.size).toBe(rides.length);
  expect(names.size).toBeGreaterThanOrEqual(12);
});
