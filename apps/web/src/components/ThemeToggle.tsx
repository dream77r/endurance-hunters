import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { resolveTheme, setTheme, THEME_CHANGE_EVENT, type Theme } from "../theme";

export function ThemeToggle({ className = "" }: { className?: string }) {
  const { t } = useTranslation();
  const [theme, setCurrent] = useState<Theme>(() => resolveTheme());

  useEffect(() => {
    const sync = () => setCurrent(resolveTheme());
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, sync);
  }, []);

  function choose(next: Theme) {
    setTheme(next);
    setCurrent(next);
  }

  return (
    <div
      className={`theme-toggle ${className}`.trim()}
      role="group"
      aria-label={t("theme.label")}
      title={t("theme.label")}
    >
      <button
        type="button"
        className={theme === "light" ? "on" : ""}
        aria-pressed={theme === "light"}
        onClick={() => choose("light")}
      >
        {t("theme.light")}
      </button>
      <button
        type="button"
        className={theme === "dark" ? "on" : ""}
        aria-pressed={theme === "dark"}
        onClick={() => choose("dark")}
      >
        {t("theme.dark")}
      </button>
    </div>
  );
}
