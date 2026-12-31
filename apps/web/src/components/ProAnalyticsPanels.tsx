import { useEffect, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { POWER_ZONE_COLORS, ZONE_COLORS } from "../analytics";
import {
  apiRequest,
  type EfTrendSummary,
  type FtpTteSummary,
  type PowerPeaks,
  type WeeklyZonesSummary,
} from "../api";
import { journalDate, journalDuration } from "../format";
import { ZoneBars } from "./charts";
import { INPUT, MUTED } from "../styles";

export type PowerUnit = "w" | "wkg";

export function formatPowerValue(
  watts: number | null | undefined,
  unit: PowerUnit,
  weightKg: number | null | undefined,
  locale: string,
): string | null {
  if (watts === null || watts === undefined || !Number.isFinite(watts)) return null;
  if (unit === "wkg") {
    if (!weightKg || !Number.isFinite(weightKg) || weightKg <= 0) return null;
    const raw = (watts / weightKg).toFixed(2);
    return locale.startsWith("ru") ? raw.replace(".", ",") : raw;
  }
  return String(Math.round(watts));
}

export function formatWindowShort(
  seconds: number,
  t: (key: string) => string,
): string {
  if (seconds < 60) return `${seconds}${t("pro.shortSec")}`;
  return `${Math.round(seconds / 60)}${t("pro.shortMin")}`;
}

export function PowerUnitToggle({
  unit,
  onChange,
}: {
  unit: PowerUnit;
  onChange: (next: PowerUnit) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="pro-unit-toggle" role="group" aria-label={t("pro.unitToggleLabel")}>
      <button type="button" aria-pressed={unit === "w"} onClick={() => onChange("w")}>
        {t("pro.unitW")}
      </button>
      <button type="button" aria-pressed={unit === "wkg"} onClick={() => onChange("wkg")}>
        {t("pro.unitWkg")}
      </button>
    </div>
  );
}

export function PowerCurveComparisonCard({
  peaks,
  sessionWindows,
  sessionPower,
  unit,
  weightKg,
  onUnitChange,
  locale,
  hideUnitToggle = false,
}: {
  peaks: PowerPeaks | null;
  sessionWindows?: number[];
  sessionPower?: Array<number | null>;
  unit: PowerUnit;
  weightKg: number | null;
  onUnitChange: (next: PowerUnit) => void;
  locale: string;
  hideUnitToggle?: boolean;
}) {
  const { t } = useTranslation();
  const baseWindows = peaks?.extended_windows_sec?.length
    ? peaks.extended_windows_sec
    : (peaks?.windows_sec ?? []);
  const baseWatts = peaks?.extended_power_watts?.length
    ? peaks.extended_power_watts
    : (peaks?.power_watts ?? []);

  const canConvert = unit === "w" || (weightKg !== null && weightKg > 0);
  const scaleValue = (watts: number | null | undefined): number | null => {
    if (watts === null || watts === undefined || !Number.isFinite(watts)) return null;
    if (unit === "wkg") {
      return weightKg && weightKg > 0 ? watts / weightKg : null;
    }
    return watts;
  };

  const sessionMap = new Map<number, number | null>();
  if (sessionWindows && sessionPower) {
    sessionWindows.forEach((w, idx) => {
      sessionMap.set(w, sessionPower[idx] ?? null);
    });
  }

  const series12w = baseWindows.flatMap((w, idx) => {
    const val = scaleValue(baseWatts[idx]);
    return val === null ? [] : [{ w, y: val }];
  });
  const seriesSession = baseWindows.flatMap((w) => {
    const val = scaleValue(sessionMap.get(w));
    return val === null ? [] : [{ w, y: val }];
  });

  const allY = [...series12w, ...seriesSession].map((p) => p.y);
  const minW = Math.max(1, baseWindows[0] ?? 1);
  const maxW = Math.max(minW + 1, baseWindows[baseWindows.length - 1] ?? 5400);
  const width = 420;
  const height = 160;
  const left = 40;
  const right = 404;
  const top = 14;
  const bottom = 132;
  const logMin = Math.log(minW);
  const logSpan = Math.max(0.1, Math.log(maxW) - logMin);
  const xOf = (sec: number) => left + ((Math.log(Math.max(1, sec)) - logMin) / logSpan) * (right - left);
  const yMax = allY.length ? Math.max(...allY) * 1.08 : 1;
  const yMin = allY.length ? Math.min(0, Math.min(...allY) * 0.9) : 0;
  const ySpan = Math.max(0.1, yMax - yMin);
  const yOf = (val: number) => bottom - ((val - yMin) / ySpan) * (bottom - top);
  const unitLabel = unit === "wkg" ? t("pro.unitWkg") : t("pro.unitW");
  const fmtVal = (val: number) =>
    unit === "wkg"
      ? (locale.startsWith("ru") ? val.toFixed(2).replace(".", ",") : val.toFixed(2))
      : String(Math.round(val));
  const tableWindows = [1, 5, 15, 60, 300, 1200, 3600, 5400].filter((w) => baseWindows.includes(w));
  const ticks = [1, 15, 60, 300, 1200, 3600, 5400].filter((w) => w >= minW && w <= maxW);

  return (
    <section
      className="analytics-card"
      data-panel="power-curve-comparison"
      aria-label={t("pro.powerCurveTitle")}
    >
      <div className="analytics-card-head">
        <div>
          <div className="analytics-eyebrow">{t("pro.powerCurveTitle")}</div>
          <div className="analytics-title analytics-title-sm">{t("pro.powerCurveSubtitle")}</div>
        </div>
        {!hideUnitToggle && <PowerUnitToggle unit={unit} onChange={onUnitChange} />}
      </div>
      {!canConvert ? (
        <p className="analytics-empty">{t("pro.wkgNeedsWeight")}</p>
      ) : series12w.length < 2 && seriesSession.length < 2 ? (
        <p className="analytics-empty">{t("pro.powerCurveNoData")}</p>
      ) : (
        <>
          <svg
            className="pro-ef-svg"
            viewBox={`0 0 ${width} ${height}`}
            role="img"
            aria-label={t("pro.powerCurveTitle")}
          >
            <g className="analytics-grid">
              <line x1={left} y1={top} x2={right} y2={top} />
              <line x1={left} y1={(top + bottom) / 2} x2={right} y2={(top + bottom) / 2} />
              <line className="baseline" x1={left} y1={bottom} x2={right} y2={bottom} />
            </g>
            <g className="analytics-axis">
              <text x={left - 5} y={top + 4}>{fmtVal(yMax)}</text>
              <text x={left - 5} y={(top + bottom) / 2 + 3}>{fmtVal((yMax + yMin) / 2)}</text>
              <text x={left - 5} y={bottom + 3}>{fmtVal(yMin)}</text>
            </g>
            <g className="analytics-x-labels">
              {ticks.map((sec) => (
                <text key={sec} x={xOf(sec).toFixed(1)} y={height - 8}>
                  {formatWindowShort(sec, t)}
                </text>
              ))}
            </g>
            {series12w.length >= 2 && (
              <polyline
                data-series="12w"
                fill="none"
                stroke="var(--eh-chart-accent)"
                strokeWidth="2.1"
                points={series12w.map((p) => `${xOf(p.w).toFixed(1)},${yOf(p.y).toFixed(1)}`).join(" ")}
              />
            )}
            {seriesSession.length >= 2 && (
              <polyline
                data-series="session"
                fill="none"
                stroke="var(--eh-chart-blue)"
                strokeWidth="1.8"
                strokeDasharray="4 3"
                points={seriesSession.map((p) => `${xOf(p.w).toFixed(1)},${yOf(p.y).toFixed(1)}`).join(" ")}
              />
            )}
          </svg>
          <div className="analytics-legend-row">
            <span><i className="line" aria-hidden="true" />{t("pro.powerCurve12w")} ({unitLabel})</span>
            {seriesSession.length >= 2 && (
              <span><i className="bar" aria-hidden="true" />{t("pro.powerCurveSession")}</span>
            )}
          </div>
          {tableWindows.length > 0 && (
            <table className="pro-power-table">
              <thead>
                <tr>
                  <th>{t("pro.duration")}</th>
                  <th>{t("pro.powerCurve12w")}</th>
                  {seriesSession.length > 0 && <th>{t("pro.powerCurveSession")}</th>}
                </tr>
              </thead>
              <tbody>
                {tableWindows.map((sec) => {
                  const idx = baseWindows.indexOf(sec);
                  const w12 = formatPowerValue(baseWatts[idx], unit, weightKg, locale);
                  const wSess = formatPowerValue(sessionMap.get(sec), unit, weightKg, locale);
                  return (
                    <tr key={sec}>
                      <td>{formatWindowShort(sec, t)}</td>
                      <td>{w12 ? `${w12} ${unitLabel}` : t("common.noData")}</td>
                      {seriesSession.length > 0 && (
                        <td>{wSess ? `${wSess} ${unitLabel}` : t("common.noData")}</td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  );
}

export function ZoneDistributionCard({
  sessionPowerZones,
  sessionHrZones,
  sessionHrBasis,
  weeklyZones,
  locale,
  defaultScope = "session",
  lockedScope,
}: {
  sessionPowerZones: number[] | null;
  sessionHrZones: number[] | null;
  sessionHrBasis: string | null;
  weeklyZones: WeeklyZonesSummary | null;
  locale: string;
  defaultScope?: "session" | "weeks";
  lockedScope?: "session" | "weeks";
}) {
  const { t } = useTranslation();
  const [internalScope, setInternalScope] = useState<"session" | "weeks">(defaultScope);
  const scope = lockedScope ?? internalScope;
  const noData = t("common.noData");
  const durUnits = { hour: t("unit.hour"), minute: t("unit.minute"), sec: t("unit.sec") };

  const powerRows = (secs: number[] | null) =>
    (secs ?? []).flatMap((seconds, idx) =>
      seconds > 0
        ? [{ label: `Z${idx + 1}`, seconds, color: POWER_ZONE_COLORS[`Z${idx + 1}`] ?? "var(--eh-ink-3)" }]
        : [],
    );
  const hrRows = (secs: number[] | null) =>
    (secs ?? []).flatMap((seconds, idx) =>
      seconds > 0
        ? [{ label: `Z${idx + 1}`, seconds, color: ZONE_COLORS[`Z${idx + 1}`] ?? "var(--eh-ink-3)" }]
        : [],
    );

  const activePower = scope === "session" ? powerRows(sessionPowerZones) : powerRows(weeklyZones?.power_zones_sec ?? null);
  const activeHr = scope === "session" ? hrRows(sessionHrZones) : hrRows(weeklyZones?.hr_zones_sec ?? null);
  const basisTag = sessionHrBasis === "lthr"
    ? t("pro.hrZonesBasisLthr")
    : sessionHrBasis === "max_hr"
      ? t("pro.hrZonesBasisMaxHr")
      : null;

  return (
    <section className="analytics-card" data-panel="power-hr-zones" aria-label={t("pro.powerZonesTitle")}>
      <div className="analytics-card-head">
        <div>
          <div className="analytics-eyebrow">{t("pro.powerZonesTitle")}</div>
          <div className="analytics-title analytics-title-sm">{t("pro.powerZonesSubtitle")}</div>
        </div>
        {!lockedScope && (
          <div className="pro-unit-toggle" role="group" aria-label={t("pro.powerZonesTitle")}>
            <button type="button" aria-pressed={scope === "session"} onClick={() => setInternalScope("session")}>
              {t("pro.zonesScopeSession")}
            </button>
            <button type="button" aria-pressed={scope === "weeks"} onClick={() => setInternalScope("weeks")}>
              {t("pro.zonesScopeWeeks")}
            </button>
          </div>
        )}
      </div>

      <div className="pro-zone-grid">
        <div>
          <div className="analytics-eyebrow">{t("pro.powerZonesLabel")}</div>
          {activePower.length > 0 ? (
            <>
              <ZoneBars rows={activePower} emptyLabel={noData} />
              <ul className="trend-key">
                {activePower.map((row) => (
                  <li key={row.label}>
                    <span style={{ borderColor: row.color }} />
                    {row.label} · {journalDuration(row.seconds, durUnits)}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="analytics-empty">
              {scope === "session" ? t("pro.powerZonesEmpty") : t("pro.weeklyZonesEmpty")}
            </p>
          )}
        </div>

        <div>
          <div className="analytics-eyebrow">
            {t("pro.hrZonesLabel")}
            {scope === "session" && basisTag ? ` (${basisTag})` : ""}
          </div>
          {activeHr.length > 0 ? (
            <>
              <ZoneBars rows={activeHr} emptyLabel={noData} />
              <ul className="trend-key">
                {activeHr.map((row) => (
                  <li key={row.label}>
                    <span style={{ borderColor: row.color }} />
                    {row.label} · {journalDuration(row.seconds, durUnits)}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="analytics-empty">
              {scope === "session" ? t("pro.hrZonesEmpty") : t("pro.weeklyZonesEmpty")}
            </p>
          )}
        </div>

        {scope === "weeks" && (weeklyZones?.weeks?.length ?? 0) > 0 && (
          <div className="pro-zone-grid">
            {(weeklyZones?.weeks ?? []).slice(-6).map((wk) => {
              const pRows = powerRows(wk.power_zones_sec);
              const hRows = hrRows(wk.hr_zones_sec);
              const display = pRows.length > 0 ? pRows : hRows;
              return (
                <div key={wk.week_start} className="pro-zone-week-row">
                  <span>{journalDate(wk.week_start, locale)}</span>
                  <ZoneBars rows={display} emptyLabel={noData} />
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

const VERDICT_KEYS: Record<EfTrendSummary["verdict"], string> = {
  rising: "pro.efVerdictRising",
  flat: "pro.efVerdictFlat",
  falling: "pro.efVerdictFalling",
  insufficient_data: "pro.efVerdictInsufficient",
};

export function EfTrendCard({
  trend,
  locale,
}: {
  trend: EfTrendSummary | null;
  locale: string;
}) {
  const { t } = useTranslation();
  const fmt = (value: number | null) =>
    value === null ? t("common.noData") : (locale.startsWith("ru") ? value.toFixed(2).replace(".", ",") : value.toFixed(2));

  const points = trend?.points ?? [];
  const width = 420;
  const height = 145;
  const left = 38;
  const right = 406;
  const top = 14;
  const bottom = 122;
  const efValues = [
    ...points.map((p) => p.ef),
    ...(trend?.band_low !== null && trend?.band_low !== undefined ? [trend.band_low] : []),
    ...(trend?.band_high !== null && trend?.band_high !== undefined ? [trend.band_high] : []),
  ];
  const minY = efValues.length ? Math.min(...efValues) * 0.94 : 0;
  const maxY = efValues.length ? Math.max(...efValues) * 1.06 : 2;
  const spanY = Math.max(0.05, maxY - minY);
  const yOf = (val: number) => bottom - ((val - minY) / spanY) * (bottom - top);
  const xOf = (idx: number) =>
    points.length <= 1 ? (left + right) / 2 : left + (idx / (points.length - 1)) * (right - left);

  const verdict = trend?.verdict ?? "insufficient_data";
  const verdictClass =
    verdict === "rising"
      ? "pro-verdict-pill pro-verdict-rising"
      : verdict === "falling"
        ? "pro-verdict-pill pro-verdict-falling"
        : "pro-verdict-pill";

  return (
    <section className="analytics-card" data-panel="ef-trend" aria-label={t("pro.efTitle")}>
      <div className="analytics-card-head">
        <div>
          <div className="analytics-eyebrow">{t("pro.efTitle")}</div>
          <div className="analytics-title analytics-title-sm">{t("pro.efSubtitle")}</div>
        </div>
        <div style={{ display: "flex", gap: ".35rem", alignItems: "center", flexWrap: "wrap" }}>
          <span className="pro-estimate-badge">{t("pro.estimateBadge")}</span>
          <span className={verdictClass}>{t(VERDICT_KEYS[verdict])}</span>
        </div>
      </div>

      {points.length === 0 ? (
        <p className="analytics-empty">{t("pro.efNoData")}</p>
      ) : (
        <>
          <div className="pro-kpi-strip">
            <div className="pro-kpi-cell">
              <span>{t("pro.efWindow4w")}</span>
              <strong>{fmt(trend?.window_4w_median ?? null)}</strong>
            </div>
            <div className="pro-kpi-cell">
              <span>{t("pro.efWindow12w")}</span>
              <strong>{fmt(trend?.window_12w_median ?? null)}</strong>
            </div>
            <div className="pro-kpi-cell">
              <span>{t("pro.efDelta")}</span>
              <strong>
                {trend?.delta_pct === null || trend?.delta_pct === undefined
                  ? t("common.noData")
                  : `${trend.delta_pct > 0 ? "+" : ""}${trend.delta_pct.toFixed(1)}%`}
              </strong>
            </div>
            <div className="pro-kpi-cell">
              <span>{t("pro.efBandLabel")}</span>
              <strong>
                {trend?.band_low !== null && trend?.band_high !== null && trend
                  ? `${fmt(trend.band_low)}–${fmt(trend.band_high)}`
                  : t("common.noData")}
              </strong>
            </div>
          </div>

          <svg className="pro-ef-svg" viewBox={`0 0 ${width} ${height}`} role="img" aria-label={t("pro.efTitle")}>
            <g className="analytics-grid">
              <line x1={left} y1={top} x2={right} y2={top} />
              <line className="baseline" x1={left} y1={bottom} x2={right} y2={bottom} />
            </g>
            {trend?.band_low !== null && trend?.band_high !== null && trend && (
              <rect
                className="pro-ef-band"
                x={left}
                y={yOf(trend.band_high)}
                width={right - left}
                height={Math.max(2, yOf(trend.band_low) - yOf(trend.band_high))}
              />
            )}
            {trend?.window_12w_median !== null && trend?.window_12w_median !== undefined && (
              <line
                className="pro-ef-median"
                x1={left}
                y1={yOf(trend.window_12w_median)}
                x2={right}
                y2={yOf(trend.window_12w_median)}
              />
            )}
            {points.map((pt, idx) => (
              <circle
                key={pt.activity_id}
                className="pro-ef-dot"
                cx={xOf(idx).toFixed(1)}
                cy={yOf(pt.ef).toFixed(1)}
                r="3.6"
              >
                <title>{`${journalDate(pt.date, locale)}: EF ${fmt(pt.ef)}`}</title>
              </circle>
            ))}
            <g className="analytics-axis">
              <text x={left - 5} y={top + 4}>{fmt(maxY)}</text>
              <text x={left - 5} y={bottom + 3}>{fmt(minY)}</text>
            </g>
          </svg>
        </>
      )}

      <details className="journal-fold pro-load-details">
        <summary>{t("pro.assumptionsTitle")}</summary>
        <p className="analytics-note">{t("pro.efAssumptions")}</p>
      </details>
    </section>
  );
}

export function FtpTteCard({
  summary,
  unit,
  weightKg,
  locale,
  today,
  readOnly,
  onConfirmed,
}: {
  summary: FtpTteSummary | null;
  unit: PowerUnit;
  weightKg: number | null;
  locale: string;
  today: string;
  readOnly: boolean;
  onConfirmed: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [ftpInput, setFtpInput] = useState("");
  const [tteMinInput, setTteMinInput] = useState("");
  const [weightInput, setWeightInput] = useState("");
  const [effectiveFrom, setEffectiveFrom] = useState(today);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    const suggestedFtp = summary?.estimated_ftp_watts ?? summary?.confirmed_ftp_watts;
    if (suggestedFtp !== null && suggestedFtp !== undefined && !ftpInput) {
      setFtpInput(String(Math.round(suggestedFtp)));
    }
    const suggestedTte = summary?.estimated_tte_sec ?? summary?.confirmed_tte_sec;
    if (suggestedTte !== null && suggestedTte !== undefined && !tteMinInput) {
      setTteMinInput(String(Math.round(suggestedTte / 60)));
    }
    const currentWeight = summary?.weight_kg ?? weightKg;
    if (currentWeight !== null && currentWeight !== undefined && !weightInput) {
      setWeightInput(String(currentWeight));
    }
  }, [summary, weightKg, ftpInput, tteMinInput, weightInput]);

  const unitLabel = unit === "wkg" ? t("pro.unitWkg") : t("pro.unitW");
  const fmtPower = (watts: number | null | undefined) => {
    const formatted = formatPowerValue(watts, unit, weightKg, locale);
    return formatted ? `${formatted} ${unitLabel}` : t("common.noData");
  };
  const fmtTte = (sec: number | null | undefined) =>
    sec === null || sec === undefined ? t("common.noData") : `${Math.round(sec / 60)} ${t("unit.minute")}`;

  function basisText(): string {
    if (!summary) return t("pro.ftpBasisNone");
    const peak = summary.basis_peak_watts !== null ? Math.round(summary.basis_peak_watts) : null;
    let base = t("pro.ftpBasisNone");
    if (summary.basis === "peak20m" && peak !== null) base = t("pro.ftpBasisPeak20m", { watts: peak });
    else if (summary.basis === "peak60m" && peak !== null) base = t("pro.ftpBasisPeak60m", { watts: peak });
    else if (summary.basis === "cp_model" && peak !== null) base = t("pro.ftpBasisCpModel", { watts: peak });
    else if (summary.basis === "manual_only") base = t("pro.ftpBasisManual");
    if (summary.basis_activity_name || summary.basis_activity_date) {
      const extra = [
        summary.basis_activity_name,
        summary.basis_activity_date ? journalDate(summary.basis_activity_date, locale) : null,
      ].filter(Boolean).join(" · ");
      return `${base} — ${extra}`;
    }
    return base;
  }

  async function handleConfirm(event: FormEvent) {
    event.preventDefault();
    const ftpVal = Number(ftpInput);
    const tteMin = tteMinInput.trim() ? Number(tteMinInput) : null;
    const weightVal = weightInput.trim() ? Number(weightInput) : null;
    if (!Number.isFinite(ftpVal) || ftpVal <= 0) return;
    setSaving(true);
    setStatus(null);
    try {
      const matchesEstimate =
        summary?.estimated_ftp_watts !== null &&
        summary?.estimated_ftp_watts !== undefined &&
        Math.abs(summary.estimated_ftp_watts - ftpVal) <= 1;
      await apiRequest("/thresholds", {
        method: "POST",
        body: {
          metric: "ftp_watts",
          value: ftpVal,
          effective_from: effectiveFrom,
          source: matchesEstimate ? "confirmed_estimate" : "manual",
          basis: basisText().slice(0, 200),
          upsert: true,
        },
      });
      if (tteMin !== null && Number.isFinite(tteMin) && tteMin > 0) {
        await apiRequest("/thresholds", {
          method: "POST",
          body: {
            metric: "tte_sec",
            value: Math.round(tteMin * 60),
            effective_from: effectiveFrom,
            source: "manual",
            upsert: true,
          },
        });
      }
      if (weightVal !== null && Number.isFinite(weightVal) && weightVal > 0) {
        await apiRequest("/thresholds", {
          method: "POST",
          body: {
            metric: "weight_kg",
            value: weightVal,
            effective_from: effectiveFrom,
            source: "manual",
            recalculate_future: false,
            upsert: true,
          },
        });
      }
      await onConfirmed();
      setStatus(t("pro.ftpConfirmedSaved"));
    } catch {
      setStatus(t("common.error"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="analytics-card" data-panel="ftp-tte" aria-label={t("pro.ftpCardTitle")}>
      <div className="analytics-card-head">
        <div>
          <div className="analytics-eyebrow">{t("pro.ftpCardTitle")}</div>
          <div className="analytics-title analytics-title-sm">{t("pro.ftpCardSubtitle")}</div>
        </div>
        <span className="pro-estimate-badge">{t("pro.estimateBadge")}</span>
      </div>

      <div className="pro-kpi-strip">
        <div className="pro-kpi-cell">
          <span>{t("pro.ftpConfirmed")}</span>
          <strong>{fmtPower(summary?.confirmed_ftp_watts)}</strong>
        </div>
        <div className="pro-kpi-cell">
          <span>{t("pro.ftpEstimated")}</span>
          <strong>{fmtPower(summary?.estimated_ftp_watts)}</strong>
        </div>
        <div className="pro-kpi-cell">
          <span>{t("pro.tteConfirmed")}</span>
          <strong>{fmtTte(summary?.confirmed_tte_sec)}</strong>
        </div>
        <div className="pro-kpi-cell">
          <span>{t("pro.tteEstimated")}</span>
          <strong>{fmtTte(summary?.estimated_tte_sec)}</strong>
        </div>
      </div>

      <p className="analytics-note">
        <strong>{t("pro.ftpBasisLabel")}:</strong> {basisText()}
      </p>

      <div style={{ marginTop: ".55rem" }}>
        <div className="analytics-eyebrow">{t("pro.ftpHistoryTitle")}</div>
        {(summary?.ftp_history?.length ?? 0) > 0 ? (
          <ul className="pro-history-list">
            {(summary?.ftp_history ?? []).map((row) => (
              <li key={row.id}>
                <span>{journalDate(row.effective_from, locale)}</span>
                <strong>{fmtPower(row.value)}</strong>
              </li>
            ))}
          </ul>
        ) : (
          <p className="analytics-empty">{t("pro.ftpHistoryEmpty")}</p>
        )}
      </div>

      {!readOnly && (
        <form className="pro-confirm-form" onSubmit={(e) => void handleConfirm(e)}>
          <label>
            {t("pro.ftpInputLabel")}
            <input
              type="number"
              min="50"
              max="600"
              step="1"
              className={INPUT}
              value={ftpInput}
              onChange={(e) => setFtpInput(e.target.value)}
              required
            />
          </label>
          <label>
            {t("pro.tteInputLabel")}
            <input
              type="number"
              min="10"
              max="120"
              step="1"
              className={INPUT}
              value={tteMinInput}
              onChange={(e) => setTteMinInput(e.target.value)}
            />
          </label>
          <label>
            {t("pro.weightInputLabel")}
            <input
              type="number"
              min="30"
              max="200"
              step="0.1"
              className={INPUT}
              value={weightInput}
              onChange={(e) => setWeightInput(e.target.value)}
            />
          </label>
          <label>
            {t("pro.effectiveFromLabel")}
            <input
              type="date"
              className={INPUT}
              value={effectiveFrom}
              onChange={(e) => setEffectiveFrom(e.target.value)}
              required
            />
          </label>
          <button type="submit" className="eh-btn-primary rounded-xl px-3 py-2 text-xs font-semibold" disabled={saving}>
            {saving ? t("pro.ftpConfirming") : t("pro.ftpConfirmBtn")}
          </button>
        </form>
      )}
      {status && <p className={MUTED} role="status">{status}</p>}

      <details className="journal-fold pro-load-details">
        <summary>{t("pro.assumptionsTitle")}</summary>
        <p className="analytics-note">{t("pro.ftpAssumptions")}</p>
      </details>
    </section>
  );
}
