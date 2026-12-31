import { useTranslation } from "react-i18next";

import { formatPace, journalDuration } from "../format";

export type IntervalBreakdownStep = {
  index: number;
  label: string;
  is_rest: boolean;
  start_sec: number;
  planned_duration_sec: number;
  actual_samples: number;
  target_channel: "power" | "pace" | "hr" | null;
  target_min: number | null;
  target_max: number | null;
  target_label: string | null;
  avg_power_w: number | null;
  avg_hr_bpm: number | null;
  avg_pace_sec_km: number | null;
  in_zone_pct: number | null;
  status: "hit" | "close" | "missed" | "unmeasured";
};

export type IntervalBreakdown = {
  workout_id: string;
  workout_name: string;
  sport: string;
  overall_in_zone_pct: number | null;
  steps: IntervalBreakdownStep[];
};

const STATUS_BADGE: Record<IntervalBreakdownStep["status"], string> = {
  hit: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30",
  close: "bg-[var(--eh-surface-2)] text-[var(--eh-ink)] border-[var(--eh-border-strong)]",
  missed: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30",
  unmeasured: "bg-[var(--eh-surface-2)] text-[var(--eh-ink-3)] border-[var(--eh-border)]",
};

export function IntervalBreakdownCard({ breakdown }: { breakdown: IntervalBreakdown }) {
  const { t } = useTranslation();
  const noData = t("common.noData");
  const durUnits = { hour: t("unit.hour"), minute: t("unit.minute"), sec: t("unit.sec") };

  return (
    <section className="stats-card" aria-label={t("pro.intervalsTitle")}>
      <div className="analytics-card-head flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="analytics-eyebrow">{t("pro.intervalsEyebrow")}</div>
          <h3 className="analytics-title">{breakdown.workout_name}</h3>
        </div>
        {breakdown.overall_in_zone_pct !== null && (
          <span className="analytics-pill tabular-nums">
            {t("pro.intervalsOverall", { pct: Math.round(breakdown.overall_in_zone_pct) })}
          </span>
        )}
      </div>

      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[560px] border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-[var(--eh-border)] text-[var(--eh-ink-3)]">
              <th className="py-2 pr-3 font-medium">{t("pro.intervalsStep")}</th>
              <th className="py-2 pr-3 font-medium">{t("pro.intervalsDuration")}</th>
              <th className="py-2 pr-3 font-medium">{t("pro.intervalsTarget")}</th>
              <th className="py-2 pr-3 font-medium">{t("pro.intervalsActual")}</th>
              <th className="py-2 text-right font-medium">{t("pro.intervalsInZone")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--eh-border)]">
            {breakdown.steps.map((step) => {
              const actualParts: string[] = [];
              if (step.avg_power_w !== null) {
                actualParts.push(`${Math.round(step.avg_power_w)} W`);
              }
              if (step.avg_pace_sec_km !== null) {
                actualParts.push(formatPace(step.avg_pace_sec_km, noData, t("unit.perKm")));
              }
              if (step.avg_hr_bpm !== null) {
                actualParts.push(`${Math.round(step.avg_hr_bpm)} bpm`);
              }
              return (
                <tr key={step.index} className={step.is_rest ? "opacity-75" : ""}>
                  <td className="py-2 pr-3 font-medium text-[var(--eh-ink)]">{step.label}</td>
                  <td className="py-2 pr-3 tabular-nums text-[var(--eh-ink-2)]">
                    {journalDuration(step.planned_duration_sec, durUnits)}
                  </td>
                  <td className="py-2 pr-3 tabular-nums text-[var(--eh-ink-2)]">
                    {step.target_label ?? noData}
                  </td>
                  <td className="py-2 pr-3 tabular-nums text-[var(--eh-ink)]">
                    {actualParts.length > 0 ? actualParts.join(" · ") : noData}
                  </td>
                  <td className="py-2 text-right">
                    <span
                      className={`inline-block rounded-full border px-2 py-0.5 font-semibold tabular-nums ${STATUS_BADGE[step.status]}`}
                    >
                      {step.in_zone_pct !== null ? `${Math.round(step.in_zone_pct)}%` : noData}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
