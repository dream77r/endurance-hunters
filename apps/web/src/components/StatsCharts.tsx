import { useId, useState } from "react";

export type RecoveryChartPoint = {
  value: number | null;
  label: string;
  axis: string;
};

type XY = { x: number; y: number };

function smoothPath(points: XY[]): string {
  if (!points.length) return "";
  let path = `M${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let index = 1; index < points.length; index += 1) {
    const [prevX, prevY] = [points[index - 1].x, points[index - 1].y];
    const [nextX, nextY] = [points[index].x, points[index].y];
    const midX = (prevX + nextX) / 2;
    path += ` C${midX.toFixed(1)} ${prevY.toFixed(1)} ${midX.toFixed(1)} ${nextY.toFixed(1)} ${nextX.toFixed(1)} ${nextY.toFixed(1)}`;
  }
  return path;
}

function plotPoints(
  values: Array<{ index: number; value: number }>,
  width: number,
  height: number,
  count: number,
  padX: number,
  padTop: number,
  padBottom: number,
): { points: XY[]; min: number; max: number } {
  const min = Math.min(...values.map((item) => item.value));
  const max = Math.max(...values.map((item) => item.value));
  const span = max - min || 1;
  const usableW = width - padX * 2;
  const usableH = height - padTop - padBottom;
  return {
    min,
    max,
    points: values.map(({ index, value }) => ({
      x: count <= 1 ? padX + usableW / 2 : padX + (index / Math.max(1, count - 1)) * usableW,
      y: padTop + (1 - (value - min) / span) * usableH,
    })),
  };
}

/** Small inline sparkline for a recovery metric; no fake curve for missing days. */
export function Sparkline({
  points,
  color,
  label,
}: {
  points: Array<number | null>;
  color: string;
  label: string;
}) {
  const uid = useId().replace(/:/g, "");
  const values = points.flatMap((value, index) =>
    value == null || !Number.isFinite(value) ? [] : [{ index, value }],
  );
  if (values.length < 2) return null;
  const W = 120;
  const H = 38;
  const count = points.length;
  const { points: xy } = plotPoints(values, W, H, count, 6, 7, 7);
  const path = smoothPath(xy);
  const first = xy[0];
  const last = xy[xy.length - 1];
  return (
    <svg
      className="stats-spark"
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      <defs>
        <linearGradient id={`spark-${uid}`} x2="0" y2="1">
          <stop stopColor={color} stopOpacity=".22" />
          <stop offset="1" stopColor={color} stopOpacity=".02" />
        </linearGradient>
      </defs>
      <path
        d={`${path} L${last.x.toFixed(1)} ${H} L${first.x.toFixed(1)} ${H} Z`}
        fill={`url(#spark-${uid})`}
      />
      <path
        d={path}
        fill="none"
        stroke={color}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** Smooth daily recovery chart with real labels for measured days and gaps left empty. */
export function RecoveryDailyChart({
  points,
  color,
  formatLabel,
  ariaLabel,
  emptyLabel,
}: {
  points: RecoveryChartPoint[];
  color: string;
  formatLabel: (value: number) => string;
  ariaLabel: string;
  emptyLabel: string;
}) {
  const uid = useId().replace(/:/g, "");
  const values = points.flatMap((point, index) =>
    point.value == null || !Number.isFinite(point.value) ? [] : [{ index, value: point.value }],
  );
  if (!values.length) {
    return <p className="stats-chart-empty">{emptyLabel}</p>;
  }
  const W = 490;
  const H = 128;
  const padX = 26;
  const padTop = 30;
  const padBottom = 14;
  const count = points.length;
  const { points: xy } = plotPoints(values, W, H, count, padX, padTop, padBottom);
  const path = xy.length > 1 ? smoothPath(xy) : "";
  const first = xy[0];
  const last = xy[xy.length - 1];
  const grid = [0.18, 0.5, 0.82].map((ratio) => padTop + ratio * (H - padTop - padBottom));
  const labelEvery = count <= 10 ? 1 : Math.ceil(count / 7);
  const peakIndex = values.reduce((best, item, idx) => (item.value > values[best].value ? idx : best), 0);
  const axisEvery = count <= 10 ? 1 : Math.max(1, Math.ceil(count / 5));

  return (
    <div className="stats-daily-chart">
      <div className="stats-daily-plot">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={ariaLabel}>
          <defs>
            <linearGradient id={`daily-${uid}`} x2="0" y2="1">
              <stop stopColor={color} stopOpacity=".24" />
              <stop offset="1" stopColor={color} stopOpacity=".02" />
            </linearGradient>
          </defs>
          {grid.map((y) => (
            <path key={y} d={`M0 ${y}H${W}`} stroke="var(--eh-border)" strokeDasharray="4 4" />
          ))}
          {xy.length > 1 && (
            <>
              <path
                d={`${path} L${last.x.toFixed(1)} ${H} L${first.x.toFixed(1)} ${H} Z`}
                fill={`url(#daily-${uid})`}
              />
              <path
                d={path}
                fill="none"
                stroke={color}
                strokeWidth="2.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            </>
          )}
          {xy.map((point, index) => (
            <circle
              key={index}
              cx={point.x}
              cy={point.y}
              r="4.2"
              fill={color}
              stroke="var(--eh-bg)"
              strokeWidth="2"
            />
          ))}
        </svg>
        <div className="stats-daily-labels" aria-hidden="true">
          {values.map((item, index) => {
            const point = xy[index];
            const show = index === values.length - 1
              || index === peakIndex
              || (index % labelEvery === 0 && index !== peakIndex);
            if (!show) return null;
            return (
              <b
                key={item.index}
                style={{
                  left: `${(point.x / W) * 100}%`,
                  top: `${(point.y / H) * 100}%`,
                }}
              >
                {formatLabel(item.value)}
              </b>
            );
          })}
        </div>
      </div>
      <div className="stats-chart-axis" aria-hidden="true">
        {points.map((point, index) => (
          <span key={index}>
            {index % axisEvery === 0 || index === points.length - 1 ? point.axis : ""}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Heart-rate trace from recorded samples. Missing samples stay a clear empty state. */
export function SessionHrChart({
  series,
  durationSec,
  color,
  ariaLabel,
  emptyLabel,
  formatTime,
}: {
  series: Array<{ t: number; bpm: number }>;
  durationSec: number;
  color: string;
  ariaLabel: string;
  emptyLabel: string;
  formatTime: (seconds: number) => string;
}) {
  const uid = useId().replace(/:/g, "");
  const [active, setActive] = useState<number | null>(null);
  const points = series.filter(
    (point) => Number.isFinite(point.t) && Number.isFinite(point.bpm),
  );
  if (points.length < 2) {
    return <p className="stats-chart-empty">{emptyLabel}</p>;
  }
  const W = 520;
  const H = 132;
  const padX = 8;
  const padTop = 10;
  const padBottom = 10;
  const lastT = Math.max(durationSec, points[points.length - 1].t, 1);
  const minBpm = Math.min(...points.map((point) => point.bpm));
  const maxBpm = Math.max(...points.map((point) => point.bpm));
  const span = maxBpm - minBpm || 1;
  const xAt = (t: number) => padX + (Math.min(t, lastT) / lastT) * (W - padX * 2);
  const yAt = (bpm: number) => padTop + (1 - (bpm - minBpm) / span) * (H - padTop - padBottom);
  const xy = points.map((point) => ({ x: xAt(point.t), y: yAt(point.bpm) }));
  const path = smoothPath(xy);
  const first = xy[0];
  const last = xy[xy.length - 1];
  const activeIndex = active != null && active >= 0 && active < points.length ? active : null;
  const activePoint = activeIndex != null ? points[activeIndex] : null;
  const activeXy = activeIndex != null ? xy[activeIndex] : null;
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  function pick(clientX: number, element: SVGSVGElement) {
    const rect = element.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const targetT = ratio * lastT;
    let best = 0;
    let bestDelta = Infinity;
    points.forEach((point, index) => {
      const delta = Math.abs(point.t - targetT);
      if (delta < bestDelta) {
        bestDelta = delta;
        best = index;
      }
    });
    setActive(best);
  }

  return (
    <div className="stats-hr-chart">
      <div className="stats-hr-head">
        <small>{formatTime(0)}</small>
        <output>
          {activePoint ? `${formatTime(activePoint.t)} · ${Math.round(activePoint.bpm)}` : ""}
        </output>
        <small>{formatTime(lastT)}</small>
      </div>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={ariaLabel}
        tabIndex={0}
        onPointerMove={(event) => pick(event.clientX, event.currentTarget)}
        onPointerLeave={() => setActive(null)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
          event.preventDefault();
          const step = event.key === "ArrowRight" ? 1 : -1;
          setActive((current) => {
            const start = current == null ? 0 : current;
            return Math.max(0, Math.min(points.length - 1, start + step));
          });
        }}
      >
        <defs>
          <linearGradient id={`hr-${uid}`} x2="0" y2="1">
            <stop stopColor={color} stopOpacity=".24" />
            <stop offset="1" stopColor={color} stopOpacity=".02" />
          </linearGradient>
        </defs>
        {[0.25, 0.55, 0.85].map((ratio) => (
          <path
            key={ratio}
            d={`M0 ${padTop + ratio * (H - padTop - padBottom)}H${W}`}
            stroke="var(--eh-border)"
            strokeDasharray="4 4"
          />
        ))}
        <path
          d={`${path} L${last.x.toFixed(1)} ${H} L${first.x.toFixed(1)} ${H} Z`}
          fill={`url(#hr-${uid})`}
        />
        <path
          d={path}
          fill="none"
          stroke={color}
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        {activeXy && (
          <>
            <path
              d={`M${activeXy.x.toFixed(1)} 0V${H}`}
              stroke="var(--eh-ink-2)"
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
            <circle
              cx={activeXy.x}
              cy={activeXy.y}
              r="5"
              fill={color}
              stroke="var(--eh-bg)"
              strokeWidth="2"
            />
          </>
        )}
      </svg>
      <div className="stats-chart-axis" aria-hidden="true">
        {ticks.map((ratio) => (
          <span key={ratio}>{formatTime(Math.round(ratio * lastT))}</span>
        ))}
      </div>
    </div>
  );
}
