import { useTranslation } from "react-i18next";

export function LanguageToggle() {
  const { i18n } = useTranslation();
  const isRussian = (i18n.resolvedLanguage ?? "ru").startsWith("ru");
  return (
    <button
      type="button"
      title="RU / EN"
      onClick={() => void i18n.changeLanguage(isRussian ? "en" : "ru")}
      className="rounded-[10px] border-0 bg-[var(--eh-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--eh-ink-2)] transition hover:bg-[var(--eh-subtle-hover)] hover:text-[var(--eh-ink)]"
    >
      {isRussian ? "EN" : "RU"}
    </button>
  );
}
