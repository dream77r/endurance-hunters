import { useTranslation } from "react-i18next";
import type { RacePredictionResult } from "../lib/racePrediction";
import { formatPace, journalDate } from "../format";
import { Link } from "../router";

function formatClock(totalSeconds: number): string {
  const sec = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function RacePredictionCard({
  prediction,
  locale,
}: {
  prediction: RacePredictionResult | null;
  locale: string;
}) {
  const { t } = useTranslation();

  if (!prediction) {
    return (
      <section className="stats-card space-y-3" aria-label={t("pro.racePredTitle")}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h4>{t("pro.racePredTitle")}</h4>
            <p className="stats-card-sub">{t("pro.racePredEmpty")}</p>
          </div>
          <Link to="/tools/race-predictor" className="journal-link text-xs">
            {t("pro.racePredCalcLink")}
          </Link>
        </div>
      </section>
    );
  }

  const distKm = (prediction.basisDistanceM / 1000).toFixed(1);
  const basisText =
    prediction.source === "activity"
      ? t("pro.racePredBasisActivity", {
          km: distKm,
          time: formatClock(prediction.basisDurationSec),
          date: journalDate(prediction.basisDate, locale),
        })
      : t("pro.racePredBasisThreshold", {
          date: journalDate(prediction.basisDate, locale),
        });

  return (
    <section className="stats-card space-y-4" aria-label={t("pro.racePredTitle")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h4>{t("pro.racePredTitle")}</h4>
          <p className="stats-card-sub">{basisText}</p>
        </div>
        <Link to="/tools/race-predictor" className="journal-link text-xs">
          {t("pro.racePredCalcLink")}
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {prediction.estimates.map((est) => (
          <div
            key={est.key}
            className="rounded-[12px] border border-[var(--eh-border)] bg-[var(--eh-subtle)]/40 px-3 py-2.5"
          >
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--eh-ink-3)]">
              {t(`pro.raceDist.${est.key}`)}
            </div>
            <div className="mt-1 font-mono text-lg font-bold text-[var(--eh-ink)]">
              {formatClock(est.timeSec)}
            </div>
            <div className="text-xs text-[var(--eh-ink-2)]">
              {formatPace(est.paceSecKm, t("common.noData"))}
            </div>
          </div>
        ))}
      </div>

      <p className="text-xs leading-relaxed text-[var(--eh-ink-3)]">
        {t("pro.racePredCaveat")}
      </p>
    </section>
  );
}
