import { useTranslation } from "react-i18next";

import { Link } from "../router";
import { BODY, MUTED } from "../styles";

export function ThresholdsGuide({ showLink = false }: { showLink?: boolean }) {
  const { t } = useTranslation();
  return (
    <details className="journal-fold mt-3">
      <summary>{t("thresholds.guideTitle")}</summary>
      <div className="mt-2 space-y-2 text-xs leading-relaxed">
        <p className={BODY}>{t("thresholds.guideWhat")}</p>
        <p className={MUTED}>{t("thresholds.guideBeginner")}</p>
        <ul className="list-disc space-y-1 pl-4 text-[var(--eh-ink-2)]">
          <li><strong>{t("sport.running")}:</strong> {t("thresholds.guideRun")}</li>
          <li><strong>{t("sport.cycling")}:</strong> {t("thresholds.guideBike")}</li>
          <li><strong>{t("sport.swimming")}:</strong> {t("thresholds.guideSwim")}</li>
          <li><strong>{t("thresholds.guideHrLabel")}:</strong> {t("thresholds.guideHr")}</li>
        </ul>
        <p className={BODY}>{t("thresholds.guideChange")}</p>
        {showLink ? (
          <p>
            <Link className="journal-link" to="/calendar?tool=thresholds">
              {t("thresholds.openSettings")}
            </Link>
          </p>
        ) : null}
      </div>
    </details>
  );
}
