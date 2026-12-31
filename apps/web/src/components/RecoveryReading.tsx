import { useTranslation } from "react-i18next";

import type { StateWindow } from "../api";

type PersonalRange = NonNullable<StateWindow["personal_ranges"]>[string];

function RangeScale({ low, high, today, description }: {
  low: number; high: number; today: number; description: string;
}) {
  const start = Math.min(today, low);
  const end = Math.max(today, high);
  // Keep a margin for the dot at either end, including a flat range.
  const position = (value: number) => start === end ? 50 : 5 + 90 * (value - start) / (end - start);
  return <div role="img" aria-label={description} className="relative my-2.5 h-1.5 rounded-full bg-[var(--eh-subtle)]">
    <span className="absolute h-full min-w-px rounded-full bg-[var(--eh-blush-border)]"
      style={{ left: position(low) + "%", width: (position(high) - position(low)) + "%" }} />
    <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--eh-bg)] bg-[var(--eh-salmon)] ring-1 ring-[var(--eh-salmon)]"
      style={{ left: position(today) + "%" }} />
  </div>;
}

function InlineRangeBar({ low, high, today, warn }: {
  low: number; high: number; today: number; warn: boolean;
}) {
  const start = Math.min(today, low);
  const end = Math.max(today, high);
  const position = (value: number) => start === end ? 50 : 8 + 84 * (value - start) / (end - start);
  return (
    <span aria-hidden="true" className="today-metric-spark">
      <span
        className="today-metric-spark-norm"
        style={{ left: position(low) + "%", width: Math.max(4, position(high) - position(low)) + "%" }}
      />
      <span
        className={warn ? "today-metric-spark-dot is-warn" : "today-metric-spark-dot"}
        style={{ left: position(today) + "%" }}
      />
    </span>
  );
}

export function RecoveryReading({ label, value, display, range, formatBound, minDays, variant = "tile" }: {
  label: string; value: number; display: string; range?: PersonalRange;
  formatBound: (value: number) => string; minDays?: number; variant?: "tile" | "row";
}) {
  const { t } = useTranslation();
  const low = range?.low;
  const high = range?.high;
  const ready = low != null && high != null;
  const above = ready && value > high;
  const below = ready && value < low;
  const lower = ready ? formatBound(low) : "";
  const upper = ready ? formatBound(high) : "";
  const typical = t("morning.rangeValue", { value: lower === upper ? lower : lower + "–" + upper });

  if (variant === "row") {
    const heading = <>
      <span className="min-w-0 text-sm font-medium leading-snug text-[var(--eh-ink)]">{label}</span>
      <span className="text-right text-base font-semibold leading-tight tabular-nums text-[var(--eh-ink)]">{display}</span>
    </>;
    const columns = "grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3";
    if (!range) return <li className={columns + " py-2.5"}>{heading}</li>;
    return <li>
      <details className="group/reading">
        <summary className={columns + " min-h-11 cursor-pointer list-none gap-y-1 rounded py-2.5 focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden"}>
          {heading}
          {(above || below) && <span className="w-fit rounded-md bg-[var(--eh-warn-soft)] px-1.5 py-0.5 text-xs font-medium text-[var(--eh-warn)]">
            <span aria-hidden="true">{above ? "↑ " : "↓ "}</span>
            <span>{t(above ? "morning.rangeAbove" : "morning.rangeBelow")}</span>
          </span>}
          <span className={(above || below ? "" : "col-span-2 ") + "text-right text-xs text-[var(--eh-ink-2)]"}>
            <span>{ready ? typical : t("morning.rangeForming")}</span>
            <span aria-hidden="true" className="ml-1 inline-block transition-transform group-open/reading:rotate-90">›</span>
          </span>
        </summary>
        <div className="pb-2.5 text-xs text-[var(--eh-ink-2)]">
          {ready ? <>
            <RangeScale low={low} high={high} today={value} description={label + " · " + display + " · " + typical} />
            <p>{t("morning.rangeLegend")}</p>
          </> : <p>{t("morning.rangePending", { days: range.samples, min: minDays })}</p>}
        </div>
      </details>
    </li>;
  }

  const badge = (above || below)
    ? <span className="today-metric-badge today-metric-badge-warn">
        <span aria-hidden="true">{above ? "↑ " : "↓ "}</span>
        <span>{t(above ? "morning.rangeAbove" : "morning.rangeBelow")}</span>
      </span>
    : null;

  if (!range) {
    return <li className="today-metric-tile">
      <div className="today-metric-main">
        <span className="today-metric-label">{label}</span>
        <span className="today-metric-value">{display}</span>
      </div>
    </li>;
  }

  return <li className="today-metric-tile today-metric-tile-interactive">
    <details className="group/reading">
      <summary className="today-metric-summary">
        <div className="today-metric-main">
          <span className="today-metric-label">{label}</span>
          <span className="today-metric-right">
            <span className="today-metric-value">{display}</span>
            {ready && <InlineRangeBar low={low} high={high} today={value} warn={above || below} />}
            <span aria-hidden="true" className="today-metric-chevron transition-transform group-open/reading:rotate-90">›</span>
          </span>
        </div>
        <div className="today-metric-foot">
          <span>{ready ? typical : t("morning.rangeForming")}</span>
          {badge}
        </div>
      </summary>
      <div className="today-metric-scale">
        {ready ? <>
          <RangeScale low={low} high={high} today={value} description={label + " · " + display + " · " + typical} />
          <p>{t("morning.rangeLegend")}</p>
        </> : <p>{t("morning.rangePending", { days: range.samples, min: minDays })}</p>}
      </div>
    </details>
  </li>;
}
