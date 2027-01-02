import { useTranslation } from "react-i18next";

import type { StepCompliance } from "./TrainingWeek";
import {
  parseWorkoutLoad,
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

function segmentHeight(segment: LoadSegment): number {
  if (segment.recovery) return segment.zone ? ZONE_HEIGHT[segment.zone] : 10;
  if (segment.zone) return ZONE_HEIGHT[segment.zone];
  return 46;
}

function segmentBackground(segment: LoadSegment): string {
  if (segment.recovery) {
    return "repeating-linear-gradient(135deg, var(--eh-ok-muted) 0 2px, var(--eh-ok-soft) 2px 4px)";
  }
  if (segment.zone) return ZONE_COLOR[segment.zone];
  return "repeating-linear-gradient(135deg, transparent 0 3px, var(--eh-border-strong) 3px 4px)";
}

function segmentLabel(segment: LoadSegment, restShort: string): string {
  if (segment.recovery) return restShort;
  if (segment.zone) return `Z${segment.zone}`;
  return segment.targetRaw;
}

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
  const hasCompliance = complianceSteps && complianceSteps.length > 0
    && complianceSteps.some(step => step.status !== "no_data");
  const segments = hasCompliance
    ? segmentsFromCompliance(complianceSteps)
    : parseWorkoutLoad(dsl, sport, thresholds);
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
    km: t("unit.km"), m: t("unit.m"),
  };
  const formatSec = (seconds: number) => {
    const total = Math.max(0, Math.round(seconds));
    if (total < 60) return `${total} ${units.sec}`;
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const rest = total % 60;
    return [
      hours ? `${hours} ${units.hour}` : "",
      minutes ? `${minutes} ${units.minute}` : "",
      rest ? `${rest} ${units.sec}` : "",
    ].filter(Boolean).join(" ");
  };
  const formatDistance = (meters: number) => {
    if (meters >= 1000) {
      const km = meters / 1000;
      return `${Number.isInteger(km) ? km : km.toFixed(1)} ${units.km}`;
    }
    return `${Math.round(meters)} ${units.m}`;
  };
  const formatMeasure = (segment: LoadSegment) =>
    measure === "time" ? formatSec(segment.durationSec!) : formatDistance(segment.distanceM!);
  const zoneName = (segment: LoadSegment) => segment.zone != null
    ? `Z${segment.zone}`
    : segment.targetRaw ? `${segment.targetRaw} ${t("today.loadNoZone")}` : t("today.loadNoZone");
  const description = segments.map(segment => {
    const role = segment.recovery ? t("today.loadRecovery") : t("today.loadWork");
    return `${formatMeasure(segment)} ${role} ${zoneName(segment)}`;
  }).join(", ");
  const hasZone = segments.some(segment => segment.zone != null);
  const hasRecovery = segments.some(segment => segment.recovery);
  const hasWork = segments.some(segment => !segment.recovery);
  const gap = segments.length > 72 ? 0 : segments.length > 36 ? 0.75 : 1.5;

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
              const label = segmentLabel(segment, t("today.loadRestShort"));
              const showLabel = share >= 0.045 && label.length > 0;
              return (
                <span
                  key={index}
                  className="lib-profile-seg today-load-seg relative block overflow-hidden rounded-t-[3px]"
                  aria-hidden="true"
                  title={`${formatMeasure(segment)} · ${label || zoneName(segment)}`}
                  data-role={segment.recovery ? "recovery" : "work"}
                  data-zone={segment.zone ?? ""}
                  data-step-status={segment.status}
                  style={{
                    flexGrow: Math.max(1, valueOf(segment)),
                    flexBasis: 0,
                    flexShrink: 1,
                    minWidth: 0,
                    boxSizing: "border-box",
                    height: `${segmentHeight(segment)}%`,
                    background: segmentBackground(segment),
                    outline: segment.zone == null && !segment.recovery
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
              style={{ background: "repeating-linear-gradient(135deg, var(--eh-ok-muted) 0 2px, var(--eh-ok-soft) 2px 4px)" }}
            />
            {t("today.loadRecovery")}
          </span>}
        </span>
      )}
    </span>
  );
}
