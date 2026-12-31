import { resourceSections } from "./resources";
import { guideUpdated, type GuideSlug } from "./guides/catalog";
import en from "./locales/en.json";
import ru from "./locales/ru.json";

const paths = ["/", "/library", "/privacy", "/ai", "/tools", "/workouts", ...resourceSections.keys()];
export const publicPaths = [...paths, ...paths.map(path => "/en" + path)];

export function publicLanguage(path: string) {
  if (!publicPaths.includes(path)) return null;
  return path.startsWith("/en/") ? "en" : "ru";
}

export function localizedPath(path: string, language: string): string {
  const hash = path.indexOf("#");
  if (hash !== -1) return localizedPath(path.slice(0, hash), language) + path.slice(hash);
  if (!publicLanguage(path)) return path;
  const base = path.replace(/^\/en\//, "/");
  return language === "en" ? "/en" + base : base;
}

function resourceCopy(copy: unknown, key: string) {
  const page = key.split(".").reduce<unknown>((obj, name) => {
    if (obj && typeof obj === "object" && Object.hasOwn(obj, name)) return Reflect.get(obj, name);
    return undefined;
  }, copy);
  if (!page || typeof page !== "object" || !("heading" in page) || !("intro" in page) ||
      typeof page.heading !== "string" || typeof page.intro !== "string") {
    throw new Error("Missing public page metadata for " + key);
  }
  const shortTitle = "shortTitle" in page && typeof page.shortTitle === "string" ? page.shortTitle : page.heading;
  return { heading: page.heading, shortTitle, intro: page.intro };
}

export function setMetadata(doc: Document, path: string, origin: string) {
  const head = doc.head;
  head.querySelectorAll("[data-page-meta]").forEach(node => node.remove());
  function add(tag: "meta" | "link" | "script", attributes: Record<string, string>) {
    const node = doc.createElement(tag);
    node.setAttribute("data-page-meta", "");
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    head.append(node);
    return node;
  }
  const lang = publicLanguage(path);
  doc.title = "Endurance Hunters";
  if (!origin || !lang) add("meta", { name: "robots", content: "noindex, nofollow" });
  if (!lang) return;

  doc.documentElement.lang = lang;
  const copy = lang === "en" ? en : ru;
  const page = copy.publicPage;
  const home = path.endsWith("/");
  const library = path.endsWith("/library");
  const resource = resourceSections.get(localizedPath(path, "ru"));
  const sectionKey = resource ?? (path.endsWith("/ai") ? "agents" :
    path.endsWith("/tools") ? "tools" : path.endsWith("/workouts") ? "workouts" : null);
  const section = sectionKey ? resourceCopy(copy, sectionKey) : null;
  const label = section?.shortTitle ?? (home ? page.homeTitle : library ? page.libraryTitle : copy.privacy.title);
  const title = label.includes("Endurance Hunters") ? label : label + " — Endurance Hunters";
  const description = section ? section.intro : home ? page.homeDescription : library ? page.libraryDescription : page.privacyDescription;
  doc.title = title;
  add("meta", { name: "description", content: description });
  if (!origin) return;

  const url = origin + path;
  add("link", { rel: "canonical", href: url });
  for (const hreflang of ["ru", "en", "x-default"]) {
    add("link", { rel: "alternate", hreflang, href: origin + localizedPath(path, hreflang) });
  }
  const image = origin + "/preview-" + lang + ".png";
  const properties = {
    title, description, url, image, type: "website", site_name: "Endurance Hunters",
    locale: lang === "ru" ? "ru_RU" : "en_US",
  };
  for (const [key, content] of Object.entries(properties)) {
    add("meta", { property: "og:" + key, content });
  }
  add("meta", { name: "twitter:card", content: "summary_large_image" });
  if (resource) {
    const type = path.includes("/guides/") ? "Article" :
      path.includes("/tools/") || path.endsWith("/builder") ? "WebApplication" : "CollectionPage";
    const guideSlug = type === "Article" ? (path.split("/guides/")[1] as GuideSlug | undefined) : undefined;
    const dateModified = guideSlug ? guideUpdated[guideSlug] : undefined;
    add("script", { type: "application/ld+json" }).textContent = JSON.stringify({
      "@context": "https://schema.org", "@type": type, name: section?.heading,
      description, url, inLanguage: lang,
      ...(type === "WebApplication" && { applicationCategory: "SportsApplication", operatingSystem: "Web", isAccessibleForFree: true }),
      ...(type === "Article" && { headline: section?.heading, ...(dateModified && { dateModified }) }),
    }).replaceAll("<", "\\u003c");
  }
  if (home) {
    add("script", { type: "application/ld+json" }).textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "WebApplication",
      name: "Endurance Hunters", description, url, image, inLanguage: lang,
      applicationCategory: "SportsApplication", operatingSystem: "Web",
    }).replaceAll("<", "\\u003c");
  }
}
