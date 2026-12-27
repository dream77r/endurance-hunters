import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import en from "./locales/en.json";
import ru from "./locales/ru.json";

export const SUPPORTED_LANGUAGES = ["ru", "en"] as const;
export type AppLanguage = (typeof SUPPORTED_LANGUAGES)[number];

export const LANGUAGE_STORAGE_KEY = "eh.locale";

function normalizeLanguage(value: string | null | undefined): AppLanguage | null {
  if (!value) return null;
  const lower = value.trim().toLowerCase();
  if (lower === "ru" || lower.startsWith("ru-") || lower.startsWith("ru_")) return "ru";
  if (lower === "en" || lower.startsWith("en-") || lower.startsWith("en_")) return "en";
  return null;
}

function readStoredLanguage(): AppLanguage | null {
  try {
    return normalizeLanguage(window.localStorage.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeStoredLanguage(language: AppLanguage): void {
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    /* Storage can be disabled in private browsing or restricted embeds. */
  }
}

export function detectInitialLanguage(): AppLanguage {
  if (typeof window === "undefined") return "ru";
  const stored = readStoredLanguage();
  if (stored) return stored;

  const browserCandidates = [
    ...(navigator.languages ?? []),
    navigator.language,
  ];
  for (const candidate of browserCandidates) {
    const matched = normalizeLanguage(candidate);
    if (matched) return matched;
  }
  return "en";
}

const initialLanguage = detectInitialLanguage();

void i18n.use(initReactI18next).init({
  resources: {
    ru: { translation: ru },
    en: { translation: en },
  },
  lng: initialLanguage,
  fallbackLng: "en",
  interpolation: { escapeValue: false },
  returnNull: false,
});

i18n.on("languageChanged", (language) => {
  const resolved: AppLanguage = language.startsWith("en") ? "en" : "ru";
  if (typeof document === "undefined") return;
  document.documentElement.lang = resolved;
  writeStoredLanguage(resolved);
});

if (typeof document !== "undefined") document.documentElement.lang = initialLanguage;

export default i18n;
