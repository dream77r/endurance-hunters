import { expect, it } from "vitest";
import shell from "../../index.html?raw";
import { parseRoute } from "../router";
import { publicPaths, setMetadata } from "../publicPages";

import { resourceSections } from "../resources";

it("loads the public layout even when the application entry point is deferred", () => {
  const doc = new DOMParser().parseFromString(shell, "text/html");
  expect(doc.head.querySelector('link[rel="stylesheet"]')?.getAttribute("href")).toBe("/src/index.css");
});

it("keeps public titles concise and uses the brand once without shortening article headings", () => {
  const doc = document.implementation.createHTMLDocument();
  for (const path of publicPaths) {
    setMetadata(doc, path, "https://example.org");
    expect(doc.title.match(/Endurance Hunters/g), path).toHaveLength(1);
    expect(doc.title.length, path).toBeLessThanOrEqual(60);
    expect(doc.querySelector('meta[property="og:title"]')?.getAttribute("content"), path).toBe(doc.title);
  }
  setMetadata(doc, "/en/guides/10k-pacing", "https://example.org");
  const article = JSON.parse(doc.querySelector('script[type="application/ld+json"]')!.textContent!);
  expect(article.headline).toBe("How to pace a 50-minute 10K using course markers");
  expect(doc.title).toContain("10K");
  expect(doc.title).not.toContain("course markers");
});

it("keeps all four sports in the landing page snippets", () => {
  const doc = document.implementation.createHTMLDocument();
  for (const [path, sports] of Object.entries({
    "/": ["бег", "велоспорт", "плавани", "триатлон"],
    "/en/": ["running", "cycling", "swimming", "triathlon"],
  })) {
    setMetadata(doc, path, "https://example.org");
    const summary = doc.querySelector('meta[name="description"]')?.getAttribute("content")?.toLowerCase();
    for (const sport of sports) expect(summary, path).toContain(sport);
  }
});

it("limits discovery to the public catalogue in both languages", () => {
  const paths = ["/", "/library", "/privacy", "/ai", "/tools", "/workouts", ...resourceSections.keys()];
  expect(publicPaths).toEqual([...paths, ...paths.map(path => "/en" + path)]);
  expect(new Set(publicPaths).size).toBe(106);
  expect(parseRoute("/en/tools")).toEqual({ name: "tools" });
  expect(parseRoute("/workouts")).toEqual({ name: "workouts" });
  expect(parseRoute("/en/ai")).toEqual({ name: "agents" });
  expect(parseRoute("/ai")).toEqual({ name: "agents" });
  expect(parseRoute("/en/library")).toEqual({ name: "library" });
  expect(parseRoute("/en/privacy")).toEqual({ name: "privacy" });
});

it("keeps metadata in sync across public, private and self-hosted pages", () => {
  const doc = document.implementation.createHTMLDocument();
  const origin = "https://example.org";
  const titles = new Set<string>();
  for (const path of publicPaths) {
    setMetadata(doc, path, origin);
    expect(doc.title).not.toMatch(/undefined|^ —/);
    const description = doc.querySelector('meta[name=description]')?.getAttribute("content");
    expect(description!.length, path).toBeGreaterThan(30);
    titles.add(doc.title);
    expect(doc.documentElement.lang).toBe(path.startsWith("/en/") ? "en" : "ru");
    expect(doc.querySelector('link[rel=canonical]')?.getAttribute("href")).toBe(origin + path);
    expect(doc.querySelectorAll("link[hreflang]")).toHaveLength(3);
    expect(doc.querySelector('meta[property="og:url"]')?.getAttribute("content")).toBe(origin + path);
    expect(doc.querySelector('meta[name=robots]')).toBeNull();
    const ld = doc.querySelector('script[type="application/ld+json"]');
    if (path.endsWith("/") || resourceSections.has(path.replace(/^\/en\//, "/"))) {
      expect(JSON.parse(ld!.textContent!)).toMatchObject({ url: origin + path, description });
    } else expect(ld).toBeNull();
  }
  expect(titles.size).toBe(publicPaths.length);
  for (const path of ["/settings", "/c/example", "/calendar", "/unknown", "/"]) {
    setMetadata(doc, path, path === "/" ? "" : origin);
    expect(doc.querySelector("link[rel=canonical],link[hreflang],meta[property]")).toBeNull();
    expect(doc.querySelector('meta[name=robots]')?.getAttribute("content")).toContain("noindex");
  }
});
