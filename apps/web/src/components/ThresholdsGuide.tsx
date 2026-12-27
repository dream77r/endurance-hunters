import { useTranslation } from "react-i18next";

import { Link } from "../router";
import { BODY, MUTED, SECONDARY_BUTTON } from "../styles";
import { RecoveryIcon, SportIcon } from "./StatsIcons";

export function ThresholdsGuide({
  showLink = false,
  expanded = false,
}: {
  showLink?: boolean;
  expanded?: boolean;
}) {
  const { t } = useTranslation();

  if (expanded) {
    return (
      <section className="stats-card lib-thresholds-card" aria-labelledby="thresholds-guide-heading">
        <div className="stats-card-head">
          <div>
            <h3 id="thresholds-guide-heading">{t("thresholds.guideTitle")}</h3>
            <p className="stats-card-sub">{t("thresholds.guideWhat")}</p>
          </div>
          {showLink ? (
            <Link className={`${SECONDARY_BUTTON} !min-h-[36px] !px-3.5 text-xs`} to="/calendar?tool=thresholds">
              {t("thresholds.openSettings")}
            </Link>
          ) : null}
        </div>
        <p className={`mb-3 text-xs ${MUTED}`}>{t("thresholds.guideBeginner")}</p>
        <div className="lib-thresholds-grid">
          <div className="lib-threshold-tile">
            <div className="lib-threshold-head">
              <span className="stats-sport-icon-box stats-sport-icon-sm is-accent">
                <SportIcon sport="run" size={14} />
              </span>
              <strong>{t("sport.running")}</strong>
            </div>
            <p>{t("thresholds.guideRun")}</p>
          </div>
          <div className="lib-threshold-tile">
            <div className="lib-threshold-head">
              <span className="stats-sport-icon-box stats-sport-icon-sm">
                <SportIcon sport="bike" size={14} />
              </span>
              <strong>{t("sport.cycling")}</strong>
            </div>
            <p>{t("thresholds.guideBike")}</p>
          </div>
          <div className="lib-threshold-tile">
            <div className="lib-threshold-head">
              <span className="stats-sport-icon-box stats-sport-icon-sm">
                <SportIcon sport="swim" size={14} />
              </span>
              <strong>{t("sport.swimming")}</strong>
            </div>
            <p>{t("thresholds.guideSwim")}</p>
          </div>
          <div className="lib-threshold-tile">
            <div className="lib-threshold-head">
              <span className="stats-sport-icon-box stats-sport-icon-sm">
                <RecoveryIcon kind="rhr" size={14} />
              </span>
              <strong>{t("thresholds.guideHrLabel")}</strong>
            </div>
            <p>{t("thresholds.guideHr")}</p>
          </div>
        </div>
        <p className={`mt-3 text-xs ${BODY}`}>{t("thresholds.guideChange")}</p>
      </section>
    );
  }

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
