/**
 * Light/dark theme tokens live in CSS (`:root[data-theme=...]`).
 * A manual choice is stored locally and overrides the system preference;
 * without a saved choice the app follows the phone/browser colour scheme.
 */

export type Theme = "light" | "dark";

export const THEME_STORAGE_KEY = "eh.theme";
export const THEME_CHANGE_EVENT = "eh-theme-change";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readStoredTheme(): Theme | null {
  try {
    const value = storage()?.getItem(THEME_STORAGE_KEY);
    return value === "light" || value === "dark" ? value : null;
  } catch {
    return null;
  }
}

export function prefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function systemTheme(): Theme {
  return prefersDark() ? "dark" : "light";
}

export function resolveTheme(): Theme {
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.theme;
    if (attr === "light" || attr === "dark") return attr;
  }
  return readStoredTheme() ?? systemTheme();
}

function applyTheme(theme: Theme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "dark" ? "#17181d" : "#ffffff");
}

function emitChange(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
}

export function setTheme(theme: Theme): void {
  try {
    storage()?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    /* The theme still applies for this session when storage is unavailable. */
  }
  applyTheme(theme);
  emitChange();
}

export function clearThemeOverride(): void {
  try {
    storage()?.removeItem(THEME_STORAGE_KEY);
  } catch {
    /* ignore */
  }
  applyTheme(systemTheme());
  emitChange();
}

/** Applies the stored/system theme and keeps following the system until the user chooses. */
export function initTheme(): () => void {
  applyTheme(readStoredTheme() ?? systemTheme());
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const onChange = () => {
    if (readStoredTheme() === null) {
      applyTheme(media.matches ? "dark" : "light");
      emitChange();
    }
  };
  if (typeof media.addEventListener === "function") {
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }
  // Safari < 14 compatibility.
  media.addListener?.(onChange);
  return () => media.removeListener?.(onChange);
}
