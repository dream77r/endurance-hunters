import { expect, it } from "vitest";
import { parseRoute } from "../router";
import { publicPaths, setMetadata } from "../publicPages";

it("limits discovery to the six public pages in both languages", () => {
  expect(publicPaths).toEqual(["/", "/library", "/privacy", "/ai", "/tools", "/workouts", "/en/", "/en/library", "/en/privacy", "/en/ai", "/en/tools", "/en/workouts"]);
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
    titles.add(doc.title);
    expect(doc.documentElement.lang).toBe(path.startsWith("/en/") ? "en" : "ru");
    expect(doc.querySelector('link[rel=canonical]')?.getAttribute("href")).toBe(origin + path);
    expect(doc.querySelectorAll("link[hreflang]")).toHaveLength(3);
    expect(doc.querySelector('meta[property="og:url"]')?.getAttribute("content")).toBe(origin + path);
    expect(doc.querySelector('meta[name=robots]')).toBeNull();
    expect(doc.querySelectorAll('script[type="application/ld+json"]')).toHaveLength(path.endsWith("/") ? 1 : 0);
  }
  expect(titles.size).toBe(12);
  for (const path of ["/settings", "/c/example", "/calendar", "/unknown", "/"]) {
    setMetadata(doc, path, path === "/" ? "" : origin);
    expect(doc.querySelector("link[rel=canonical],link[hreflang],meta[property]")).toBeNull();
    expect(doc.querySelector('meta[name=robots]')?.getAttribute("content")).toContain("noindex");
  }
});
