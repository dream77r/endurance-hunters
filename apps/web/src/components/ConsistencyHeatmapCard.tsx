import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { journalDate, journalDuration } from "../format";
import type { ConsistencyHeatmapModel, HeatmapDay } from "../lib/consistencyHeatmap";

function weekdayShortLabel(mondayOffset: number, locale: string): string {
  // 2026-01-05 is a Monday in UTC
  const dt = new Date(Date.UTC(2026, 0, 5 + mondayOffset));
  return new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" })
    .format(dt)
    .replace(/\.$/, "");
}

function monthShortLabel(isoDate: string, locale: string): string {
  const [y, m, d] = isoDate.slice(0, 10).split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  return new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" })
    .format(dt)
    .replace(/\.$/, "");
}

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

  const monthLabels = useMemo(() => {
    let prevMonth = "";
    return model.weeks.map((week, idx) => {
      const mKey = week.weekStart.slice(0, 7);
      if (mKey !== prevMonth) {
        prevMonth = mKey;
        // Skip first column label if month changes immediately on column 1 to avoid overlap
        if (idx === 0 && model.weeks[1] && model.weeks[1].weekStart.slice(0, 7) !== mKey) {
          return "";
        }
        return monthShortLabel(week.weekStart, locale);
      }
      return "";
    });
  }, [model.weeks, locale]);

  const dowLabels = useMemo(
    () => [
      weekdayShortLabel(0, locale),
      "",
      weekdayShortLabel(2, locale),
      "",
      weekdayShortLabel(4, locale),
      "",
      "",
    ],
    [locale],
  );

  return (
    <section className="stats-card" aria-label={t("pro.heatmapTitle")}>
      <div className="analytics-card-head flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="analytics-eyebrow">{t("pro.heatmapEyebrow")}</div>
          <h3 className="analytics-title">{t("pro.heatmapTitle")}</h3>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums text-[var(--eh-ink-2)]">
          <span className="analytics-pill">
            <strong className="text-[var(--eh-ink)]">{model.activeDays}</strong>/{model.totalDays}{" "}
            {t("pro.heatmapActiveDays")}
          </span>
          <span className="analytics-pill">
            <strong className="text-[var(--eh-ink)]">{model.currentWeekStreak}</strong>{" "}
            {t("pro.heatmapCurrentStreak")}
          </span>
          <span className="analytics-pill">
            <strong className="text-[var(--eh-ink)]">{model.bestWeekStreak}</strong>{" "}
            {t("pro.heatmapBestStreak")}
          </span>
          <span className="analytics-pill">
            <strong className="text-[var(--eh-ink)]">{model.totalHours}</strong>{" "}
            {t("unit.hour")}
          </span>
        </div>
      </div>

      {!model.hasAnyActivity ? (
        <p className="mt-3 text-sm text-[var(--eh-ink-2)]">{t("pro.heatmapEmpty")}</p>
      ) : (
        <>
          <div className="eh-heatmap-scroll">
            <div className="eh-heatmap-layout">
              <div className="eh-heatmap-months" aria-hidden="true">
                {monthLabels.map((lbl, i) => (
                  <span key={model.weeks[i].weekStart} className="eh-heatmap-month-label">
                    {lbl}
                  </span>
                ))}
              </div>

              <div className="eh-heatmap-dows" aria-hidden="true">
                {dowLabels.map((lbl, idx) => (
                  <span key={idx} className="eh-heatmap-dow">
                    {lbl}
                  </span>
                ))}
              </div>

              <div
                className="eh-heatmap-grid"
                role="grid"
                aria-label={t("pro.heatmapTitle")}
              >
                {model.weeks.map((week) => (
                  <div key={week.weekStart} className="eh-heatmap-week" role="row">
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
                            "eh-heatmap-cell",
                            day.isFuture ? "is-future" : `lvl-${day.level}`,
                            day.isToday ? "is-today" : "",
                            selected?.date === day.date ? "is-selected" : "",
                          ]
                            .filter(Boolean)
                            .join(" ")}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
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
                <span key={lvl} className={`eh-heatmap-legend-swatch lvl-${lvl}`} />
              ))}
              <span>{t("pro.heatmapMore")}</span>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
