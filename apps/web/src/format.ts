/** Locale-neutral formatting. Missing values stay «нет данных», never 0. */

export function todayIso(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset();
  return new Date(now.getTime() - offset * 60_000).toISOString().slice(0, 10);
}

export function zoneOffset(): string {
  const offset = new Date().getTimezoneOffset();
  const sign = offset <= 0 ? "+" : "-";
  const hours = Math.floor(Math.abs(offset) / 60);
  const minutes = Math.abs(offset) % 60;
  return `${sign}${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

export function formatDuration(
  seconds: number | null | undefined,
  noData: string,
  hourLabel = "h",
  minuteLabel = "min",
): string {
  if (seconds === null || seconds === undefined) return noData;
  const total = Math.round(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.round((total % 3600) / 60);
  if (hours > 0) return `${hours} ${hourLabel} ${String(minutes).padStart(2, "0")} ${minuteLabel}`;
  return `${minutes} ${minuteLabel}`;
}

export function formatClock(seconds: number | null | undefined, noData: string): string {
  if (seconds === null || seconds === undefined) return noData;
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  return [hours, minutes, rest].map((value) => String(value).padStart(2, "0")).join(":");
}

export function formatDistance(
  meters: number | null | undefined,
  noData: string,
  kmLabel = "km",
  meterLabel = "m",
): string {
  if (meters === null || meters === undefined) return noData;
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} ${kmLabel}`;
  return `${Math.round(meters)} ${meterLabel}`;
}

/** Calendar-day arithmetic on an ISO date; never shifts a day through UTC. */
export function isoDayOffset(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function formatPace(
  secondsPerKm: number | null | undefined,
  noData: string,
  suffix = "/km",
): string {
  if (!secondsPerKm || secondsPerKm <= 0 || !Number.isFinite(secondsPerKm)) return noData;
  const total = Math.round(secondsPerKm);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")} ${suffix}`;
}

export function formatNumber(value: number | null | undefined, noData: string, digits = 1): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return noData;
  return value.toFixed(digits);
}

export function formatDate(iso: string | null | undefined, noData: string): string {
  if (!iso) return noData;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return noData;
  return date.toLocaleDateString(undefined, { day: "2-digit", month: "short", year: "numeric" });
}

/** Local calendar date for a device timestamp, preserving date-only input. */
export function journalDate(value: string | null, locale: string): string {
  if (!value) return "—";
  const date = new Date(value.length === 10 ? value + "T12:00:00" : value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(locale, {
    day: "numeric", month: "short",
    year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
  });
}

export function journalDuration(seconds: number | null, units: { hour: string; minute: string; sec: string }): string {
  if (seconds == null) return "—";
  if (seconds > 0 && seconds < 60) return `${seconds} ${units.sec}`;
  const total = Math.round(seconds / 60);
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return [hours && `${hours} ${units.hour}`, (minutes || !hours) && `${minutes} ${units.minute}`]
    .filter(Boolean).join(" ");
}
