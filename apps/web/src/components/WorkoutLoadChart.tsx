import { useTranslation } from "react-i18next";

import type { StepCompliance } from "./TrainingWeek";
import {
  formatLoadDistance,
  formatLoadDuration,
  parseWorkoutLoad,
  segmentShortLabel,
  segmentTargetLabel,
  segmentsFromCompliance,
  type LoadSegment,
  type LoadThresholds,
  type LoadZone,
} from "../workoutLoad";

const ZONE_HEIGHT: Record<LoadZone, number> = {
  1: 20, 2: 40, 3: 60, 4: 80, 5: 96,
};

const ZONE_COLOR: Record<LoadZone, string> = {
  1: "var(--eh-ink-3)",
  2: "var(--eh-zone-2)",
  3: "var(--eh-zone-3)",
  4: "var(--eh-zone-4)",
  5: "var(--eh-zone-5)",
};

const RECOVERY_BACKGROUND =
  "repeating-linear-gradient(135deg, var(--eh-ok-muted) 0 2px, var(--eh-ok-soft) 2px 4px)";
const UNKNOWN_BACKGROUND =
  "repeating-linear-gradient(135deg, transparent 0 3px, var(--eh-border-strong) 3px 4px)";

function segmentHeight(segment: LoadSegment, maxPower: number): number {
  if (segment.targetKind === "rest") return 10;
  if (segment.zone) return ZONE_HEIGHT[segment.zone];
  if (segment.powerWatts != null && maxPower > 0) {
    return Math.min(92, Math.max(20, 20 + 68 * (segment.powerWatts / maxPower)));
  }
  if (segment.recovery) return 10;
  return 46;
}

function segmentBackground(segment: LoadSegment): string {
  if (segment.recovery) return RECOVERY_BACKGROUND;
  if (segment.zone) return ZONE_COLOR[segment.zone];
  if (segment.powerWatts != null) return "var(--eh-ink-3)";
  return UNKNOWN_BACKGROUND;
}

type LegendEntry = { key: string; count: number; text: string; background: string };

export function WorkoutLoadChart({
  dsl,
  sport,
  complianceSteps,
  thresholds,
}: {
  dsl: string;
  sport?: string;
  complianceSteps?: StepCompliance[] | null;
  thresholds?: LoadThresholds;
}) {
  const { t } = useTranslation();
  const planned = parseWorkoutLoad(dsl, sport, thresholds);
  const hasCompliance = complianceSteps && complianceSteps.length > 0
    && complianceSteps.some(step => step.status !== "no_data");
  const segments = hasCompliance
    ? segmentsFromCompliance(complianceSteps, planned)
    : planned;
  if (!segments || segments.length === 0) return null;
  const allTimed = segments.every(segment => segment.durationSec != null && segment.durationSec > 0);
  const allMeasured = segments.every(segment => segment.distanceM != null && segment.distanceM > 0);
  const measure = allTimed ? "time" : allMeasured ? "distance" : null;
  if (measure == null) return null;
  const valueOf = (segment: LoadSegment) =>
    measure === "time" ? segment.durationSec! : segment.distanceM!;
  const totalMeasure = segments.reduce((sum, segment) => sum + valueOf(segment), 0);
  if (totalMeasure <= 0) return null;

  const units = {
    hour: t("unit.hour"), minute: t("unit.minute"), sec: t("unit.sec"),
    km: t("unit.km"), m: t("unit.m"), watt: t("today.loadWattUnit"),
  };
  const formatMeasure = (segment: LoadSegment) =>
    measure === "time"
      ? formatLoadDuration(segment.durationSec!, units)
      : formatLoadDistance(segment.distanceM!, units);
  const targetText = (segment: LoadSegment) =>
    segmentTargetLabel(segment, units.watt) || t("today.loadNoZone");
  const segmentLabel = (segment: LoadSegment) =>
    segmentShortLabel(segment, t("today.loadRestShort"), units.watt);
  const zoneName = (segment: LoadSegment) => {
    const amount = formatMeasure(segment);
    if (segment.targetKind === "rest") return `${amount} ${t("today.loadRestShort")}`;
    const role = segment.recovery ? t("today.loadRecovery") : t("today.loadWork");
    const target = targetText(segment);
    const needsNoZone = segment.zone == null && segment.powerWatts == null
      && segment.powerRangeWatts == null;
    return `${amount} ${role} ${target}${needsNoZone && segment.targetRaw ? ` ${t("today.loadNoZone")}` : ""}`;
  };
  const description = segments.map(zoneName).join(", ");
  const hasZone = segments.some(segment => segment.zone != null);
  const hasRecovery = segments.some(segment => segment.recovery);
  const hasWork = segments.some(segment => !segment.recovery);
  const gap = segments.length > 72 ? 0 : segments.length > 36 ? 0.75 : 1.5;
  const maxPower = segments.reduce(
    (max, segment) => Math.max(max, segment.powerWatts ?? 0),
    0,
  );
  const legend: LegendEntry[] = [];
  const legendIndex = new Map<string, number>();
  for (const segment of segments) {
    const text = `${formatMeasure(segment)} · ${targetText(segment)}`;
    const key = `${text}|${segment.recovery ? "recovery" : "work"}`;
    const existing = legendIndex.get(key);
    if (existing != null) {
      legend[existing].count += 1;
    } else {
      legendIndex.set(key, legend.length);
      legend.push({ key, count: 1, text, background: segmentBackground(segment) });
    }
  }

  return (
    <span
      className="today-load-chart mt-1 block min-w-0 rounded-lg border border-[var(--eh-border)] bg-[var(--eh-subtle)] px-2 py-1.5"
      role="img"
      aria-label={t("today.loadChartAria", { summary: description })}
    >
      <span className="flex gap-1.5" style={{ height: "72px" }} aria-hidden="true">
        <span className="relative w-4 shrink-0 text-[9px] leading-none text-[var(--eh-ink-3)]">
          {hasZone && ([1, 2, 3, 4, 5] as LoadZone[]).map(zone => (
            <span
              key={zone}
              className="absolute right-0"
              style={{ bottom: `${ZONE_HEIGHT[zone]}%`, transform: "translateY(50%)" }}
            >
              {`Z${zone}`}
            </span>
          ))}
        </span>
        <span className="relative min-w-0 flex-1">
          {hasZone && ([1, 2, 3, 4, 5] as LoadZone[]).map(zone => (
            <span
              key={zone}
              className="pointer-events-none absolute inset-x-0 border-t border-[var(--eh-border-soft)]"
              style={{ bottom: `${ZONE_HEIGHT[zone]}%` }}
            />
          ))}
          <span
            className="lib-profile-bars today-load-bars flex h-full w-full items-end overflow-hidden"
            style={{ height: "100%", gap: `${gap}px`, padding: 0, borderRadius: 0, background: "transparent" }}
          >
            {segments.map((segment, index) => {
              const share = valueOf(segment) / totalMeasure;
              const label = segmentLabel(segment);
              const showLabel = label.length > 0
                && share >= Math.max(0.06, label.length * 0.018);
              return (
                <span
                  key={index}
                  className="lib-profile-seg today-load-seg relative block overflow-hidden rounded-t-[3px]"
                  aria-hidden="true"
                  title={`${formatMeasure(segment)} · ${targetText(segment)}`}
                  data-role={segment.recovery ? "recovery" : "work"}
                  data-zone={segment.zone ?? ""}
                  data-power={segment.powerWatts != null ? segment.powerWatts : undefined}
                  data-step-status={segment.status}
                  style={{
                    flexGrow: Math.max(1, valueOf(segment)),
                    flexBasis: 0,
                    flexShrink: 1,
                    minWidth: 0,
                    boxSizing: "border-box",
                    height: `${segmentHeight(segment, maxPower)}%`,
                    background: segmentBackground(segment),
                    outline: segment.zone == null && !segment.recovery && segment.targetKind !== "power"
                      ? "1px dashed var(--eh-ink-3)" : "0",
                    outlineOffset: -1,
                    opacity: 1,
                  }}
                >
                  <span
                    className="today-load-label absolute left-1/2 -translate-x-1/2 whitespace-nowrap text-[8px] font-semibold leading-none"
                    style={{
                      bottom: 2,
                      padding: "1px 2px",
                      borderRadius: 2,
                      color: "#fff",
                      background: "rgb(0 0 0 / 0.38)",
                      opacity: showLabel ? 1 : 0,
                    }}
                  >
                    {label}
                  </span>
                </span>
              );
            })}
          </span>
        </span>
      </span>
      {(hasWork || hasRecovery) && (
        <span className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[9px] leading-tight text-[var(--eh-ink-2)]" aria-hidden="true">
          {hasWork && <span className="inline-flex items-center gap-1">
            <span
              className="inline-block h-2 w-2 rounded-sm"
              style={{ background: "linear-gradient(90deg, var(--eh-zone-2), var(--eh-zone-4))" }}
            />
            {t("today.loadWork")}
          </span>}
          {hasRecovery && <span className="inline-flex items-center gap-1">
            <span
              className="inline-block h-2 w-2 rounded-sm"
              style={{ background: RECOVERY_BACKGROUND }}
            />
            {t("today.loadRecovery")}
          </span>}
        </span>
      )}
      <span className="today-load-legend" aria-hidden="true">
        {legend.map(entry => (
          <span key={entry.key} className="today-load-legend-item">
            <span className="today-load-legend-swatch" style={{ background: entry.background }} />
            <span>{entry.count > 1 ? `${entry.count}× ` : ""}{entry.text}</span>
          </span>
        ))}
      </span>
    </span>
  );
}
