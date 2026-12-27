import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import i18n from "../i18n";
import { IntegrationsPage } from "../pages/IntegrationsPage";

it.each(["en", "ru"])("offers public files and original install instructions in %s", async lang => {
  await i18n.changeLanguage(lang);
  const page = new DOMParser().parseFromString(renderToStaticMarkup(<IntegrationsPage />), "text/html");
  expect(page.body.textContent).not.toContain("hub.");
  const urls = [...page.querySelectorAll("a")].map(link => link.getAttribute("href")!);
  const dir = "https://github.com/dream77r/endurance-hunters/releases/download/community-kit-v1.0.0/";
  for (const name of ["chromium.zip", "firefox.zip", "workouts.vsix", "community-kit.zip", "indoor-rides.zip", "club-widgets.zip"]) {
    expect(urls).toContain(dir + "endurance-hunters-" + name);
  }
  expect(urls).toContain((lang === "en" ? "/en" : "") + "/workouts/builder");
  expect(urls).toContain("https://community.obsidian.md/plugins/endurance-hunters");
  expect(page.querySelector("form, script, img")).toBeNull();
});
