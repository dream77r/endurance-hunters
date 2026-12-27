import { useTranslation } from "react-i18next";

import { localizedPath, publicLanguage } from "../publicPages";
import { navigate } from "../router";

export function LanguageToggle() {
  const { i18n } = useTranslation();
  const isRussian = (i18n.resolvedLanguage ?? "ru").startsWith("ru");
  return (
    <button
      type="button"
      title="RU / EN"
      onClick={() => {
        const lang = isRussian ? "en" : "ru";
        void i18n.changeLanguage(lang);
        const { pathname, search, hash } = window.location;
        if (publicLanguage(pathname)) navigate(localizedPath(pathname, lang) + search + hash);
      }}
      className="rounded-[10px] border-0 bg-[var(--eh-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--eh-ink-2)] transition hover:bg-[var(--eh-subtle-hover)] hover:text-[var(--eh-ink)]"
    >
      {isRussian ? "EN" : "RU"}
    </button>
  );
}
