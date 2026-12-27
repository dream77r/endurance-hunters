import { expect, it } from "vitest";
import { parseRoute } from "../router";
import { publicPaths, setMetadata } from "../publicPages";

import { resourceSections } from "../resources";

it("limits discovery to the public catalogue in both languages", () => {
  const paths = ["/", "/library", "/privacy", "/ai", "/tools", "/workouts", ...resourceSections.keys()];
  expect(publicPaths).toEqual([...paths, ...paths.map(path => "/en" + path)]);
  expect(new Set(publicPaths).size).toBe(90);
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
