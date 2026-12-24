import { useTranslation } from "react-i18next";

/** Calm placeholder while a secondary route chunk loads. Delayed via CSS so fast loads never flash. */
export function RouteFallback() {
  const { t } = useTranslation();
  return (
    <div className="route-loading" role="status" aria-live="polite">
      {t("common.loading")}
    </div>
  );
}
