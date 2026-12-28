const POPULAR_TIMEZONES = [
  "Europe/Moscow",
  "Europe/Kaliningrad",
  "Europe/Samara",
  "Asia/Yekaterinburg",
  "Asia/Novosibirsk",
  "Asia/Krasnoyarsk",
  "Asia/Irkutsk",
  "Asia/Vladivostok",
  "Europe/Minsk",
  "Europe/Kyiv",
  "Europe/Amsterdam",
  "Europe/Berlin",
  "Europe/Warsaw",
  "Europe/London",
  "Europe/Paris",
  "Europe/Madrid",
  "Europe/Rome",
  "Europe/Istanbul",
  "Asia/Tbilisi",
  "Asia/Yerevan",
  "Asia/Almaty",
  "Asia/Tashkent",
  "Asia/Dubai",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Tokyo",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "UTC",
] as const;

export function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function timezoneGroups(extra?: string | null): { popular: string[]; all: string[] } {
  const intl = Intl as typeof Intl & { supportedValuesOf?: (key: string) => string[] };
  let supported: string[] = [];
  try {
    supported = intl.supportedValuesOf?.("timeZone") ?? [];
  } catch {
    supported = [];
  }
  const allSet = new Set<string>([...supported, ...POPULAR_TIMEZONES, "UTC"]);
  if (extra && extra.trim()) allSet.add(extra.trim());
  const popular = POPULAR_TIMEZONES.filter((z) => allSet.has(z));
  const popularSet = new Set<string>(popular);
  const all = [...allSet].filter((z) => !popularSet.has(z)).sort();
  return { popular, all };
}

export function formatTimezoneOption(zone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "shortOffset",
    }).formatToParts(new Date());
    const offset = parts.find((part) => part.type === "timeZoneName")?.value;
    if (offset && offset !== zone) return `${zone} (${offset})`;
  } catch {
    // Fall back to raw IANA identifier if the runtime lacks offset formatting.
  }
  return zone;
}
