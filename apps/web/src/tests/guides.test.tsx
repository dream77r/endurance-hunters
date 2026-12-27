import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import { guideSlugs } from "../guides/catalog";
import { GuidesPage } from "../guides/GuidesPage";
import i18n from "../i18n";

function page(slug?: string) {
  const html = renderToStaticMarkup(<GuidesPage slug={slug} />);
  expect(html).not.toContain("guides.");
  return new DOMParser().parseFromString(html, "text/html");
}

it.each(["ru", "en"])("links the guide index to complete static articles in %s", async language => {
  await i18n.changeLanguage(language);
  const index = page();
  const base = language === "en" ? "/en/guides" : "/guides";
  expect(new Set(guideSlugs).size).toBe(guideSlugs.length);
  for (const slug of guideSlugs) {
    const url = base + "/" + slug;
    const article = page(slug);
    const heading = article.querySelector("main article h1")!.textContent;
    expect(index.querySelector(`a[href="${url}"]`)?.textContent).toContain(heading);
    expect(article.querySelector(`a[href="${base}"]`)).toBeTruthy();
    expect(article.querySelector("article a[href^='https://']")).toBeTruthy();
    expect(article.querySelectorAll("article section").length).toBeGreaterThanOrEqual(3);
    expect(article.querySelector("article")!.textContent!.length).toBeGreaterThan(800);
    expect(i18n.getResource(language, "translation", `guides.${slug}.heading`)).toBe(heading);
  }
});
