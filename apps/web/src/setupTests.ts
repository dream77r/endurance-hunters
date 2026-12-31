import "@testing-library/jest-dom/vitest";

import { cleanup, configure } from "@testing-library/react";
import { afterEach, beforeEach } from "vitest";

import i18n, { LANGUAGE_STORAGE_KEY } from "./i18n";

// Lazy route chunks can take longer than the 1s default on busy CI workers.
configure({ asyncUtilTimeout: 3000 });

beforeEach(async () => {
  if (i18n.resolvedLanguage !== "ru") {
    await i18n.changeLanguage("ru");
  }
  localStorage.removeItem(LANGUAGE_STORAGE_KEY);
});

afterEach(() => {
  cleanup();
});
