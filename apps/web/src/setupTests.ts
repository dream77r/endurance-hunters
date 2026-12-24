import "@testing-library/jest-dom/vitest";

import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";

import i18n, { LANGUAGE_STORAGE_KEY } from "./i18n";

beforeEach(async () => {
  if (i18n.resolvedLanguage !== "ru") {
    await i18n.changeLanguage("ru");
  }
  localStorage.removeItem(LANGUAGE_STORAGE_KEY);
});

afterEach(() => {
  cleanup();
});
