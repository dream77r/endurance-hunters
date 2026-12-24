import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../i18n";
import i18n from "../i18n";
import { ThemeToggle } from "../components/ThemeToggle";
import { initTheme, readStoredTheme, resolveTheme, THEME_STORAGE_KEY } from "../theme";

function resetTheme() {
  try { window.localStorage.clear(); } catch { /* ignore */ }
  delete document.documentElement.dataset.theme;
  document.documentElement.style.colorScheme = "";
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  resetTheme();
});

afterEach(() => {
  resetTheme();
  vi.unstubAllGlobals();
});

describe("theme switch", () => {
  it("stores and applies a manual light/dark choice", () => {
    render(<ThemeToggle />);
    const light = screen.getByRole("button", { name: "Светлая" });
    const dark = screen.getByRole("button", { name: "Тёмная" });
    expect(light).toHaveAttribute("aria-pressed", "true");
    expect(dark).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(dark);
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(readStoredTheme()).toBe("dark");
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(dark).toHaveAttribute("aria-pressed", "true");
    expect(light).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(light);
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(readStoredTheme()).toBe("light");
    expect(light).toHaveAttribute("aria-pressed", "true");
  });

  it("follows the device theme until the athlete makes a choice", () => {
    const listeners: Array<() => void> = [];
    const media = {
      matches: true,
      addEventListener: vi.fn((_event: string, listener: () => void) => listeners.push(listener)),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal("matchMedia", vi.fn(() => media));
    delete document.documentElement.dataset.theme;
    const cleanup = initTheme();
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(resolveTheme()).toBe("dark");
    expect(document.documentElement.style.colorScheme).toBe("dark");

    media.matches = false;
    listeners.forEach((listener) => listener());
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(readStoredTheme()).toBeNull();
    cleanup();
  });
});
