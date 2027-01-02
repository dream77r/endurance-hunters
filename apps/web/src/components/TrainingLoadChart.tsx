import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { onRovingTabKeyDown, rovingTabIndex } from "../lib/rovingTabs";

export type DailyLoadPoint = {
  date: string;
  minutes?: number | null;
  ctl: number | null;
  atl: number | null;
  tsb: number | null;
};

type RangeDays = 14 | 30 | 84;
type LoadZone = "warmup" | "underload" | "optimal" | "elevated" | "overload";

const COLOR_SHORT = "var(--eh-salmon)";
const COLOR_LONG = "var(--eh-chart-blue)";
const COLOR_BALANCE = "var(--eh-chart-purple)";

const ZONE_FILL: Record<LoadZone, string> = {
  warmup: "var(--eh-border)",
  underload: "var(--eh-ink-3)",
  optimal: "var(--eh-chart-blue)",
  elevated: "var(--eh-chart-amber)",
  overload: "var(--eh-error)",
};

const FULL_BASE_DAYS = 42;
const MIN_BASE_FOR_RATIO = 5;

const VIEW_W = 360;
const PAD_L = 34;
const PAD_R = 10;
const PLOT_W = VIEW_W - PAD_L - PAD_R;

const CHART_H = 148;
const CHART_PAD_T = 10;
const CHART_PAD_B = 8;

const BAL_H = 82;
const BAL_PAD_T = 8;
const BAL_PAD_B = 8;

function niceMax(value: number): number {
  if (value <= 0) return 30;
  const rough = value * 1.12;
  const step = rough <= 20 ? 5 : rough <= 60 ? 10 : rough <= 150 ? 25 : rough <= 300 ? 50 : 100;
  return Math.ceil(rough / step) * step;
}

function niceSignedBound(values: number[]): { min: number; max: number } {
  const rawMin = Math.min(0, ...values);
  const rawMax = Math.max(0, ...values);
  const absMax = Math.max(Math.abs(rawMin), Math.abs(rawMax), 10);
  const step = absMax <= 20 ? 5 : absMax <= 60 ? 10 : 25;
  const min = rawMin < 0 ? Math.floor((rawMin * 1.12) / step) * step : 0;
  const max = rawMax > 0 ? Math.ceil((rawMax * 1.12) / step) * step : step;
  return { min, max };
}

function formatSigned(value: number): string {
  const rounded = Math.round(value);
  if (rounded > 0) return `+${rounded}`;
  if (rounded < 0) return `−${Math.abs(rounded)}`;
  return "0";
}

function classifyRatio(ratio: number | null): LoadZone {
  if (ratio === null) return "warmup";
  if (ratio < 0.8) return "underload";
  if (ratio <= 1.3) return "optimal";
  if (ratio <= 1.5) return "elevated";
  return "overload";
}

function buildPolyline(
  points: Array<{ x: number; y: number }>,
  xAt: (i: number) => number,
  yAt: (v: number) => number,
): string {
  return points.map((p) => `${xAt(p.x).toFixed(1)},${yAt(p.y).toFixed(1)}`).join(" ");
}

function buildAreaPath(
  points: Array<{ x: number; y: number }>,
  xAt: (i: number) => number,
  yAt: (v: number) => number,
  baselineY: number,
): string {
  if (points.length < 2) return "";
  const first = points[0];
  const last = points[points.length - 1];
  const line = points
    .map((p, idx) => `${idx === 0 ? "M" : "L"}${xAt(p.x).toFixed(1)},${yAt(p.y).toFixed(1)}`)
    .join(" ");
  return `${line} L${xAt(last.x).toFixed(1)},${baselineY.toFixed(1)} L${xAt(first.x).toFixed(1)},${baselineY.toFixed(1)} Z`;
}

function buildBandPath(
  points: Array<{ x: number; low: number; high: number }>,
  xAt: (i: number) => number,
  yAt: (v: number) => number,
): string {
  if (points.length < 2) return "";
  const top = points
    .map((p, idx) => `${idx === 0 ? "M" : "L"}${xAt(p.x).toFixed(1)},${yAt(p.high).toFixed(1)}`)
    .join(" ");
  const bottom = [...points]
    .reverse()
    .map((p) => `L${xAt(p.x).toFixed(1)},${yAt(p.low).toFixed(1)}`)
    .join(" ");
  return `${top} ${bottom} Z`;
}

function dateTickIndices(length: number): number[] {
  if (length <= 1) return [0];
  if (length <= 6) return [0, length - 1];
  const a = Math.round((length - 1) / 3);
  const b = Math.round(((length - 1) * 2) / 3);
  return [0, a, b, length - 1];
}

export function TrainingLoadChart({
  volume,
  emptyLabel,
  formatDate,
}: {
  volume: DailyLoadPoint[];
  emptyLabel: string;
  formatDate: (iso: string | null) => string;
}) {
  const { t, i18n } = useTranslation();
  const uid = useId().replace(/:/g, "");
  const [rangeDays, setRangeDays] = useState<RangeDays>(30);
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);

  const totalCount = volume.length;
  const anyAtl = volume.some((d) => d.atl !== null);
  const anyCtl = volume.some((d) => d.ctl !== null);
  const anyTsb = volume.some((d) => d.tsb !== null);
  if (totalCount < 2 || (!anyAtl && !anyCtl && !anyTsb)) return null;

  // Enrich using FULL history so 42-day base & ACWR stay accurate when zoomed in
  const enriched = volume.map((d, fullIdx) => {
    const ratio =
      fullIdx >= FULL_BASE_DAYS - 1 &&
      d.atl !== null &&
      d.ctl !== null &&
      d.ctl >= MIN_BASE_FOR_RATIO
        ? d.atl / d.ctl
        : null;
    const zone = classifyRatio(ratio);
    return { ...d, fullIdx, ratio, zone };
  });

  const availableRanges = ([14, 30, 84] as RangeDays[]).filter(
    (r) => r === 14 || totalCount > (r === 30 ? 14 : 30),
  );
  const effectiveRange: RangeDays = availableRanges.includes(rangeDays)
    ? rangeDays
    : availableRanges[availableRanges.length - 1];

  const startIdx = Math.max(0, totalCount - effectiveRange);
  const slice = enriched.slice(startIdx);
  const count = slice.length;

  const atlSeries = slice.flatMap((d, x) => (d.atl === null ? [] : [{ x, y: d.atl }]));
  const ctlSeries = slice.flatMap((d, x) => (d.ctl === null ? [] : [{ x, y: d.ctl }]));
  const tsbSeries = slice.flatMap((d, x) => (d.tsb === null ? [] : [{ x, y: d.tsb }]));
  const barSeries = slice.flatMap((d, x) =>
    d.minutes != null && d.minutes > 0 ? [{ x, y: d.minutes }] : [],
  );
  const corridorPoints = slice.flatMap((d, x) =>
    d.fullIdx >= FULL_BASE_DAYS - 1 && d.ctl !== null && d.ctl >= MIN_BASE_FOR_RATIO
      ? [{ x, low: d.ctl * 0.8, high: d.ctl * 1.3 }]
      : [],
  );

  const hasFullBase = totalCount >= FULL_BASE_DAYS;
  const activeIdx =
    selectedIndex !== null && selectedIndex >= 0 && selectedIndex < count
      ? selectedIndex
      : count - 1;
  const active = slice[activeIdx];
  const isInspecting = selectedIndex !== null;

  const fmtRatio = (v: number) =>
    i18n.language.startsWith("ru") ? v.toFixed(1).replace(".", ",") : v.toFixed(1);

  const zoneText = (z: LoadZone) => {
    if (z === "underload") return t("pro.zoneUnderloadShort");
    if (z === "optimal") return t("pro.zoneOptimalShort");
    if (z === "elevated") return t("pro.zoneElevatedShort");
    if (z === "overload") return t("pro.zoneOverloadShort");
    return t("pro.zoneWarmupShort");
  };

  let statusLabel: string;
  let statusTone: string;
  if (active.ratio !== null) {
    statusLabel = `${zoneText(active.zone)} · ${fmtRatio(active.ratio)}×`;
    statusTone = active.zone;
  } else if (!hasFullBase) {
    statusLabel = t("pro.historyProgress", { count: totalCount });
    statusTone = "warmup";
  } else {
    statusLabel = zoneText("warmup");
    statusTone = "warmup";
  }

  const xAt = (idx: number) =>
    count <= 1 ? PAD_L + PLOT_W / 2 : PAD_L + (idx / (count - 1)) * PLOT_W;
  const activeX = xAt(activeIdx);

  // Main corridor chart scale
  const loadMax = niceMax(
    Math.max(
      0,
      ...atlSeries.map((p) => p.y),
      ...ctlSeries.map((p) => p.y),
      ...corridorPoints.map((p) => p.high),
    ),
  );
  const loadMid = Math.round(loadMax / 2);
  const loadPlotH = CHART_H - CHART_PAD_T - CHART_PAD_B;
  const yLoad = (val: number) =>
    CHART_PAD_T + (1 - Math.min(val, loadMax) / loadMax) * loadPlotH;
  const loadBaseY = yLoad(0);
  const barMax = Math.max(0, ...barSeries.map((b) => b.y));
  const barScaleMax = Math.max(loadMax, barMax * 1.15);
  const barY = (val: number) =>
    CHART_PAD_T + (1 - Math.min(val, barScaleMax) / barScaleMax) * loadPlotH * 0.85 + loadPlotH * 0.15;
  const barWidth = Math.max(2, Math.min(10, (PLOT_W / Math.max(count, 1)) * 0.56));

  // Balance panel scale
  const hasBalance = tsbSeries.length > 1;
  const balBounds = niceSignedBound(tsbSeries.map((p) => p.y));
  const balSpan = balBounds.max - balBounds.min || 1;
  const balPlotH = BAL_H - BAL_PAD_T - BAL_PAD_B;
  const yBal = (val: number) => BAL_PAD_T + (1 - (val - balBounds.min) / balSpan) * balPlotH;
  const balZeroY = yBal(0);
  const showBalMax = balBounds.max > 0 && Math.abs(yBal(balBounds.max) - balZeroY) >= 13;
  const showBalMin = balBounds.min < 0 && Math.abs(yBal(balBounds.min) - balZeroY) >= 13;

  const formatRate = (value: number | null) =>
    value === null ? emptyLabel : `${Math.round(value)} ${t("pro.loadPerDay")}`;
  const formatBalance = (value: number | null) =>
    value === null ? emptyLabel : `${formatSigned(value)} ${t("unit.minute")}`;

  const ticks = dateTickIndices(count);
  const rangeLabel = (r: RangeDays) =>
    r === 14 ? t("pro.range14") : r === 30 ? t("pro.range30") : t("pro.range84");

  const renderHitAreas = (height: number, withDataAttr = false) =>
    slice.map((d, idx) => {
      const left = idx === 0 ? PAD_L : (xAt(idx - 1) + xAt(idx)) / 2;
      const right = idx === count - 1 ? VIEW_W - PAD_R : (xAt(idx) + xAt(idx + 1)) / 2;
      return (
        <rect
          key={d.date}
          data-load-day={withDataAttr ? d.date : undefined}
          x={left}
          y={0}
          width={Math.max(1, right - left)}
          height={height}
          fill="transparent"
          onPointerEnter={() => setSelectedIndex(idx)}
          onPointerDown={() => setSelectedIndex(idx)}
        />
      );
    });

  return (
    <figure
      data-chart="ctl-atl-tsb"
      aria-label={t("pro.loadTitle")}
      className="load-card"
      onPointerLeave={(e) => {
        if (e.pointerType === "mouse") setSelectedIndex(null);
      }}
    >
      <div className="load-card-head">
        <div>
          <figcaption className="load-card-title">{t("pro.loadTitle")}</figcaption>
          <p className="load-card-sub">
            {isInspecting
              ? `${formatDate(active.date)}${active.minutes != null && active.minutes > 0 ? ` · ${t("pro.dayVolume", { value: `${Math.round(active.minutes)} ${t("unit.minute")}` })}` : ""}`
              : `${formatDate(slice[0].date)} — ${formatDate(slice[count - 1].date)}`}
          </p>
        </div>

        <div className="load-head-controls">
          {availableRanges.length > 1 && (
            <div className="load-seg" role="tablist" aria-label={t("pro.loadTitle")}>
              {availableRanges.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="tab"
                  aria-selected={effectiveRange === r}
                  tabIndex={rovingTabIndex(effectiveRange === r)}
                  onClick={() => {
                    setRangeDays(r);
                    setSelectedIndex(null);
                  }}
                  onKeyDown={onRovingTabKeyDown}
                >
                  {rangeLabel(r)}
                </button>
              ))}
            </div>
          )}
          {isInspecting ? (
            <button
              type="button"
              className="load-reset-btn"
              onClick={() => setSelectedIndex(null)}
            >
              {t("pro.latestDay")}
            </button>
          ) : (
            <span className="load-status" data-tone={statusTone}>
              {statusLabel}
            </span>
          )}
        </div>
      </div>

      <dl className="load-kpis">
        <div className="load-kpi">
          <dt>
            <i className="load-swatch" style={{ background: COLOR_SHORT }} aria-hidden="true" />
            <span>{t("pro.short")}</span>
            <small>{t("pro.shortHint")}</small>
          </dt>
          <dd>{formatRate(active.atl)}</dd>
        </div>
        <div className="load-kpi">
          <dt>
            <i className="load-swatch" style={{ background: COLOR_LONG }} aria-hidden="true" />
            <span>{t("pro.long")}</span>
            <small>{t("pro.longHint")}</small>
          </dt>
          <dd>{formatRate(active.ctl)}</dd>
        </div>
        <div className="load-kpi">
          <dt>
            <i className="load-swatch load-swatch-dash" style={{ borderColor: COLOR_BALANCE }} aria-hidden="true" />
            <span>{t("pro.balance")}</span>
            <small>
              {active.ratio !== null
                ? t("pro.ratioOfBase", { ratio: fmtRatio(active.ratio) })
                : t("pro.balanceHint")}
            </small>
          </dt>
          <dd>{formatBalance(active.tsb)}</dd>
        </div>
      </dl>

      <div className="load-plot-wrap">
        <div className="load-upper-legend">
          {corridorPoints.length > 1 && (
            <span className="load-bar-key">
              <i className="load-corridor-swatch" aria-hidden="true" />
              {t("pro.corridorLegend")}
            </span>
          )}
          {barSeries.length > 0 && (
            <span className="load-bar-key">
              <i aria-hidden="true" />
              {t("pro.loadLegendBars")}
            </span>
          )}
        </div>

        <svg
          viewBox={`0 0 ${VIEW_W} ${CHART_H}`}
          role="img"
          aria-label={t("pro.loadTitle")}
          className="load-svg"
        >
          {[0, loadMid, loadMax].map((tick) => {
            const y = yLoad(tick);
            return (
              <g key={tick}>
                <line
                  x1={PAD_L}
                  y1={y}
                  x2={VIEW_W - PAD_R}
                  y2={y}
                  stroke={tick === 0 ? "var(--eh-border-strong)" : "var(--eh-border-soft)"}
                  strokeWidth={tick === 0 ? 1 : 0.9}
                  strokeDasharray={tick === 0 ? undefined : "3 3"}
                />
                <text x={PAD_L - 6} y={y + 3} textAnchor="end" className="load-axis-text">
                  {tick}
                </text>
              </g>
            );
          })}

          {corridorPoints.length > 1 && (
            <path
              data-corridor=""
              d={buildBandPath(corridorPoints, xAt, yLoad)}
              fill="var(--eh-chart-blue)"
              fillOpacity={0.13}
            />
          )}

          {barSeries.map((bar) => {
            const y = barY(bar.y);
            const h = Math.max(1, loadBaseY - y);
            const isActive = isInspecting && bar.x === activeIdx;
            return (
              <rect
                key={bar.x}
                data-load-bar=""
                x={xAt(bar.x) - barWidth / 2}
                y={y}
                width={barWidth}
                height={h}
                rx={1.5}
                fill={isActive ? "var(--eh-salmon)" : "var(--eh-border)"}
                fillOpacity={isActive ? 0.34 : 1}
              />
            );
          })}

          {ctlSeries.length > 1 && (
            <polyline
              points={buildPolyline(ctlSeries, xAt, yLoad)}
              fill="none"
              stroke={COLOR_LONG}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {atlSeries.length > 1 && (
            <polyline
              points={buildPolyline(atlSeries, xAt, yLoad)}
              fill="none"
              stroke={COLOR_SHORT}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {isInspecting && (
            <line
              x1={activeX}
              y1={CHART_PAD_T}
              x2={activeX}
              y2={loadBaseY}
              stroke="var(--eh-ink-3)"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
          )}

          {active.ctl !== null && (
            <circle cx={activeX} cy={yLoad(active.ctl)} r="3.2" fill={COLOR_LONG} stroke="var(--eh-bg)" strokeWidth="1.5" />
          )}
          {active.atl !== null && (
            <circle cx={activeX} cy={yLoad(active.atl)} r="3.6" fill={COLOR_SHORT} stroke="var(--eh-bg)" strokeWidth="1.6" />
          )}

          {renderHitAreas(CHART_H, true)}
        </svg>

        <div className="load-strip-wrap" aria-label={t("pro.corridorStripLabel")}>
          <div className="load-strip">
            {slice.map((d, idx) => (
              <button
                key={d.date}
                type="button"
                data-strip-day={d.date}
                data-zone={d.zone}
                aria-label={`${formatDate(d.date)} · ${zoneText(d.zone)}`}
                aria-pressed={isInspecting && idx === activeIdx}
                className="load-strip-cell"
                style={{ background: ZONE_FILL[d.zone] }}
                onPointerEnter={() => setSelectedIndex(idx)}
                onClick={() => setSelectedIndex(idx)}
              />
            ))}
          </div>
          <div className="load-strip-legend">
            <span><i style={{ background: ZONE_FILL.underload }} />{t("pro.zoneUnderloadShort")}</span>
            <span><i style={{ background: ZONE_FILL.optimal }} />{t("pro.zoneOptimalShort")}</span>
            <span><i style={{ background: ZONE_FILL.elevated }} />{t("pro.zoneElevatedShort")}</span>
            <span><i style={{ background: ZONE_FILL.overload }} />{t("pro.zoneOverloadShort")}</span>
          </div>
        </div>

        <div className="load-dates">
          {ticks.map((idx) => (
            <span key={idx}>{formatDate(slice[idx].date)}</span>
          ))}
        </div>
      </div>

      {!hasFullBase && (
        <div className="load-warmup-note">
          <p>{t("pro.historyShortNote", { count: totalCount })}</p>
          <a href="/settings#device-files" className="journal-link">
            {t("pro.loadMoreHistory")}
          </a>
        </div>
      )}

      {hasBalance && (
        <details className="journal-fold">
          <summary>{t("pro.balanceDetailsTitle")}</summary>
          <svg
            viewBox={`0 0 ${VIEW_W} ${BAL_H}`}
            role="img"
            aria-label={t("pro.balance")}
            className="load-svg"
            id={`${uid}-bal`}
          >
            <defs>
              <clipPath id={`${uid}-pos`}>
                <rect x={PAD_L} y={0} width={PLOT_W} height={Math.max(0, balZeroY)} />
              </clipPath>
              <clipPath id={`${uid}-neg`}>
                <rect x={PAD_L} y={balZeroY} width={PLOT_W} height={Math.max(0, BAL_H - balZeroY)} />
              </clipPath>
            </defs>

            {showBalMax && (
              <text x={PAD_L - 6} y={yBal(balBounds.max) + 3} textAnchor="end" className="load-axis-text">
                {formatSigned(balBounds.max)}
              </text>
            )}
            <line
              data-zero-line=""
              x1={PAD_L}
              y1={balZeroY}
              x2={VIEW_W - PAD_R}
              y2={balZeroY}
              stroke="var(--eh-border-strong)"
              strokeWidth="1"
              strokeDasharray="3 3"
            />
            <text x={PAD_L - 6} y={balZeroY + 3} textAnchor="end" className="load-axis-text load-axis-zero">
              0
            </text>
            {showBalMin && (
              <text x={PAD_L - 6} y={yBal(balBounds.min) + 3} textAnchor="end" className="load-axis-text">
                {formatSigned(balBounds.min)}
              </text>
            )}

            <path
              d={buildAreaPath(tsbSeries, xAt, yBal, balZeroY)}
              fill="var(--eh-chart-blue)"
              fillOpacity={0.14}
              clipPath={`url(#${uid}-pos)`}
            />
            <path
              d={buildAreaPath(tsbSeries, xAt, yBal, balZeroY)}
              fill="var(--eh-chart-purple)"
              fillOpacity={0.14}
              clipPath={`url(#${uid}-neg)`}
            />

            <polyline
              points={buildPolyline(tsbSeries, xAt, yBal)}
              fill="none"
              stroke={COLOR_BALANCE}
              strokeWidth="1.9"
              strokeDasharray="4 3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />

            {isInspecting && (
              <line
                x1={activeX}
                y1={BAL_PAD_T}
                x2={activeX}
                y2={BAL_H - BAL_PAD_B}
                stroke="var(--eh-ink-3)"
                strokeWidth="1"
                strokeDasharray="2 2"
              />
            )}
            {active.tsb !== null && (
              <circle cx={activeX} cy={yBal(active.tsb)} r="3.2" fill={COLOR_BALANCE} stroke="var(--eh-bg)" strokeWidth="1.5" />
            )}

            {renderHitAreas(BAL_H)}
          </svg>
          <div className="load-dates">
            {ticks.map((idx) => (
              <span key={idx}>{formatDate(slice[idx].date)}</span>
            ))}
          </div>
          <ul className="load-explain-list">
            <li>{t("pro.loadExplainShort")}</li>
            <li>{t("pro.loadExplainLong")}</li>
            <li>{t("pro.loadExplainCorridor")}</li>
            <li>{t("pro.loadExplainBalance")}</li>
          </ul>
        </details>
      )}
    </figure>
  );
}
