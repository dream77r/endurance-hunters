import { useTranslation } from "react-i18next";
import { Link } from "../router";
import { BODY } from "../styles";

/** Step-by-step guide for connecting Garmin directly or any other device via Intervals.icu. */
export function DeviceConnectGuide({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useTranslation();
  return (
    <section className="grid gap-3 rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-subtle)] p-4">
      <div>
        <h3 className="text-sm font-bold">{t("videoRecap.connect.title")}</h3>
        <p className={BODY + " mt-0.5 text-xs"}>{t("videoRecap.connect.intro")}</p>
      </div>

      <div className="grid gap-2.5 sm:grid-cols-2">
        <div className="grid content-between gap-2 rounded-xl border border-[var(--eh-border)] bg-[var(--eh-bg)] p-3">
          <div>
            <strong className="text-xs font-bold uppercase tracking-wide text-[var(--eh-salmon)]">
              {t("videoRecap.connect.garminTitle")}
            </strong>
            <p className="mt-1 text-xs text-[var(--eh-ink-2)]">{t("videoRecap.connect.garminDesc")}</p>
          </div>
          <Link to="/settings#garmin" onClick={onNavigate} className="journal-link text-xs font-semibold">
            {t("videoRecap.connect.garminLink")} →
          </Link>
        </div>

        <div className="grid content-between gap-2 rounded-xl border border-[var(--eh-border)] bg-[var(--eh-bg)] p-3">
          <div>
            <strong className="text-xs font-bold uppercase tracking-wide text-[var(--eh-salmon)]">
              {t("videoRecap.connect.intervalsTitle")}
            </strong>
            <p className="mt-1 text-xs text-[var(--eh-ink-2)]">{t("videoRecap.connect.intervalsDesc")}</p>
            <ol className="mt-1.5 list-decimal space-y-1 pl-4 text-xs text-[var(--eh-ink-2)]">
              <li>
                {t("videoRecap.connect.intervalsStep1Prefix")}{" "}
                <a
                  href="https://intervals.icu"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="journal-link font-semibold"
                >
                  intervals.icu
                </a>
                .
              </li>
              <li>{t("videoRecap.connect.intervalsStep2")}</li>
              <li>{t("videoRecap.connect.intervalsStep3")}</li>
            </ol>
          </div>
          <Link to="/settings#intervals" onClick={onNavigate} className="journal-link text-xs font-semibold">
            {t("videoRecap.connect.intervalsLink")} →
          </Link>
        </div>
      </div>

      <p className="text-xs text-[var(--eh-ink-2)]">
        {t("videoRecap.connect.filesPrefix")}{" "}
        <Link to="/settings#device-files" onClick={onNavigate} className="journal-link font-semibold">
          {t("videoRecap.connect.filesLink")}
        </Link>
        .
      </p>
    </section>
  );
}
