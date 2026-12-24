import { useTranslation } from "react-i18next";

export function GarminCalendarEvents({ titles }: { titles?: string[] }) {
  const { t } = useTranslation();
  return <>{titles?.map((title, i) => <div key={i} className="wk-card">
    <strong>{title}</strong><small>{t("garminFeed.source")}</small>
  </div>)}</>;
}
