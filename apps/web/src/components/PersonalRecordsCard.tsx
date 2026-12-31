import { useTranslation } from "react-i18next";

import type { PowerUnit } from "./ProAnalyticsPanels";
import { formatPace, journalDate } from "../format";
import type { PersonalRecordsSummary, PrScope } from "../lib/personalRecords";
import { Link } from "../router";

function formatFinishTime(totalSec: number): string {
  const s = Math.max(0, Math.round(totalSec));
  const hours = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function formatPowerTile(watts: number, unit: PowerUnit, weightKg: number | null): string {
  if (unit === "wkg" && weightKg && weightKg > 0) {
    return `${(watts / weightKg).toFixed(2)} W/kg`;
  }
  return `${Math.round(watts)} W`;
}

export function PersonalRecordsCard({
  records,
  scope,
  onScopeChange,
  powerUnit,
  weightKg,
  locale,
}: {
  records: PersonalRecordsSummary;
  scope: PrScope;
  onScopeChange: (next: PrScope) => void;
  powerUnit: PowerUnit;
  weightKg: number | null;
  locale: string;
}) {
  const { t } = useTranslation();
  const noData = t("common.noData");

  return (
    <section className="stats-card" aria-label={t("pro.prTitle")}>
      <div className="analytics-card-head flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="analytics-eyebrow">{t("pro.prEyebrow")}</div>
          <h3 className="analytics-title">{t("pro.prTitle")}</h3>
        </div>
        <div className="inline-flex rounded-xl border border-[var(--eh-border)] bg-[var(--eh-surface-2)] p-0.5 text-xs">
          <button
            type="button"
            className={
              scope === "season"
                ? "rounded-lg bg-[var(--eh-surface)] px-2.5 py-1 font-semibold text-[var(--eh-ink)] shadow-sm"
                : "rounded-lg px-2.5 py-1 text-[var(--eh-ink-2)]"
            }
            aria-pressed={scope === "season"}
            onClick={() => onScopeChange("season")}
          >
            {t("pro.prScopeSeason", { year: records.seasonYear })}
          </button>
          <button
            type="button"
            className={
              scope === "all"
                ? "rounded-lg bg-[var(--eh-surface)] px-2.5 py-1 font-semibold text-[var(--eh-ink)] shadow-sm"
                : "rounded-lg px-2.5 py-1 text-[var(--eh-ink-2)]"
            }
            aria-pressed={scope === "all"}
            onClick={() => onScopeChange("all")}
          >
            {t("pro.prScopeAll")}
          </button>
        </div>
      </div>

      {!records.hasAnyRunning && !records.hasAnyCycling ? (
        <p className="mt-3 text-sm text-[var(--eh-ink-2)]">{t("pro.prEmpty")}</p>
      ) : (
        <div className="mt-3 space-y-4">
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-[var(--eh-ink-2)]">
                {t("pro.prRunningLabel")}
              </span>
              <span className="text-xs text-[var(--eh-ink-3)]">{t("pro.prRunningHint")}</span>
            </div>
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
              {records.running.map((item) => {
                const body = (
                  <>
                    <div className="text-xs font-medium text-[var(--eh-ink-2)]">
                      {t(`pro.prDist.${item.key}`)}
                    </div>
                    <div className="mt-1 text-lg font-semibold tabular-nums text-[var(--eh-ink)]">
                      {item.timeSec !== null ? formatFinishTime(item.timeSec) : noData}
                    </div>
                    <div className="mt-0.5 text-xs tabular-nums text-[var(--eh-ink-3)]">
                      {item.paceSecKm !== null
                        ? formatPace(item.paceSecKm, noData, t("unit.perKm"))
                        : noData}
                    </div>
                    {item.activityDate && (
                      <div className="mt-1 text-[11px] text-[var(--eh-ink-3)]">
                        {journalDate(item.activityDate, locale)}
                      </div>
                    )}
                  </>
                );
                return item.activityId ? (
                  <Link
                    key={item.key}
                    to={`/pro?activity=${encodeURIComponent(item.activityId)}`}
                    className="block rounded-xl border border-[var(--eh-border)] bg-[var(--eh-surface-2)] px-3 py-2.5 transition hover:border-[var(--eh-accent)]"
                  >
                    {body}
                  </Link>
                ) : (
                  <div
                    key={item.key}
                    className="rounded-xl border border-[var(--eh-border)] bg-[var(--eh-surface-2)] px-3 py-2.5 opacity-75"
                  >
                    {body}
                  </div>
                );
              })}
            </div>
          </div>

          {records.hasAnyCycling && (
            <div>
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-xs font-semibold uppercase tracking-wide text-[var(--eh-ink-2)]">
                  {t("pro.prCyclingLabel")}
                </span>
                <span className="text-xs text-[var(--eh-ink-3)]">{t("pro.prCyclingWindow")}</span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                {records.cycling.map((item) => {
                  const body = (
                    <>
                      <div className="text-xs font-medium text-[var(--eh-ink-2)]">{item.key}</div>
                      <div className="mt-1 text-lg font-semibold tabular-nums text-[var(--eh-ink)]">
                        {item.watts !== null
                          ? formatPowerTile(item.watts, powerUnit, weightKg)
                          : noData}
                      </div>
                    </>
                  );
                  return item.activityId ? (
                    <Link
                      key={item.key}
                      to={`/pro?activity=${encodeURIComponent(item.activityId)}`}
                      className="block rounded-xl border border-[var(--eh-border)] bg-[var(--eh-surface-2)] px-3 py-2.5 transition hover:border-[var(--eh-accent)]"
                    >
                      {body}
                    </Link>
                  ) : (
                    <div
                      key={item.key}
                      className="rounded-xl border border-[var(--eh-border)] bg-[var(--eh-surface-2)] px-3 py-2.5 opacity-75"
                    >
                      {body}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
