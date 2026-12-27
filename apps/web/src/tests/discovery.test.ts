import { expect, it } from "vitest";
import { publicLanguage, publicPaths, localizedPath, setMetadata } from "../publicPages";
import { parseRoute } from "../router";

it("serves only the declared bilingual tools, guides and integrations", () => {
  for (const path of ["/tools/pace", "/tools/watts-per-kg", "/tools/triathlon", "/tools/tcx-to-gpx",
    "/widgets", "/tools/race-plan", "/tools/summary", "/guides", "/integrations", "/workouts/builder"]) {
    expect(publicLanguage(path), path).toBe("ru");
    expect(localizedPath(path, "en")).toBe("/en" + path);
    expect(parseRoute(path)).toEqual(parseRoute("/en" + path));
    expect(parseRoute(path).name).not.toBe("today");
  }
  expect(new Set(publicPaths).size).toBe(publicPaths.length);
  for (const path of ["/tools/unknown", "/guides/private", "/tools/__proto__", "/tools/pace/", "/en/workouts/777",
    "/en/tools/anything", "/workouts/builder/draft", "/api/v1/activities", "/tools/pace?key=secret"]) {
    expect(publicLanguage(path)).toBeNull();
    const doc = document.implementation.createHTMLDocument();
    setMetadata(doc, path, "https://example.org");
    expect(doc.querySelector("link[rel=canonical]")).toBeNull();
    expect(doc.querySelector('meta[name=robots]')?.getAttribute("content")).toMatch(/noindex/);
  }
});

it("keeps local race examples in the link without adding fragments to the sitemap", () => {
  expect(localizedPath("/tools/race-plan#ultra", "en")).toBe("/en/tools/race-plan#ultra");
  expect(localizedPath("/en/tools/triathlon#half", "ru")).toBe("/tools/triathlon#half");
  expect(localizedPath("/settings#profile", "en")).toBe("/settings#profile");
  expect(publicLanguage("/tools/race-plan#ultra")).toBeNull();
});
