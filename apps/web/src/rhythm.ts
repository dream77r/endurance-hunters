/** Shared helpers for the active-days challenge and its original digital badges. */

export type ChallengeLevel = { days: number; awarded?: boolean; awarded_at?: string | null };
export type LeveledChallenge = {
  mode?: string;
  levels?: ChallengeLevel[] | number[];
  pilot_key?: string | null;
};

export const RHYTHM_PILOT_KEY = "ritm_2027";

export function levelDays(item: LeveledChallenge): number[] {
  const values = (item.levels ?? []).map(level => typeof level === "number" ? level : level.days);
  return [...new Set(values)].filter(day => Number.isInteger(day) && day > 0).sort((a, b) => a - b);
}

export function isLeveledActiveDays(item: LeveledChallenge): boolean {
  return item.mode === "active_days" && levelDays(item).length > 0;
}

export function isPilotShape(item: LeveledChallenge): boolean {
  return item.pilot_key === RHYTHM_PILOT_KEY
    && item.mode === "active_days"
    && levelDays(item).join(",") === "3,5,7";
}

export function daysWord(days: number, language: string): string {
  if (language.startsWith("en")) return "en";
  const mod10 = days % 10;
  const mod100 = days % 100;
  if (mod10 === 1 && mod100 !== 11) return "one";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "few";
  return "many";
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

export function levelName(t: Translate, days: number): string {
  const known: Record<number, string> = {
    3: t("rhythm.level3Name"),
    5: t("rhythm.level5Name"),
    7: t("rhythm.level7Name"),
  };
  return known[days] ?? t("rhythm.levelDays", { days });
}

export function levelThreshold(t: Translate, days: number, language: string): string {
  return t("rhythm.threshold", {
    days,
    word: t("rhythm.dayWord." + daysWord(days, language)),
  });
}

/** Original SVG badge art: concentric rhythm arcs and a clear day count. */
export function rhythmBadgeSvg(days: number, earned = true): string {
  const palette: Record<number, { dark: string; bright: string; pale: string; ink: string }> = {
    3: { dark: "#5D2B25", bright: "#F06E50", pale: "#FDEDEC", ink: "#D85639" },
    5: { dark: "#6A4318", bright: "#C87D28", pale: "#FDF6EC", ink: "#8A4A12" },
    7: { dark: "#22232B", bright: "#F06E50", pale: "#F4F4F7", ink: "#22232B" },
  };
  const tone = palette[days] ?? palette[7];
  const ticks = days <= 7 ? days : 7;
  const arcs = Array.from({ length: 3 }, (_, index) => {
    const r = 78 - index * 15;
    const start = (index * 52 + 18) % 360;
    return `<circle cx="120" cy="120" r="${r}" fill="none" stroke="${tone.bright}" stroke-width="${index === 0 ? 7 : 4}" stroke-linecap="round" stroke-dasharray="${28 + index * 10} ${64 - index * 4}" transform="rotate(${start} 120 120)"/>`;
  }).join("");
  const marks = Array.from({ length: ticks }, (_, index) =>
    `<circle cx="${120 + Math.cos((index / ticks) * Math.PI * 2 - Math.PI / 2) * 97}" cy="${120 + Math.sin((index / ticks) * Math.PI * 2 - Math.PI / 2) * 97}" r="${index < ticks ? 4 : 3}" fill="${tone.bright}"/>`
  ).join("");
  const fillOpacity = earned ? 1 : 0.42;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240" role="img" aria-label="${days}">` +
    `<defs><radialGradient id="bg${days}" cx=".3" cy=".2" r="1"><stop offset="0" stop-color="${tone.pale}"/><stop offset="1" stop-color="${tone.bright}"/></radialGradient></defs>` +
    `<g opacity="${fillOpacity}">` +
    `<circle cx="120" cy="120" r="112" fill="${tone.dark}"/>` +
    `<circle cx="120" cy="120" r="104" fill="url(#bg${days})"/>` +
    `<circle cx="120" cy="120" r="99" fill="none" stroke="${tone.pale}" stroke-width="2" stroke-dasharray="2 7"/>` +
    `${arcs}${marks}` +
    `<circle cx="120" cy="120" r="53" fill="${tone.dark}"/>` +
    `<text x="120" y="135" text-anchor="middle" font-family="'JetBrains Mono', ui-monospace, monospace" font-weight="800" font-size="${days > 9 ? 48 : 62}" fill="${tone.pale}" letter-spacing="-4">${days}</text>` +
    `<path d="M83 166h74" stroke="${tone.bright}" stroke-width="4" stroke-linecap="round"/>` +
    `</g></svg>`;
}

export function rhythmBadgeUrl(days: number, earned = true): string {
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(rhythmBadgeSvg(days, earned));
}

const MONTHS_RU = [
  "января", "февраля", "марта", "апреля", "мая", "июня",
  "июля", "августа", "сентября", "октября", "ноября", "декабря",
];
const MONTHS_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function formatChallengeDates(startsOn: string, endsOn: string, language: string): string {
  if (!startsOn || !endsOn) return "";
  const start = startsOn.split("-").map(Number);
  const end = endsOn.split("-").map(Number);
  if (start.length !== 3 || end.length !== 3 || start.some(Number.isNaN) || end.some(Number.isNaN)) {
    return startsOn === endsOn ? startsOn : startsOn + " — " + endsOn;
  }
  const ru = !language.startsWith("en");
  const months = ru ? MONTHS_RU : MONTHS_EN;
  const sameDay = startsOn === endsOn;
  if (sameDay) return `${start[2]} ${months[start[1] - 1]} ${start[0]}`;
  if (start[0] === end[0] && start[1] === end[1]) {
    return `${start[2]}–${end[2]} ${months[start[1] - 1]} ${start[0]}`;
  }
  if (start[0] === end[0]) {
    return `${start[2]} ${months[start[1] - 1]} — ${end[2]} ${months[end[1] - 1]} ${start[0]}`;
  }
  return `${start[2]} ${months[start[1] - 1]} ${start[0]} — ${end[2]} ${months[end[1] - 1]} ${end[0]}`;
}

export function challengeInvitePath(item: { scope?: string; slug?: string; id: string }): string {
  return item.scope === "club" && item.slug
    ? "/c/" + encodeURIComponent(item.slug)
    : "/community?goal=" + encodeURIComponent(item.id);
}

export type LocationLike = { protocol: string; hostname: string; origin: string };
export type PublicOrigin = { origin: string; local: boolean };

function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return !host || host === "localhost" || host === "0.0.0.0" || host === "::1"
    || host.startsWith("127.") || host.startsWith("10.")
    || host.startsWith("192.168.") || host.startsWith("169.254.")
    || /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    || host.endsWith(".localhost") || host.endsWith(".local");
}

function cleanOrigin(value: string): URL | null {
  try {
    const url = new URL(value.trim());
    if (!["http:", "https:"].includes(url.protocol) || !url.hostname) return null;
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== "/" && url.pathname !== "") return null;
    return url;
  } catch {
    return null;
  }
}

/** Canonical public origin for posters and invitations; never a cloud fallback. */
export function publicOriginDetails(
  location?: LocationLike | null,
  configured?: string,
): PublicOrigin {
  const loc = location === undefined
    ? (typeof window !== "undefined" ? window.location : null)
    : location;
  const explicitValue = configured !== undefined
    ? configured
    : (import.meta.env.VITE_PUBLIC_ORIGIN ?? "");
  const explicit = explicitValue.trim() ? cleanOrigin(explicitValue) : null;
  if (explicit) {
    return {
      origin: explicit.origin.replace(/\/+$/, ""),
      local: isLocalHost(explicit.hostname),
    };
  }
  if (loc && loc.origin) {
    const own = cleanOrigin(loc.origin);
    if (own) {
      return {
        origin: own.origin.replace(/\/+$/, ""),
        local: isLocalHost(own.hostname),
      };
    }
  }
  return { origin: "", local: true };
}

export function canonicalPublicOrigin(
  location?: LocationLike | null,
  configured?: string,
): string {
  return publicOriginDetails(location, configured).origin;
}

export function challengeInviteLink(
  item: { scope?: string; slug?: string; id: string },
  location?: LocationLike | null,
  configured?: string,
): { url: string; local: boolean } {
  const details = publicOriginDetails(location, configured);
  const path = challengeInvitePath(item);
  return { url: details.origin ? details.origin + path : path, local: details.local };
}

export function challengeInviteUrl(
  item: { scope?: string; slug?: string; id: string },
  location?: LocationLike | null,
  configured?: string,
): string {
  return challengeInviteLink(item, location, configured).url;
}
