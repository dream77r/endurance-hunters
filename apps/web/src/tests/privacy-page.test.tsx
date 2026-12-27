import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import App from "../App";
import { clearSessionToken } from "../authSession";
import i18n from "../i18n";
import { parseRoute } from "../router";

afterEach(async () => {
  cleanup();
  clearSessionToken();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/");
  await i18n.changeLanguage("ru");
});

it.each(["ru", "en"])("serves a public privacy policy at /privacy (%s)", async (lang) => {
  await i18n.changeLanguage(lang);
  const home = lang === "en" ? "/en/" : "/";
  window.history.replaceState({}, "", home + "privacy");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    demo_enabled: true,
    email_registration_enabled: false,
    telegram_enabled: false,
    passkey_enabled: false,
  })));

  expect(i18n.t("privacy.operatorBody").includes("@")).toBe(false);
  expect(i18n.t("privacy.rightsBody")).toContain("privacy@endurance-hunters.org");
  expect(parseRoute(home + "privacy")).toEqual({ name: "privacy" });
  render(<App />);

  expect(screen.getByRole("heading", { name: i18n.t("privacy.title") })).toBeVisible();
  expect(screen.getByText(i18n.t("privacy.updated"))).toBeVisible();
  expect(screen.getByText(i18n.t("privacy.dataTitle"))).toBeVisible();
  expect(screen.getByText(i18n.t("privacy.rightsTitle"))).toBeVisible();
  expect(screen.getByRole("link", { name: i18n.t("privacy.back") })).toHaveAttribute("href", home);
});
