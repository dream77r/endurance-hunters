import en from "./locales/en.json";
import ru from "./locales/ru.json";

const paths = ["/", "/library", "/privacy", "/ai", "/tools", "/workouts"];
export const publicPaths = [...paths, ...paths.map(path => "/en" + path)];

export function publicLanguage(path: string) {
  if (!publicPaths.includes(path)) return null;
  return path.startsWith("/en/") ? "en" : "ru";
}

export function localizedPath(path: string, language: string) {
  if (!publicLanguage(path)) return path;
  const base = path.replace(/^\/en\//, "/");
  return language === "en" ? "/en" + base : base;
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
  const section = path.endsWith("/ai") ? copy.agents :
    path.endsWith("/tools") ? copy.tools : path.endsWith("/workouts") ? copy.workouts : null;
  const title = section ? section.heading + " — Endurance Hunters" : home ? page.homeTitle : library ? page.libraryTitle : copy.privacy.title + " — Endurance Hunters";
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
  if (home) {
    add("script", { type: "application/ld+json" }).textContent = JSON.stringify({
      "@context": "https://schema.org",
      "@type": "WebApplication",
      name: "Endurance Hunters", description, url, image, inLanguage: lang,
      applicationCategory: "SportsApplication", operatingSystem: "Web",
    }).replaceAll("<", "\\u003c");
  }
}
