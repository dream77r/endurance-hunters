/**
 * Minimalist linear SVG icons (1.8px stroke, round caps) matching the Endurance Hunters header.
 * Also holds the single source of truth for sport CSS token names (DESIGN.md).
 */

import type { SportGroup } from "../analyticsCards";

export const SPORT_CSS_VAR: Record<SportGroup, string> = {
  run: "var(--eh-sport-run)",
  bike: "var(--eh-sport-bike)",
  swim: "var(--eh-sport-swim)",
  strength: "var(--eh-sport-strength)",
  nordic_ski: "var(--eh-sport-winter)",
  roller_ski: "var(--eh-sport-winter)",
  ski_erg: "var(--eh-sport-winter)",
  alpine_ski: "var(--eh-sport-winter)",
  backcountry_ski: "var(--eh-sport-winter)",
  snowboard: "var(--eh-sport-winter)",
  hockey: "var(--eh-sport-hockey)",
  rowing: "var(--eh-sport-rowing)",
  crossfit: "var(--eh-sport-crossfit)",
  other: "var(--eh-ink-2)",
};

export const SPORT_SOFT_VAR: Record<SportGroup, string> = {
  run: "var(--eh-sport-run-soft)",
  bike: "var(--eh-sport-bike-soft)",
  swim: "var(--eh-sport-swim-soft)",
  strength: "var(--eh-sport-strength-soft)",
  nordic_ski: "var(--eh-sport-winter-soft)",
  roller_ski: "var(--eh-sport-winter-soft)",
  ski_erg: "var(--eh-sport-winter-soft)",
  alpine_ski: "var(--eh-sport-winter-soft)",
  backcountry_ski: "var(--eh-sport-winter-soft)",
  snowboard: "var(--eh-sport-winter-soft)",
  hockey: "var(--eh-sport-hockey-soft)",
  rowing: "var(--eh-sport-rowing-soft)",
  crossfit: "var(--eh-sport-crossfit-soft)",
  other: "var(--eh-subtle)",
};

export function iconPathsForSport(sport: SportGroup): string {
  switch (sport) {
    case "swim":
      return "M3 14l9-5-5-5-4 2M12 9l4 5h6M20 8a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 1 1 4.5 0ZM2 18q2.5 2 5 0t5 0 5 0 5 0";
    case "run":
      return "M18 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM4 11l4-4 5 2 3 4h5M13 9l-3 5 5 2 2 5M10 14l-3 5H2";
    case "bike":
      return "M9.0 15.5a3.5 3.5 0 1 1-7.0 0 3.5 3.5 0 1 1 7.0 0ZM22.0 15.5a3.5 3.5 0 1 1-7.0 0 3.5 3.5 0 1 1 7.0 0ZM5.5 15.5l4-7h6l-4 7h-6M11.5 15.5L9 6H7M18.5 15.5L14 4h4";
    case "strength":
      return "M2 12h3m0-5v10m3-12v14m0-7h8m0-7v14m3-12v10m0-5h3";
    case "crossfit":
      return "M2 7l10-4 10 4v10l-10 4-10-4ZM2 7l10 4 10-4M12 11v10M5 12l3 1";
    case "rowing":
      return "M16 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM13 8l-4 5h8l3 3M13 8l5 2M15 9L5 19M3 18l3 3M2 14l3 2h16l1-2";
    case "nordic_ski":
      return "M17 4a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM4 10l5-3 4 2 3 3 4-3M13 9l-4 5 5 4M9 14l-6 3M20 9l-3 9M5 21h14l3-2";
    case "roller_ski":
      return "M6.75 19a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 1 1 3.5 0ZM20.75 19a1.75 1.75 0 1 1-3.5 0 1.75 1.75 0 1 1 3.5 0ZM2 16h20M7 16V5h5l1 6 4 1 1 4M8 9h4M21 3l-3 6";
    case "ski_erg":
      return "M3 21h18M12 21V4M6 4h12M6 4L3 13m15-9 3 9M2 13h3M19 13h3M14.5 16a2.5 2.5 0 1 1-5.0 0 2.5 2.5 0 1 1 5.0 0Z";
    case "alpine_ski":
      return "M19 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0ZM15 9l-6 2 6 3-4 4M15 9l4 3 3-1M19 12L4 6M3 16l16 5 3-1";
    case "backcountry_ski":
      return "M2 21l18-6 2-3M3 14l6-9 4 6 3-4 4 5M7 8l3 1 1-1";
    case "snowboard":
      return "M3 15L15 3a4.25 4.25 0 0 1 6 6L9 21a4.25 4.25 0 0 1-6-6ZM7 14l4 2M14 7l2 4";
    case "hockey":
      return "M20 3l-9 16q-.5 1-2 1H3l-1-4h7L17 3M16 18h5v2h-5Z";
    default:
      return "M2 12h5l3-8 4 16 3-8h5";
  }
}

export function SportIcon({
  sport,
  size = 16,
  className = "",
}: {
  sport: SportGroup;
  size?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={iconPathsForSport(sport)} />
    </svg>
  );
}

export function KpiIcon({
  kind,
  size = 16,
}: {
  kind: "duration" | "distance" | "workouts" | "streak";
  size?: number;
}) {
  const path =
    kind === "duration"
      ? "M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z"
      : kind === "distance"
        ? "M5 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4Zm14-10a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM7 17h6a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h6"
        : kind === "workouts"
          ? "M9 12.5 11.2 14.7 15.5 9.8M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z"
          : "M12.5 3.5c.8 3-1.8 4.6-1.8 7a2.8 2.8 0 0 0 5.6 0c0-1.6-.8-3-1.6-4.2 2.6 1.5 4.3 4.1 4.3 7.2a7 7 0 1 1-14 0c0-3.8 2.8-6.8 7.5-10Z";
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}

export function RecoveryIcon({
  kind,
  size = 16,
}: {
  kind: "sleep" | "hrv" | "rhr" | "stress";
  size?: number;
}) {
  const path =
    kind === "sleep"
      ? "M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5Z"
      : kind === "hrv"
        ? "M3 12h3.5l2-5.5 3 11 2.5-7 1.5 1.5H21"
        : kind === "rhr"
          ? "M12 20s-7-4.4-7-10a4.2 4.2 0 0 1 7-3.1A4.2 4.2 0 0 1 19 10c0 5.6-7 10-7 10Z"
          : "M13 3 6.5 13h5l-1 8L17.5 11h-5L13 3Z";
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.85}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={path} />
    </svg>
  );
}
