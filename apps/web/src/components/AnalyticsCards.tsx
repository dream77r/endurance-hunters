import { useState, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  buildPowerProfile,
  latestThresholds,
  thresholdHistory,
  type LoadGuideBand,
  type LoadGuideModel,
  type PowerProfileModel,
  type WeekOverviewModel,
} from "../analyticsCards";
import type { FtpTteSummary, PowerPeaks, ThresholdVersion } from "../api";
import { journalDate } from "../format";
import { formatPowerValue, PowerUnitToggle, type PowerUnit } from "./ProAnalyticsPanels";

const ZONE_LABEL_KEYS: Record<LoadGuideModel["zone"], string> = {
  warmup: "pro.zoneWarmup",
  underload: "pro.zoneUnderload",
  optimal: "pro.zoneOptimal",
  elevated: "pro.zoneElevated",
  overload: "pro.zoneOverload",
};

const BAND_LABEL_KEYS: Record<LoadGuideBand["key"], string> = {
  underload: "pro.zoneBandUnder",
  optimal: "pro.zoneBandWork",
  elevated: "pro.zoneBandHigh",
  overload: "pro.zoneBandOver",
};

const LOAD_NOTE_KEYS: Record<LoadGuideModel["zone"], string> = {
  warmup: "pro.loadNoteWarmup",
  underload: "pro.loadNoteUnder",
  optimal: "pro.loadNoteOptimal",
  elevated: "pro.loadNoteElevated",
  overload: "pro.loadNoteOverload",
};

function sportLabelKey(sport: string | null): string {
  return sport ? `sport.${sport}` : "pro.weekVolumeOnly";
}

export function WeekOverviewCard({ model, locale }: { model: WeekOverviewModel; locale: string }) {
  const { t } = useTranslation();
  const fallbackDate = model.days.find((day) => day.isToday)?.date
    ?? [...model.days].reverse().find((day) => !day.isRest)?.date
    ?? model.endDate;
  const [selected, setSelected] = useState(fallbackDate);
  const active = model.days.find((day) => day.date === selected)
    ?? model.days.find((day) => day.date === fallbackDate)
    ?? model.days[0];
  const maxMinutes = Math.max(1, ...model.days.map((day) => day.minutes ?? 0));
  const todayDay = model.days.find((day) => day.isToday)?.weekdayShort;
  const activeLabel = active.isRest
    ? `${journalDate(active.date, locale)} · ${t("pro.weekRest")}`
    : `${journalDate(active.date, locale)} · ${Math.round(active.minutes ?? 0)} ${t("unit.minute")}${active.activityName ? ` · ${active.activityName}` : ""}`;

  return (
    <section className="analytics-card pro-week-card" aria-label={t("pro.weekTitle")}>
      <div className="analytics-card-head">
        <div>
          <div className="analytics-eyebrow">{t("pro.weekTitle")}</div>
          <div className="analytics-title">{model.rangeLabel}</div>
        </div>
        {todayDay && <span className="analytics-pill">{t("pro.weekToday", { day: todayDay })}</span>}
      </div>
      <div className="pro-week-meta">
        <span>{journalDate(active.date, locale)}</span>
        <span className="analytics-pill">{active.isRest ? t("pro.weekRest") : t(sportLabelKey(active.sport))}</span>
      </div>
      <div className="pro-week-row" role="group" aria-label={t("pro.weekTitle")}>
        {model.days.map((day) => {
          const percent = day.minutes === null ? 0 : Math.min(100, Math.round((day.minutes / maxMinutes) * 100));
          const className = [
            "pro-day",
            `type-${day.sport ?? "other"}`,
            day.isRest ? "rest" : "",
            day.isToday ? "today" : "",
            day.date === active.date ? "sel" : "",
          ].filter(Boolean).join(" ");
          const typeText = day.isRest ? t("pro.weekRest") : t(sportLabelKey(day.sport));
          return (
            <button
              key={day.date}
              type="button"
              className={className}
              style={{ "--p": percent } as CSSProperties}
              aria-pressed={day.date === active.date}
              aria-label={`${journalDate(day.date, locale)} · ${typeText}`}
              onClick={() => setSelected(day.date)}
            >
              <span className={`pro-ring${day.isRest ? " rest" : ""}`}>
                <span>{day.isRest ? "" : day.minutes === null ? "—" : Math.round(day.minutes)}</span>
              </span>
              <span className="pro-dow">{day.weekdayShort}</span>
              <span className="pro-dtype">{typeText}</span>
            </button>
          );
        })}
      </div>
      <div className="pro-week-detail">
        {model.hasData ? activeLabel : t("pro.weekNoData")}
      </div>
    </section>
  );
}

function weekShortLabel(
  week: LoadGuideModel["weeks"][number],
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (week.labelType === "weeksAgo") return t("pro.weeksAgo", { count: week.weeksAgo });
  if (week.labelType === "lastWeek") return t("pro.lastWeek");
  return t("pro.thisWeek");
}

export function LoadGuideCard({
  model,
  children,
}: {
  model: LoadGuideModel;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const hasData = model.weeks.some((week) => week.totalMinutes !== null || week.rollingLoad !== null);
  const plotLeft = 34;
  const plotRight = 310;
  const plotWidth = plotRight - plotLeft;
  const top = 16;
  const bottom = 158;
  const plotHeight = bottom - top;
  const y = (value: number) => bottom - (Math.max(0, Math.min(model.yMax, value)) / model.yMax) * plotHeight;
  const centers = model.weeks.map((_, index) =>
    plotLeft + (plotWidth / model.weeks.length) * (index + 0.5));
  const barWidth = Math.min(24, (plotWidth / model.weeks.length) * 0.45);
  const lineSegments: Array<Array<{ index: number; value: number }>> = [];
  model.weeks.forEach((week, index) => {
    if (week.rollingLoad === null || !Number.isFinite(week.rollingLoad)) return;
    const current = lineSegments[lineSegments.length - 1];
    if (!current || current[current.length - 1].index !== index - 1) {
      lineSegments.push([{ index, value: week.rollingLoad }]);
    } else {
      current.push({ index, value: week.rollingLoad });
    }
  });
  const gridTicks = [0, model.yMax / 2, model.yMax];
  const currentLabel = model.currentLoad === null ? t("common.noData") : String(Math.round(model.currentLoad));

  return (
    <section className="analytics-card pro-load-card" aria-label={t("pro.loadGuideTitle")}>
      <div className="analytics-card-head pro-load-head">
        <div>
          <div className="analytics-eyebrow">{t("pro.loadGuideTitle")}</div>
          <div className="analytics-load-status">
            <span className="analytics-status-dot" aria-hidden="true" />
            <span>{t(ZONE_LABEL_KEYS[model.zone])}</span>
          </div>
        </div>
        <div className="analytics-big-load">
          <strong>{currentLabel}</strong>
          <small>{t("pro.loadNow")}, {t("unit.minute")}</small>
        </div>
      </div>
      {hasData ? (
        <>
          <svg
            className="pro-load-chart"
            viewBox="0 0 440 190"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label={t("pro.loadGuideTitle")}
          >
            {model.bands.map((band) => {
              const to = Math.min(band.to, model.yMax);
              const bandTop = y(to);
              const bandBottom = y(band.from);
              return (
                <rect
                  key={band.key}
                  className={`analytics-band analytics-band-${band.key}`}
                  x={plotLeft}
                  y={bandTop}
                  width={plotWidth}
                  height={Math.max(0, bandBottom - bandTop)}
                />
              );
            })}
            <g className="analytics-grid">
              {model.bands.length > 0 ? model.bands.map((band) => (
                <line key={band.key} x1={plotLeft} y1={y(band.from)} x2={plotRight} y2={y(band.from)} />
              )) : gridTicks.map((tick) => (
                <line key={tick} x1={plotLeft} y1={y(tick)} x2={plotRight} y2={y(tick)} />
              ))}
              <line className="baseline" x1={plotLeft} y1={y(0)} x2={plotRight} y2={y(0)} />
            </g>
            {model.bands.map((band) => {
              const to = Math.min(band.to, model.yMax);
              const bandTop = y(to);
              const bandBottom = y(band.from);
              return (
                <text
                  key={band.key}
                  className={`analytics-band-label${model.zone === band.key ? " on" : ""}`}
                  x="432"
                  y={(bandTop + bandBottom) / 2 + 3}
                  textAnchor="end"
                >
                  {t(BAND_LABEL_KEYS[band.key])}
                </text>
              );
            })}
            {model.weeks.map((week, index) => {
              if (week.totalMinutes === null || !Number.isFinite(week.totalMinutes) || week.totalMinutes <= 0) return null;
              const barTop = y(week.totalMinutes);
              return (
                <rect
                  key={week.weekStart}
                  className={`analytics-bar${week.isCurrent ? " is-current" : ""}`}
                  x={centers[index] - barWidth / 2}
                  y={barTop}
                  width={barWidth}
                  height={Math.max(1, bottom - barTop)}
                  rx="4"
                />
              );
            })}
            {lineSegments.map((segment) => {
              const points = segment.map((point) => `${centers[point.index].toFixed(1)},${y(point.value).toFixed(1)}`).join(" ");
              const first = segment[0];
              const last = segment[segment.length - 1];
              return segment.length > 1 ? (
                <g key={`segment-${first.index}`}>
                  <polygon
                    className="analytics-load-area"
                    points={`${points} ${centers[last.index].toFixed(1)},${bottom} ${centers[first.index].toFixed(1)},${bottom}`}
                  />
                  <polyline className="analytics-load-line" points={points} />
                </g>
              ) : null;
            })}
            <g>
              {model.weeks.map((week, index) => {
                if (week.rollingLoad === null || !Number.isFinite(week.rollingLoad)) return null;
                return (
                  <circle
                    key={`point-${week.weekStart}`}
                    className="analytics-point"
                    cx={centers[index].toFixed(1)}
                    cy={y(week.rollingLoad).toFixed(1)}
                    r={week.isCurrent ? 3.4 : 2.8}
                  />
                );
              })}
            </g>
            <g className="analytics-values">
              {model.weeks.map((week, index) => {
                if (week.totalMinutes === null || !Number.isFinite(week.totalMinutes)) return null;
                return (
                  <text
                    key={`value-${week.weekStart}`}
                    className={week.isCurrent ? "current" : undefined}
                    x={centers[index].toFixed(1)}
                    y={Math.max(top - 1, y(week.totalMinutes) - 8).toFixed(1)}
                    textAnchor="middle"
                  >
                    {Math.round(week.totalMinutes)}
                  </text>
                );
              })}
            </g>
            <g className="analytics-axis">
              {gridTicks.map((tick) => (
                <text key={tick} x="28" y={y(tick) + 3} textAnchor="end">{Math.round(tick)}</text>
              ))}
            </g>
            <g className="analytics-x-labels">
              {model.weeks.map((week, index) => (
                <text key={`week-${week.weekStart}`} x={centers[index].toFixed(1)} y="184" textAnchor="middle">
                  {weekShortLabel(week, t)}
                </text>
              ))}
            </g>
          </svg>
          <div className="analytics-legend-row">
            <span><i className="line" aria-hidden="true" />{t("pro.loadLegendLoad")}</span>
            <span><i className="bar" aria-hidden="true" />{t("pro.loadLegendVolume")}</span>
          </div>
          <p className="analytics-note">{t(LOAD_NOTE_KEYS[model.zone])}</p>
        </>
      ) : (
        <p className="analytics-empty">{t("pro.loadNoData")}</p>
      )}
      {children ? (
        <details className="journal-fold pro-load-details">
          <summary>{t("pro.loadDetails")}</summary>
          {children}
        </details>
      ) : null}
    </section>
  );
}

function Sparkline({ values, tone }: { values: number[]; tone: string }) {
  const width = 56;
  const height = 26;
  if (!values.length) return <span className="analytics-spark-empty" aria-hidden="true" />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const points = values.map((value, index) => {
    const x = 3 + (values.length === 1 ? 0 : (index / (values.length - 1)) * (width - 6));
    const y = span === 0 ? height / 2 : 4 + (1 - (value - min) / span) * (height - 8);
    return { x, y };
  });
  const path = points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(" ");
  const last = points[points.length - 1];
  return (
    <svg className={`analytics-spark spark-${tone}`} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <path d={points.length > 1 ? path : `M3 ${height / 2} L${width - 3} ${height / 2}`} />
      <circle cx={last.x.toFixed(1)} cy={last.y.toFixed(1)} r="2.1" />
    </svg>
  );
}

type MetricRow = {
  id: string;
  badge: string;
  label: string;
  value: string;
  unit: string;
  effective: string;
  secondLabel: string;
  points: number[];
  tone: string;
};

function formatPaceSeconds(secondsPerKm: number): string {
  const total = Math.max(0, Math.round(secondsPerKm));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function buildMetricRows(
  thresholds: ThresholdVersion[],
  onDate: string,
  locale: string,
  t: (key: string, options?: Record<string, unknown>) => string,
  unit: PowerUnit,
  weightKg: number | null,
  ftpEstimate?: FtpTteSummary | null,
): MetricRow[] {
  const latest = latestThresholds(thresholds, onDate);
  const rows: MetricRow[] = [];
  const add = (
    metric: string,
    badge: string,
    label: string,
    value: string,
    unitLabel: string,
    secondTop: string,
    secondBottom: string,
    tone: string,
  ) => {
    rows.push({
      id: metric,
      badge,
      label,
      value,
      unit: unitLabel,
      effective: secondTop,
      secondLabel: secondBottom,
      points: thresholdHistory(thresholds, metric, onDate),
      tone,
    });
  };
  const ftp = latest.ftp_watts;
  if (ftp) {
    const formatted = formatPowerValue(ftp.value, unit, weightKg, locale);
    const tteSec = latest.tte_sec?.value ?? ftpEstimate?.estimated_tte_sec ?? null;
    add(
      "ftp_watts",
      "FTP",
      t("pro.metricFtp"),
      formatted ?? t("common.noData"),
      unit === "wkg" ? t("pro.unitWkg") : t("pro.watt"),
      tteSec ? `${Math.round(tteSec / 60)} ${t("unit.minute")}` : journalDate(ftp.effective_from, locale),
      tteSec ? t("pro.metricTte") : t("pro.metricEffective"),
      "ftp",
    );
  }
  const lthr = latest.threshold_hr_bpm;
  const maxHr = latest.max_hr_bpm;
  if (lthr) {
    add(
      "threshold_hr_bpm",
      "HR",
      t("pro.metricLthr"),
      String(Math.round(lthr.value)),
      t("unit.bpm"),
      maxHr ? `${Math.round(maxHr.value)} ${t("unit.bpm")}` : journalDate(lthr.effective_from, locale),
      maxHr ? t("pro.metricHrmax") : t("pro.metricEffective"),
      "hr",
    );
  }
  const pace = latest.threshold_pace_sec_km;
  if (pace) {
    add(
      "threshold_pace_sec_km",
      "PACE",
      t("pro.metricPace"),
      formatPaceSeconds(pace.value),
      t("unit.perKm"),
      journalDate(pace.effective_from, locale),
      t("pro.metricEffective"),
      "pace",
    );
  }
  const css = latest.css_mps;
  if (css && css.value > 0) {
    add(
      "css_mps",
      "CSS",
      t("pro.metricCss"),
      formatPaceSeconds(100 / css.value),
      t("pro.per100m"),
      journalDate(css.effective_from, locale),
      t("pro.metricEffective"),
      "css",
    );
  }
  return rows;
}

export function KeyMetricsCard({
  thresholds,
  onDate,
  locale,
  unit: controlledUnit,
  onUnitChange,
  weightKg: externalWeightKg,
  ftpEstimate,
  hideUnitToggle = false,
}: {
  thresholds: ThresholdVersion[];
  onDate: string;
  locale: string;
  unit?: PowerUnit;
  onUnitChange?: (next: PowerUnit) => void;
  weightKg?: number | null;
  ftpEstimate?: FtpTteSummary | null;
  hideUnitToggle?: boolean;
}) {
  const { t } = useTranslation();
  const [internalUnit, setInternalUnit] = useState<PowerUnit>("w");
  const unit = controlledUnit ?? internalUnit;
  const setUnit = onUnitChange ?? setInternalUnit;
  const latest = latestThresholds(thresholds, onDate);
  const weightKg = externalWeightKg ?? latest.weight_kg?.value ?? null;
  const rows = buildMetricRows(thresholds, onDate, locale, t, unit, weightKg, ftpEstimate);
  return (
    <section className="analytics-card pro-metrics-card" aria-label={t("pro.metricsTitle")}>
      <div className="analytics-card-head">
        <div>
          <div className="analytics-eyebrow">{t("pro.metricsTitle")}</div>
          <div className="analytics-title analytics-title-sm">{t("pro.metricsSubtitle")}</div>
        </div>
        {!hideUnitToggle && rows.some((r) => r.id === "ftp_watts") && (
          <PowerUnitToggle unit={unit} onChange={setUnit} />
        )}
      </div>
      {unit === "wkg" && !weightKg && rows.some((r) => r.id === "ftp_watts") && (
        <p className="analytics-note">{t("pro.wkgNeedsWeight")}</p>
      )}
      {rows.length > 0 ? (
        <div className="analytics-metric-list">
          {rows.map((row) => (
            <div key={row.id} className="analytics-metric-row">
              <span className={`analytics-badge badge-${row.tone}`}>{row.badge}</span>
              <span className="analytics-metric-name">{row.label}</span>
              <span className="analytics-metric-main">
                <span className="analytics-metric-value">{row.value}</span>
                <span className="analytics-metric-unit">{row.unit}</span>
              </span>
              <span className="analytics-metric-second">
                <b>{row.effective}</b>
                {row.secondLabel}
              </span>
              <Sparkline values={row.points} tone={row.tone} />
            </div>
          ))}
        </div>
      ) : (
        <p className="analytics-empty">
          {t("pro.metricsEmpty")}{" "}
          <a className="journal-link" href="/calendar?tool=thresholds">{t("pro.metricsAdd")}</a>
        </p>
      )}
    </section>
  );
}

function windowLabel(seconds: number, t: (key: string) => string): string {
  if (seconds < 60) return `${seconds}${t("pro.shortSec")}`;
  return `${Math.round(seconds / 60)}${t("pro.shortMin")}`;
}

function buildRadar(model: PowerProfileModel) {
  const cx = 95;
  const cy = 82;
  const radius = 56;
  const count = model.axes.length;
  const pointAt = (index: number, value: number) => {
    const angle = (-90 + (360 / count) * index) * Math.PI / 180;
    const r = (radius * value) / 10;
    return [cx + Math.cos(angle) * r, cy + Math.sin(angle) * r] as const;
  };
  const polygon = (values: number[]) => values.map((value, index) => {
    const [x, y] = pointAt(index, value);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  const rings = [2, 4, 6, 8, 10].map((value) =>
    valuesArray(count, value).map((_, index) => {
      const [x, y] = pointAt(index, value);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" "));
  return { cx, cy, radius, pointAt, polygon, rings };
}

function valuesArray(count: number, value: number): number[] {
  return Array.from({ length: count }, () => value);
}

export function PowerProfileCard({
  peaks,
  locale,
  unit = "w",
  weightKg = null,
}: {
  peaks: PowerPeaks | null;
  locale: string;
  unit?: PowerUnit;
  weightKg?: number | null;
}) {
  const { t } = useTranslation();
  const model = buildPowerProfile(peaks);
  const [selected, setSelected] = useState<number | null>(null);
  if (!model) {
    return (
      <section className="analytics-card pro-profile-card" aria-label={t("pro.profileTitle")}>
        <div className="analytics-card-head">
          <div>
            <div className="analytics-eyebrow">{t("pro.profileTitle")}</div>
            <div className="analytics-title analytics-title-sm">{t("pro.profileSubtitle")}</div>
          </div>
          <span className="analytics-pill analytics-pill-quiet">{t("pro.profileNoCompare")}</span>
        </div>
        <p className="analytics-empty">{t("pro.profileNoPeaks")}</p>
      </section>
    );
  }
  const activeIndex = selected !== null && selected >= 0 && selected < model.axes.length
    ? selected
    : model.strongestIndex;
  const active = model.axes[activeIndex];
  const { cx, cy, pointAt, polygon, rings } = buildRadar(model);
  const count = model.axes.length;
  const activePoint = pointAt(activeIndex, active.relative);
  const labelPositions = model.axes.map((axis, index) => {
    const angle = (-90 + (360 / count) * index) * Math.PI / 180;
    const x = cx + Math.cos(angle) * (56 + 16);
    const yValue = cy + Math.sin(angle) * (56 + 16);
    const cos = Math.cos(angle);
    return {
      x,
      y: yValue + 3,
      anchor: (Math.abs(cos) < 0.25 ? "middle" : cos > 0 ? "start" : "end") as "start" | "middle" | "end",
      label: windowLabel(axis.windowSec, t),
    };
  });
  const localeText = (value: number) => value.toFixed(1).replace(".", locale.startsWith("ru") ? "," : ".");
  const effectiveWeight = weightKg ?? peaks?.weight_kg ?? null;
  const activeUnitLabel = unit === "wkg" && effectiveWeight ? t("pro.unitWkg") : t("pro.watt");
  const formatPeak = (watts: number) => {
    if (unit === "wkg" && effectiveWeight && effectiveWeight > 0) {
      const formatted = formatPowerValue(watts, "wkg", effectiveWeight, locale);
      return `${formatted} ${t("pro.unitWkg")}`;
    }
    return `${Math.round(watts)} ${t("pro.watt")}`;
  };
  return (
    <section className="analytics-card pro-profile-card" aria-label={t("pro.profileTitle")}>
      <div className="analytics-card-head">
        <div>
          <div className="analytics-eyebrow">{t("pro.profileTitle")}</div>
          <div className="analytics-title analytics-title-sm">{t("pro.profileSubtitle")}</div>
        </div>
        <span className="analytics-pill analytics-pill-quiet">{t("pro.profileNoCompare")}</span>
      </div>
      <div className="analytics-profile-grid">
        <div className="analytics-radar-wrap">
          <svg className="analytics-radar" viewBox="0 0 190 170" role="img" aria-label={t("pro.profileTitle")}>
            {rings.map((points, index) => (
              <polygon
                key={`ring-${index}`}
                className={index === rings.length - 1 ? "radar-outer" : "radar-ring"}
                points={points}
              />
            ))}
            {model.axes.map((_, index) => {
              const [x, yValue] = pointAt(index, 10);
              return <line key={`spoke-${index}`} className="radar-spoke" x1={cx} y1={cy} x2={x.toFixed(1)} y2={yValue.toFixed(1)} />;
            })}
            <polygon className="radar-profile-poly" points={polygon(model.axes.map((axis) => axis.relative))} />
            {labelPositions.map((label, index) => (
              <text
                key={`label-${index}`}
                className={`radar-label${index === activeIndex ? " on" : ""}`}
                x={label.x.toFixed(1)}
                y={label.y.toFixed(1)}
                textAnchor={label.anchor}
              >
                {label.label}
              </text>
            ))}
            <circle
              className="radar-marker"
              cx={activePoint[0].toFixed(1)}
              cy={activePoint[1].toFixed(1)}
              r="3.8"
            />
          </svg>
          <div className="analytics-radar-legend">
            <span><i aria-hidden="true" />{t("pro.profileLegend")}</span>
          </div>
        </div>
        <div className="analytics-profile-side">
          <div className="analytics-type-detail">
            <strong>{windowLabel(active.windowSec, t)}</strong>
            <p>
              {unit === "wkg" && effectiveWeight
                ? `${formatPeak(active.watts)}`
                : t("pro.profilePeak", { watts: Math.round(active.watts) })}
            </p>
            <div className="analytics-pts">
              <span>{t("pro.profileShare")} <b>{localeText(active.relative)}</b> / 10</span>
            </div>
          </div>
          <div className="analytics-type-list" role="group" aria-label={t("pro.profileTitle")}>
            {model.axes.map((axis, index) => (
              <button
                key={axis.windowSec}
                type="button"
                className={`analytics-type-button${index === activeIndex ? " on" : ""}`}
                aria-pressed={index === activeIndex}
                onClick={() => setSelected(index)}
              >
                {windowLabel(axis.windowSec, t)} · {unit === "wkg" && effectiveWeight ? formatPeak(axis.watts) : `${Math.round(axis.watts)} ${activeUnitLabel}`}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="analytics-note">{t("pro.profileNote")}</p>
    </section>
  );
}
