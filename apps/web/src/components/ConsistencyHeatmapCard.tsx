import { useState } from "react";
import { useTranslation } from "react-i18next";

import { journalDate, journalDuration } from "../format";
import type { ConsistencyHeatmapModel, HeatmapDay, HeatmapLevel } from "../lib/consistencyHeatmap";

const LEVEL_BG: Record<HeatmapLevel, string> = {
  0: "bg-[var(--eh-surface-2)] border-[var(--eh-border)]",
  1: "bg-emerald-500/25 border-emerald-500/35",
  2: "bg-emerald-500/50 border-emerald-500/55",
  3: "bg-emerald-500/75 border-emerald-600/70",
  4: "bg-emerald-600 border-emerald-700",
};

export function ConsistencyHeatmapCard({
  model,
  locale,
}: {
  model: ConsistencyHeatmapModel;
  locale: string;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<HeatmapDay | null>(null);
  const durUnits = { hour: t("unit.hour"), minute: t("unit.minute"), sec: t("unit.sec") };

  return (
    <section className="stats-card" aria-label={t("pro.heatmapTitle")}>
      <div className="analytics-card-head flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="analytics-eyebrow">{t("pro.heatmapEyebrow")}</div>
          <h3 className="analytics-title">{t("pro.heatmapTitle")}</h3>
        </div>
        <div className="flex flex-wrap gap-3 text-xs tabular-nums text-[var(--eh-ink-2)]">
          <span>
            <strong className="text-[var(--eh-ink)]">{model.activeDays}</strong>/{model.totalDays}{" "}
            {t("pro.heatmapActiveDays")}
          </span>
          <span>
            <strong className="text-[var(--eh-ink)]">{model.currentWeekStreak}</strong>{" "}
            {t("pro.heatmapCurrentStreak")}
          </span>
          <span>
            <strong className="text-[var(--eh-ink)]">{model.bestWeekStreak}</strong>{" "}
            {t("pro.heatmapBestStreak")}
          </span>
          <span>
            <strong className="text-[var(--eh-ink)]">{model.totalHours}</strong>{" "}
            {t("unit.hour")}
          </span>
        </div>
      </div>

      {!model.hasAnyActivity ? (
        <p className="mt-3 text-sm text-[var(--eh-ink-2)]">{t("pro.heatmapEmpty")}</p>
      ) : (
        <>
          <div className="mt-3 overflow-x-auto pb-1">
            <div
              className="inline-grid grid-flow-col gap-[3px]"
              role="grid"
              aria-label={t("pro.heatmapTitle")}
            >
              {model.weeks.map((week) => (
                <div key={week.weekStart} className="grid grid-rows-7 gap-[3px]" role="row">
                  {week.days.map((day) => {
                    const label = day.isFuture
                      ? day.date
                      : day.activityCount > 0
                        ? `${journalDate(day.date, locale)} · ${day.activityCount} · ${journalDuration(day.durationSec, durUnits)}`
                        : `${journalDate(day.date, locale)} · ${t("pro.weekRest")}`;
                    return (
                      <button
                        key={day.date}
                        type="button"
                        disabled={day.isFuture}
                        title={label}
                        aria-label={label}
                        onClick={() => setSelected(day)}
                        className={[
                          "h-[11px] w-[11px] rounded-[2px] border transition",
                          day.isFuture ? "opacity-0 pointer-events-none" : LEVEL_BG[day.level],
                          day.isToday ? "ring-1 ring-[var(--eh-ink)]" : "",
                          selected?.date === day.date ? "ring-2 ring-[var(--eh-accent)]" : "",
                        ].join(" ")}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>

          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--eh-ink-3)]">
            <div>
              {selected ? (
                selected.activityCount > 0 ? (
                  <span>
                    <strong className="text-[var(--eh-ink)]">
                      {journalDate(selected.date, locale)}
                    </strong>{" "}
                    · {t("pro.heatmapDayWorkouts", { count: selected.activityCount })} ·{" "}
                    {journalDuration(selected.durationSec, durUnits)}
                  </span>
                ) : (
                  <span>
                    <strong className="text-[var(--eh-ink)]">
                      {journalDate(selected.date, locale)}
                    </strong>{" "}
                    · {t("pro.weekRest")}
                  </span>
                )
              ) : (
                <span>{t("pro.heatmapHint")}</span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <span>{t("pro.heatmapLess")}</span>
              {([0, 1, 2, 3, 4] as const).map((lvl) => (
                <span
                  key={lvl}
                  className={`inline-block h-[10px] w-[10px] rounded-[2px] border ${LEVEL_BG[lvl]}`}
                />
              ))}
              <span>{t("pro.heatmapMore")}</span>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
