import { afterEach, describe, expect, it, vi } from "vitest";

import i18n, { detectInitialLanguage, LANGUAGE_STORAGE_KEY } from "../i18n";

afterEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  await i18n.changeLanguage("ru");
  localStorage.clear();
});

describe("i18n locale persistence and browser auto-detection", () => {
  it("prefers a stored choice over browser language", () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["ru-RU"]);
    vi.spyOn(navigator, "language", "get").mockReturnValue("ru-RU");

    expect(detectInitialLanguage()).toBe("en");
  });

  it("detects Russian from browser languages when nothing is stored", () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["ru-RU", "en-US"]);
    vi.spyOn(navigator, "language", "get").mockReturnValue("ru-RU");

    expect(detectInitialLanguage()).toBe("ru");
  });

  it("detects English from browser languages when nothing is stored", () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["en-GB", "fr-FR"]);
    vi.spyOn(navigator, "language", "get").mockReturnValue("en-GB");

    expect(detectInitialLanguage()).toBe("en");
  });

  it("falls back to English for unsupported browser locales", () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["de-DE", "fr-FR"]);
    vi.spyOn(navigator, "language", "get").mockReturnValue("de-DE");

    expect(detectInitialLanguage()).toBe("en");
  });

  it("ignores invalid stored values and uses browser language", () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "jp");
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["ru"]);
    vi.spyOn(navigator, "language", "get").mockReturnValue("ru");

    expect(detectInitialLanguage()).toBe("ru");
  });

  it("persists language changes to localStorage and updates documentElement.lang", async () => {
    await i18n.changeLanguage("en");
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
    expect(document.documentElement.lang).toBe("en");

    await i18n.changeLanguage("ru");
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("ru");
    expect(document.documentElement.lang).toBe("ru");
  });

  it("handles unavailable localStorage without throwing", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage blocked");
    });
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["ru-RU"]);
    vi.spyOn(navigator, "language", "get").mockReturnValue("ru-RU");

    expect(detectInitialLanguage()).toBe("ru");
    await expect(i18n.changeLanguage("en")).resolves.toBeDefined();
    expect(document.documentElement.lang).toBe("en");
  });
});
