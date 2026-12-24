/**
 * Lightweight SVG charts. No chart library: the Pro tab stays offline-friendly
 * and the first screen never mounts one of these frames.
 */

import type { ReactNode } from "react";

export type Point = { x: number; y: number };
export type Series = { label: string; color: string; points: Point[]; dashed?: boolean };

const WIDTH = 320;
const HEIGHT = 132;
const PAD = 8;

function scale(values: number[], size: number, invert = false): (value: number) => number {
  const min = values.reduce((a, b) => Math.min(a, b), Infinity);
  const max = values.reduce((a, b) => Math.max(a, b), -Infinity);
  const span = max - min || 1;
  return (value: number) => {
    const ratio = (value - min) / span;
    return PAD + (invert ? 1 - ratio : ratio) * (size - PAD * 2);
  };
}

export function ChartFrame({
  id,
  title,
  note,
  children,
}: {
  id: string;
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <figure
      data-chart={id}
      aria-label={title}
      className="rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-bg)] p-4"
    >
      <figcaption className="text-lg font-semibold tracking-tight">{title}</figcaption>
      {children}
      {note ? <p className="mt-2 text-sm text-[var(--eh-ink-2)]">{note}</p> : null}
    </figure>
  );
}

export function MultiLineChart({
  series,
  emptyLabel,
  formatY,
  invertY = true,
}: {
  series: Series[];
  emptyLabel: string;
  formatY?: (value: number) => string;
  invertY?: boolean;
}) {
  const all = series.flatMap((item) => item.points.map((point) => point.y));
  if (all.length < 2) {
    return (
      <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" className="mt-3 h-32 w-full">
        <Grid />
        <text x={WIDTH / 2} y={HEIGHT / 2} textAnchor="middle" fill="var(--eh-ink-3)" fontSize="11">
          {emptyLabel}
        </text>
      </svg>
    );
  }
  const xValues = series.flatMap((item) => item.points.map((point) => point.x));
  const x = scale(xValues, WIDTH);
  const y = scale(all, HEIGHT, invertY);
  return (
    <svg viewBox={`0 -14 ${WIDTH} ${HEIGHT + 28}`} role="img" className="mt-2 w-full max-h-60">
      <Grid />
      {series.map((item) => {
        const points = item.points
          .map((point) => `${x(point.x).toFixed(1)},${y(point.y).toFixed(1)}`)
          .join(" ");
        return (
          <polyline
            key={item.label}
            points={points}
            fill="none"
            stroke={item.color}
            strokeWidth="1.6"
            strokeDasharray={item.dashed ? "4 3" : undefined}
          />
        );
      })}
      <text x={PAD} y={-1} fill="var(--eh-ink-2)" fontSize="10">
        {formatY ? formatY(invertY ? Math.max(...all) : Math.min(...all)) : Math.max(...all).toFixed(0)}
      </text>
      <text x={PAD} y={HEIGHT + 10} fill="var(--eh-ink-2)" fontSize="10">
        {formatY ? formatY(invertY ? Math.min(...all) : Math.max(...all)) : Math.min(...all).toFixed(0)}
      </text>
    </svg>
  );
}

export function ZoneBars({
  rows,
  emptyLabel,
}: {
  rows: Array<{ label: string; seconds: number; color: string }>;
  emptyLabel: string;
}) {
  const total = rows.reduce((sum, row) => sum + row.seconds, 0);
  if (total <= 0) {
    return <p className="mt-3 text-xs text-[var(--eh-ink-3)]">{emptyLabel}</p>;
  }
  let cursor = PAD;
  return (
    <svg viewBox={`0 0 ${WIDTH} 40`} role="img" className="mt-3 h-10 w-full">
      {rows.map((row) => {
        const width = Math.max(0, (row.seconds / total) * (WIDTH - PAD * 2));
        const element = (
          <rect
            key={row.label}
            x={cursor}
            y={6}
            width={width}
            height={16}
            fill={row.color}
            rx={2}
          >
            <title>{`${row.label}: ${Math.round((row.seconds / total) * 100)}%`}</title>
          </rect>
        );
        cursor += width;
        return element;
      })}
    </svg>
  );
}

export function RouteMap({
  points,
  emptyLabel,
}: {
  points: Array<{ lat: number | null; lon: number | null; timestamp_offset_sec: number | null }>;
  emptyLabel: string;
}) {
  const located = points.flatMap(p => p.lat === null || p.lon === null ? [] : [{ lat: p.lat, lon: p.lon }]);
  if (!located.length) return <p className="mt-3 text-xs text-[var(--eh-ink-3)]">{emptyLabel}</p>;
  const lat = scale(located.map(p => p.lat), HEIGHT, true);
  const lon = scale(located.map(p => p.lon), WIDTH);
  const runs: string[][] = [];
  let previous: number | null = null;
  for (const p of points) {
    if (p.lat === null || p.lon === null) { previous = null; continue; }
    if (previous === null || p.timestamp_offset_sec !== previous + 1) runs.push([]);
    runs[runs.length-1].push(`${lon(p.lon).toFixed(1)},${lat(p.lat).toFixed(1)}`);
    previous = p.timestamp_offset_sec;
  }
  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" className="mt-3 h-32 w-full">
      <Grid />
      {runs.map((run,i) => run.length > 1
        ? <polyline key={i} points={run.join(" ")} fill="none" stroke="var(--eh-ink)" strokeWidth="1.4" />
        : <circle key={i} cx={run[0].split(",")[0]} cy={run[0].split(",")[1]} r="1.3" fill="var(--eh-ink)" />)}
    </svg>
  );
}

function Grid() {
  return (
    <g stroke="var(--eh-border)" strokeWidth="1">
      <line x1={PAD} y1={PAD} x2={PAD} y2={HEIGHT - PAD} />
      <line x1={PAD} y1={HEIGHT - PAD} x2={WIDTH - PAD} y2={HEIGHT - PAD} />
    </g>
  );
}
