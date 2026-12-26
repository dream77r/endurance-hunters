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

function iconPathsForSport(sport: SportGroup): string {
  switch (sport) {
    case "run":
      // Runner stride
      return "M14.5 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM9 10l2.5-2 3 1.5 2.5-1M11.5 8l-2 5.5L6 16m5.5-2.5 3.5 2 1 4.5";
    case "bike":
      // Bicycle
      return "M5.5 17.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Zm13 0a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM5.5 14l4.5-6h4.5l4 6M10 8l2 6h-6.5M14.5 8l1.5-2.5h2";
    case "swim":
      // Swimmer + waves
      return "M3 18c1.5-1.2 3-1.2 4.5 0s3 1.2 4.5 0 3-1.2 4.5 0 3 1.2 4.5 0M5 13.5l4-3 4 1.5 3.5-2.5M15.5 6.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z";
    case "strength":
    case "crossfit":
      // Dumbbell
      return "M6 9v6M18 9v6M3.5 10.5v3M20.5 10.5v3M6 12h12";
    case "nordic_ski":
    case "roller_ski":
    case "ski_erg":
    case "alpine_ski":
    case "backcountry_ski":
    case "snowboard":
      // Crossed ski & poles / mountain glide
      return "M4 18.5 18 14c1.2-.4 2-1.2 2-2.2M13.5 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3ZM9 9.5l3-1.5 3 2.5M11.5 9l-2 5.5M6.5 11l-2.5 5.5";
    case "rowing":
      // Oar + water
      return "M4 18.5c2-1 4-1 6 0s4 1 6 0 3-1 4 0M5 14l13-8M16 5l3 2-2.5 2.5";
    case "hockey":
      // Hockey stick & puck
      return "M17 4 9.5 17.5a2 2 0 0 1-1.7 1H4.5v-2.5H8M15.5 18.5h3";
    default:
      // Pulse activity
      return "M3 12h4l2.5-6 4 12 2.5-6H21";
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
