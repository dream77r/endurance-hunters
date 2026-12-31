export const BRAND_MARK_BARS = [
  { x: 10, y: 34, width: 11, height: 21, rx: 5.5 },
  { x: 26.5, y: 22, width: 11, height: 33, rx: 5.5 },
  { x: 43, y: 26, width: 11, height: 29, rx: 5.5 },
] as const;

export const BRAND_MARK_DOT = { cx: 48.5, cy: 14, r: 5.8 } as const;

interface BrandMarkProps {
  className?: string;
}

/**
 * Endurance Hunters brand emblem (#44): three rounded cadence bars
 * (base / build / peak & swim / bike / run) topped by a salmon goal dot.
 * Uses CSS tokens so it adapts cleanly to light and dark themes.
 */
export function BrandMark({ className }: BrandMarkProps) {
  return (
    <svg
      viewBox="8 6 48 52"
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="none"
    >
      {BRAND_MARK_BARS.map((bar) => (
        <rect
          key={bar.x}
          x={bar.x}
          y={bar.y}
          width={bar.width}
          height={bar.height}
          rx={bar.rx}
          fill="currentColor"
        />
      ))}
      <circle
        cx={BRAND_MARK_DOT.cx}
        cy={BRAND_MARK_DOT.cy}
        r={BRAND_MARK_DOT.r}
        fill="var(--eh-salmon)"
      />
    </svg>
  );
}

function fillPill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  r: number,
): void {
  const cx = x + width / 2;
  ctx.beginPath();
  ctx.arc(cx, y + r, r, Math.PI, 0, false);
  ctx.lineTo(x + width, y + height - r);
  ctx.arc(cx, y + height - r, r, 0, Math.PI, false);
  ctx.closePath();
  ctx.fill();
}

/**
 * Draws the Endurance Hunters brand mark on a Canvas2D context using the exact
 * same three-bar + goal-dot geometry as BrandMark.
 */
export function drawBrandMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  barColor: string,
  dotColor: string,
): void {
  const scale = size / 52;
  ctx.save();
  ctx.translate(x - 8 * scale, y - 6 * scale);
  ctx.scale(scale, scale);

  ctx.fillStyle = barColor;
  for (const bar of BRAND_MARK_BARS) {
    fillPill(ctx, bar.x, bar.y, bar.width, bar.height, bar.rx);
  }

  ctx.beginPath();
  ctx.arc(BRAND_MARK_DOT.cx, BRAND_MARK_DOT.cy, BRAND_MARK_DOT.r, 0, Math.PI * 2);
  ctx.fillStyle = dotColor;
  ctx.fill();

  ctx.restore();
}
