export type LoadZone = 1 | 2 | 3 | 4 | 5;

export type LoadThresholds = Partial<Record<
  | "ftp_watts"
  | "cycling_cp_watts"
  | "running_cp_watts"
  | "threshold_hr_bpm"
  | "max_hr_bpm"
  | "running_threshold_hr_bpm"
  | "running_max_hr_bpm"
  | "cycling_threshold_hr_bpm"
  | "cycling_max_hr_bpm"
  | "swimming_threshold_hr_bpm"
  | "swimming_max_hr_bpm"
  | "threshold_pace_sec_km"
  | "css_mps",
  number
>>;

export type LoadTarget = {
  raw: string;
  kind: "rest" | "open" | "zone" | "percent" | "power" | "pace" | "hr" | "css" | "unknown";
  zone: LoadZone | null;
  zoneExplicit?: boolean;
  paceSecKm?: number | null;
  paceSec100m?: number | null;
  powerWatts?: number | null;
  powerRangeWatts?: [number, number] | null;
  hrBpm?: number | null;
  hrRangeBpm?: [number, number] | null;
};

export type LoadSegment = {
  durationSec: number | null;
  distanceM: number | null;
  zone: LoadZone | null;
  recovery: boolean;
  targetRaw: string;
  targetKind?: LoadTarget["kind"];
  zoneExplicit?: boolean;
  powerWatts?: number | null;
  powerRangeWatts?: [number, number] | null;
  hrBpm?: number | null;
  hrRangeBpm?: [number, number] | null;
  repeatIndex?: number;
  repeatCount?: number;
  status?: string;
};

export type LoadFormatUnits = {
  hour: string;
  minute: string;
  sec: string;
  km: string;
  m: string;
  watt: string;
};

type LoadStage = {
  kind: "step" | "repeat";
  durationSec: number | null;
  distanceM: number | null;
  target: LoadTarget | null;
  recovery: boolean;
  repeat?: number;
  children?: LoadStage[];
};

const REPEAT_RE = /^(\d+)\s*[x×х]\s*\((.*)\)$/i;
const QUANTITY_RE = /^(\d+(?:\.\d+)?)\s*(s|min|meters|m|h|km)\b\s*(.*)$/i;
const POWER_BOUNDS = [0.55, 0.75, 0.90, 1.05];
const HR_LTHR_BOUNDS = [0.81, 0.89, 0.94, 1.00];
const HR_MAX_BOUNDS = [0.68, 0.78, 0.87, 0.93];
const PACE_BOUNDS = [0.78, 0.88, 0.95, 1.03];
const RUNNING_ZONE_FRACTIONS: Record<LoadZone, number> = { 1: 0.70, 2: 0.84, 3: 0.92, 4: 0.98, 5: 1.10 };
const SWIMMING_ZONE_FRACTIONS: Record<LoadZone, number> = { 1: 0.78, 2: 0.86, 3: 0.92, 4: 1.00, 5: 1.12 };

const ZONE_TOKEN_RE = /^Z([1-5])$/;
const HR_ZONE_TOKEN_RE = /^HR\s*Z([1-5])$/;
const PACE_ZONE_TOKEN_RE = /^PACE\s*Z([1-5])$/;
const POWER_PERCENT_TOKEN_RE = /^(\d+(?:\.\d+)?)%\s*(FTP|CP)$/;
const LTHR_PERCENT_TOKEN_RE = /^(\d+(?:\.\d+)?)%\s*LTHR$/;
const POWER_RANGE_TOKEN_RE = /^(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*(?:W|WATTS|ВТ)$/;
const POWER_TOKEN_RE = /^(\d+(?:\.\d+)?)\s*(?:W|WATTS|ВТ)$/;
const PACE_RANGE_TOKEN_RE = /^(?:PACE\s+)?(\d+):([0-5]\d)\s*[-–—]\s*(\d+):([0-5]\d)\s*\/\s*(KM|100M)$/;
const PACE_TOKEN_RE = /^(?:PACE\s+)?(\d+):([0-5]\d)\s*\/\s*(KM|100M)$/;
const HR_RANGE_TOKEN_RE = /^(?:HR\s*(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*BPM)$/;
const HR_TOKEN_RE = /^(?:HR\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*BPM)$/;
const CSS_TOKEN_RE = /^CSS(?:\s*([+-])\s*(\d+)\s*S?)?$/;

function splitTopLevel(text: string, delimiter: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    else if (character === delimiter && depth === 0) {
      if (delimiter === "/") {
        const following = text.slice(index + 1).trimStart();
        const before = text.slice(start, index);
        if (/^100m\b/i.test(following) && /\d+:\d{2}\s*$/.test(before)) continue;
        if (!/^\d/.test(following)) continue;
      }
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

function zoneFromRatio(ratio: number, bounds: number[]): LoadZone {
  if (ratio < bounds[0]) return 1;
  if (ratio < bounds[1]) return 2;
  if (ratio < bounds[2]) return 3;
  if (ratio < bounds[3]) return 4;
  return 5;
}

function sportThreshold(thresholds: LoadThresholds, sport: string, key: "threshold_hr" | "max_hr"): number | null {
  const specific = sport === "running" ? thresholds.running_threshold_hr_bpm
    : sport === "cycling" ? thresholds.cycling_threshold_hr_bpm
    : sport === "swimming" ? thresholds.swimming_threshold_hr_bpm
    : undefined;
  if (key === "threshold_hr") return specific ?? thresholds.threshold_hr_bpm ?? null;
  const maxSpecific = sport === "running" ? thresholds.running_max_hr_bpm
    : sport === "cycling" ? thresholds.cycling_max_hr_bpm
    : sport === "swimming" ? thresholds.swimming_max_hr_bpm
    : undefined;
  return maxSpecific ?? thresholds.max_hr_bpm ?? null;
}

function powerReference(thresholds: LoadThresholds, sport: string): number | null {
  if (sport === "running") return thresholds.running_cp_watts ?? null;
  return thresholds.cycling_cp_watts ?? thresholds.ftp_watts ?? null;
}

function paceToZone(targetPace: number, thresholdPace: number): LoadZone | null {
  if (!(targetPace > 0) || !(thresholdPace > 0)) return null;
  return zoneFromRatio(thresholdPace / targetPace, PACE_BOUNDS);
}

export function parseLoadTarget(
  raw: string,
  sport = "",
  thresholds: LoadThresholds = {},
): LoadTarget {
  const trimmed = raw.trim();
  if (!trimmed) return { raw: "", kind: "unknown", zone: null };
  const lower = trimmed.toLowerCase();
  if (lower === "rest") return { raw: trimmed, kind: "rest", zone: null };
  if (lower === "open") return { raw: trimmed, kind: "open", zone: null };

  const upper = trimmed.toUpperCase();
  const tokens = CSS_TOKEN_RE.test(upper) ? [trimmed] : splitTopLevel(trimmed, "+");
  let zoneToken: LoadZone | null = null;
  let hrZone: LoadZone | null = null;
  let paceZone: LoadZone | null = null;
  let powerFraction: number | null = null;
  let lthrFraction: number | null = null;
  let powerWatts: number | null = null;
  let powerRangeWatts: [number, number] | null = null;
  let hrBpm: number | null = null;
  let hrRange: [number, number] | null = null;
  let paceSecKm: number | null = null;
  let paceSec100m: number | null = null;
  let cssTarget = false;
  let cssOffsetSec: number | null = null;
  let hasPower = false;
  let hasPace = false;
  let hasHr = false;

  for (const rawToken of tokens) {
    const token = rawToken.trim().toUpperCase();
    if (!token) return { raw: trimmed, kind: "unknown", zone: null };
    let match: RegExpExecArray | null;
    if ((match = ZONE_TOKEN_RE.exec(token))) {
      zoneToken = Number(match[1]) as LoadZone;
      continue;
    }
    if ((match = HR_ZONE_TOKEN_RE.exec(token))) {
      hrZone = Number(match[1]) as LoadZone;
      hasHr = true;
      continue;
    }
    if ((match = PACE_ZONE_TOKEN_RE.exec(token))) {
      paceZone = Number(match[1]) as LoadZone;
      hasPace = true;
      continue;
    }
    if ((match = POWER_PERCENT_TOKEN_RE.exec(token))) {
      powerFraction = Number(match[1]) / 100;
      if (!Number.isFinite(powerFraction)) return { raw: trimmed, kind: "unknown", zone: null };
      hasPower = true;
      continue;
    }
    if ((match = LTHR_PERCENT_TOKEN_RE.exec(token))) {
      lthrFraction = Number(match[1]) / 100;
      if (!Number.isFinite(lthrFraction)) return { raw: trimmed, kind: "unknown", zone: null };
      hasHr = true;
      continue;
    }
    if ((match = POWER_RANGE_TOKEN_RE.exec(token))) {
      const low = Number(match[1]);
      const high = Number(match[2]);
      if (!(low > 0) || high < low) return { raw: trimmed, kind: "unknown", zone: null };
      powerWatts = (low + high) / 2;
      powerRangeWatts = [low, high];
      hasPower = true;
      continue;
    }
    if ((match = POWER_TOKEN_RE.exec(token))) {
      powerWatts = Number(match[1]);
      if (!(powerWatts > 0)) return { raw: trimmed, kind: "unknown", zone: null };
      powerRangeWatts = null;
      hasPower = true;
      continue;
    }
    if ((match = PACE_RANGE_TOKEN_RE.exec(token))) {
      const unit = match[5];
      if (unit === "100M" && sport !== "swimming") {
        return { raw: trimmed, kind: "unknown", zone: null };
      }
      const first = Number(match[1]) * 60 + Number(match[2]);
      const second = Number(match[3]) * 60 + Number(match[4]);
      if (!(first > 0) || !(second > 0)) return { raw: trimmed, kind: "unknown", zone: null };
      const mid = (first + second) / 2;
      if (unit === "100M") paceSec100m = mid;
      else paceSecKm = mid;
      hasPace = true;
      continue;
    }
    if ((match = PACE_TOKEN_RE.exec(token))) {
      const unit = match[3];
      if (unit === "100M" && sport !== "swimming") {
        return { raw: trimmed, kind: "unknown", zone: null };
      }
      const pace = Number(match[1]) * 60 + Number(match[2]);
      if (!(pace > 0)) return { raw: trimmed, kind: "unknown", zone: null };
      if (unit === "100M") paceSec100m = pace;
      else paceSecKm = pace;
      hasPace = true;
      continue;
    }
    if ((match = HR_RANGE_TOKEN_RE.exec(token))) {
      const low = Number(match[1] ?? match[3]);
      const high = Number(match[2] ?? match[4]);
      if (!(low > 0) || high < low) return { raw: trimmed, kind: "unknown", zone: null };
      hrBpm = (low + high) / 2;
      hrRange = [low, high];
      hasHr = true;
      continue;
    }
    if ((match = HR_TOKEN_RE.exec(token))) {
      hrBpm = Number(match[1] ?? match[2]);
      if (!(hrBpm > 0)) return { raw: trimmed, kind: "unknown", zone: null };
      hasHr = true;
      continue;
    }
    if ((match = CSS_TOKEN_RE.exec(token))) {
      cssTarget = true;
      if (match[2]) cssOffsetSec = Number(match[2]) * (match[1] === "-" ? -1 : 1);
      hasPace = true;
      continue;
    }
    return { raw: trimmed, kind: "unknown", zone: null };
  }
  const explicitZone = zoneToken ?? hrZone ?? paceZone;
  const zoneExplicit = explicitZone != null;
  let zone: LoadZone | null = explicitZone;
  if (zone == null && powerFraction != null) zone = zoneFromRatio(powerFraction, POWER_BOUNDS);
  if (zone == null && lthrFraction != null) zone = zoneFromRatio(lthrFraction, HR_LTHR_BOUNDS);

  if (cssTarget && sport === "swimming" && thresholds.css_mps && thresholds.css_mps > 0) {
    paceSec100m = 100 / thresholds.css_mps + (cssOffsetSec ?? 0);
  } else if (paceZone != null) {
    if (sport === "running" && thresholds.threshold_pace_sec_km) {
      paceSecKm = thresholds.threshold_pace_sec_km / RUNNING_ZONE_FRACTIONS[paceZone];
    } else if (sport === "swimming" && thresholds.css_mps) {
      paceSec100m = 100 / thresholds.css_mps / SWIMMING_ZONE_FRACTIONS[paceZone];
    }
  } else if (zoneToken != null) {
    if (sport === "swimming" && thresholds.css_mps) {
      paceSec100m = 100 / thresholds.css_mps / SWIMMING_ZONE_FRACTIONS[zoneToken];
    } else if (sport === "running" && thresholds.threshold_pace_sec_km) {
      paceSecKm = thresholds.threshold_pace_sec_km / RUNNING_ZONE_FRACTIONS[zoneToken];
    }
  }

  if (zone == null) {
    if (powerWatts != null) {
      const reference = powerReference(thresholds, sport);
      if (reference && reference > 0) zone = zoneFromRatio(powerWatts / reference, POWER_BOUNDS);
    } else if (paceSecKm != null && sport === "running" && thresholds.threshold_pace_sec_km) {
      zone = paceToZone(paceSecKm, thresholds.threshold_pace_sec_km);
    } else if (paceSec100m != null && sport === "swimming" && thresholds.css_mps && thresholds.css_mps > 0) {
      zone = paceToZone(paceSec100m, 100 / thresholds.css_mps);
    } else if (hrBpm != null) {
      const lthr = sportThreshold(thresholds, sport, "threshold_hr");
      if (lthr && lthr > 0) zone = zoneFromRatio(hrBpm / lthr, HR_LTHR_BOUNDS);
      else {
        const maxHr = sportThreshold(thresholds, sport, "max_hr");
        if (maxHr && maxHr > 0) zone = zoneFromRatio(hrBpm / maxHr, HR_MAX_BOUNDS);
      }
    }
  }

  const kind: LoadTarget["kind"] = zoneToken != null || hrZone != null || paceZone != null
    ? "zone"
    : powerFraction != null || lthrFraction != null
      ? "percent"
      : cssTarget
        ? "css"
        : hasPace
          ? "pace"
          : hasPower
            ? "power"
            : hasHr ? "hr" : "unknown";
  return {
    raw: trimmed,
    kind,
    zone,
    zoneExplicit,
    paceSecKm,
    paceSec100m,
    powerWatts,
    powerRangeWatts,
    hrBpm,
    hrRangeBpm: hrRange,
  };
}

function parseStep(text: string, sport: string, thresholds: LoadThresholds): LoadStage | null {
  const match = QUANTITY_RE.exec(text);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  const unit = match[2].toLowerCase();
  const targetText = match[3].trim();
  const target = targetText ? parseLoadTarget(targetText, sport, thresholds) : null;
  const isDistance = unit === "km" || unit === "meters"
    || (unit === "m" && (targetText.toUpperCase().startsWith("CSS")
      || (sport === "swimming" && /\/\s*100m\b/i.test(targetText))));
  let durationSec: number | null = null;
  let distanceM: number | null = null;
  if (isDistance) {
    distanceM = unit === "km" ? amount * 1000 : amount;
    if (target?.paceSec100m != null) durationSec = Math.round(distanceM / 100 * target.paceSec100m);
    else if (target?.paceSecKm != null) durationSec = Math.round(distanceM / 1000 * target.paceSecKm);
  } else if (unit === "s") durationSec = amount;
  else if (unit === "m" || unit === "min") durationSec = amount * 60;
  else if (unit === "h") durationSec = amount * 3600;
  return {
    kind: "step", durationSec, distanceM, target,
    recovery: target?.kind === "rest",
  };
}

function parseSequence(text: string, sport: string, thresholds: LoadThresholds): LoadStage[] | null {
  const repeat = REPEAT_RE.exec(text);
  if (repeat) {
    const count = Number(repeat[1]);
    if (!Number.isInteger(count) || count < 1) return null;
    const inner = repeat[2].trim();
    if (!inner) return null;
    const parts = splitTopLevel(inner, "/");
    const children: LoadStage[] = [];
    for (const part of parts.length > 1 ? parts : [inner]) {
      const parsed = parseSequence(part, sport, thresholds);
      if (!parsed) return null;
      children.push(...parsed);
    }
    if (!children.length) return null;
    return [{ kind: "repeat", durationSec: null, distanceM: null, target: null, recovery: false, repeat: count, children }];
  }
  const parts = splitTopLevel(text, "/");
  if (parts.length > 1) {
    const combined: LoadStage[] = [];
    for (const part of parts) {
      const parsed = parseSequence(part, sport, thresholds);
      if (!parsed) return null;
      combined.push(...parsed);
    }
    return combined;
  }
  const step = parseStep(text, sport, thresholds);
  return step ? [step] : null;
}

function targetRank(target: LoadTarget | null): number | null {
  if (!target || target.kind === "rest" || target.kind === "open" || target.kind === "unknown") return null;
  if (target.zone != null) return target.zone * 1_000_000;
  if (target.powerWatts != null) return target.powerWatts;
  if (target.hrBpm != null) return target.hrBpm;
  if (target.paceSecKm != null) return -target.paceSecKm;
  if (target.paceSec100m != null) return -target.paceSec100m;
  return 1;
}

function assignRoles(stage: LoadStage): void {
  if (stage.kind === "step") {
    stage.recovery = stage.target?.kind === "rest";
    return;
  }
  const children = stage.children ?? [];
  children.forEach(assignRoles);
  const direct = children.filter(child => child.kind === "step" && child.target?.kind !== "rest");
  const ranks = direct.map(child => targetRank(child.target));
  if (ranks.length > 0 && ranks.every(rank => rank != null)) {
    const max = Math.max(...ranks.map(rank => rank!));
    direct.forEach((child, index) => { child.recovery = ranks[index]! < max; });
  } else {
    direct.forEach(child => { child.recovery = false; });
  }
}

function flattenStage(stage: LoadStage, segments: LoadSegment[], repeatIndex?: number, repeatCount?: number): boolean {
  if (stage.kind === "repeat") {
    const count = stage.repeat ?? 0;
    let known = true;
    for (let index = 1; index <= count; index += 1) {
      for (const child of stage.children ?? []) {
        if (!flattenStage(child, segments, index, count)) known = false;
      }
    }
    return known;
  }
  if ((stage.durationSec == null || stage.durationSec <= 0)
    && (stage.distanceM == null || stage.distanceM <= 0)) return false;
  segments.push({
    durationSec: stage.durationSec,
    distanceM: stage.distanceM,
    zone: stage.target?.zone ?? null,
    recovery: stage.recovery,
    targetRaw: stage.target?.raw ?? "",
    targetKind: stage.target?.kind ?? "unknown",
    ...(stage.target?.zoneExplicit ? { zoneExplicit: true } : {}),
    ...(stage.target?.powerWatts != null ? { powerWatts: stage.target.powerWatts } : {}),
    ...(stage.target?.powerRangeWatts ? { powerRangeWatts: stage.target.powerRangeWatts } : {}),
    ...(stage.target?.hrBpm != null ? { hrBpm: stage.target.hrBpm } : {}),
    ...(stage.target?.hrRangeBpm ? { hrRangeBpm: stage.target.hrRangeBpm } : {}),
    repeatIndex, repeatCount,
  });
  return true;
}

export function parseWorkoutLoad(
  dsl: string | null | undefined,
  sport = "",
  thresholds: LoadThresholds = {},
): LoadSegment[] | null {
  const lines = (dsl ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(line => line.trim().replace(/^-+\s*/, "").trim())
    .filter(Boolean);
  const segments: LoadSegment[] = [];
  for (const line of lines) {
    const parsed = parseSequence(line, sport.toLowerCase(), thresholds);
    if (!parsed) continue;
    parsed.forEach(assignRoles);
    for (const stage of parsed) {
      if (!flattenStage(stage, segments)) return null;
    }
  }
  if (!segments.length) return null;
  const allTimed = segments.every(segment => segment.durationSec != null && segment.durationSec > 0);
  const allMeasured = segments.every(segment => segment.distanceM != null && segment.distanceM > 0);
  if (!allTimed && !allMeasured) return null;
  return segments;
}

const ISO_DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:(Z)|([+-])(\d{2}):?(\d{2}))?)?$/i;

function parseIsoDatePart(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const match = ISO_DATE_TIME_RE.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1) return null;
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (day > days[month - 1]) return null;
  if (match[4] !== undefined) {
    const hours = Number(match[4]);
    const minutes = Number(match[5]);
    const seconds = match[6] !== undefined ? Number(match[6]) : 0;
    if (hours > 23 || minutes > 59 || seconds > 59) return null;
    if (match[9] !== undefined) {
      const offsetHours = Number(match[10]);
      const offsetMinutes = Number(match[11]);
      if (offsetHours > 23 || offsetMinutes > 59) return null;
    }
  }
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/**
 * Resolve the latest valid threshold version effective on `day`.
 *
 * `/thresholds` normally sends `effective_from` as an ISO date, and ISO
 * date-time strings with time/offset are accepted too. Unknown or malformed
 * rows are ignored so a bad optional payload never rejects the Today load
 * after the state window has already rendered.
 */
export function thresholdsForDate(rows: unknown, day: string): LoadThresholds {
  if (!Array.isArray(rows)) return {};
  const normalizedDay = parseIsoDatePart(day);
  if (!normalizedDay) return {};
  const latest: Record<string, { date: string; value: number }> = {};
  try {
    for (const candidate of rows) {
      try {
        if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
        const row = candidate as Record<string, unknown>;
        const metric = typeof row.metric === "string" ? row.metric.trim() : "";
        if (!/^[a-z0-9_]+$/i.test(metric)) continue;
        if (metric === "__proto__" || metric === "constructor" || metric === "prototype") continue;
        const value = row.value;
        if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) continue;
        const effective = parseIsoDatePart(row.effective_from);
        if (!effective || effective > normalizedDay) continue;
        const current = latest[metric];
        if (!current || effective >= current.date) {
          latest[metric] = { date: effective, value };
        }
      } catch {
        continue;
      }
    }
  } catch {
    // Keep whatever valid rows were already read from an unreadable array-like.
  }
  const result: LoadThresholds = {};
  for (const [metric, item] of Object.entries(latest)) {
    if (metric === "__proto__" || metric === "constructor" || metric === "prototype") continue;
    (result as Record<string, number>)[metric] = item.value;
  }
  return result;
}

export function formatLoadDuration(
  seconds: number,
  units: Pick<LoadFormatUnits, "hour" | "minute" | "sec">,
): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} ${units.sec}`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  return rest ? `${minutes} ${units.minute} ${rest} ${units.sec}` : `${minutes} ${units.minute}`;
}

export function formatLoadDistance(
  meters: number,
  units: Pick<LoadFormatUnits, "km" | "m">,
): string {
  if (meters >= 1000) {
    const km = meters / 1000;
    return `${Number.isInteger(km) ? km : km.toFixed(1)} ${units.km}`;
  }
  return `${Math.round(meters)} ${units.m}`;
}

export function formatWattsValue(watts: number): string {
  const rounded = Math.round(watts * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function segmentPowerLabel(segment: LoadSegment, wattUnit: string): string | null {
  if (segment.powerRangeWatts) {
    const [low, high] = segment.powerRangeWatts;
    return `${formatWattsValue(low)}–${formatWattsValue(high)} ${wattUnit}`;
  }
  if (segment.powerWatts != null) return `${formatWattsValue(segment.powerWatts)} ${wattUnit}`;
  return null;
}

export function segmentTargetLabel(segment: LoadSegment, wattUnit: string): string {
  if (segment.targetKind === "rest") return "";
  const power = segmentPowerLabel(segment, wattUnit);
  if (power && segment.zone != null) return `${power} · Z${segment.zone}`;
  if (power) return power;
  if (segment.zone != null) return `Z${segment.zone}`;
  return segment.targetRaw;
}

export function segmentShortLabel(
  segment: LoadSegment,
  restShort: string,
  wattUnit: string,
): string {
  if (segment.targetKind === "rest") return restShort;
  if (segment.zone != null) return `Z${segment.zone}`;
  return segmentPowerLabel(segment, wattUnit) ?? segment.targetRaw;
}

export function segmentsFromCompliance(
  steps: Array<{
    duration_sec: number;
    zone: number | null;
    is_work: boolean;
    status?: string;
  }>,
  planned?: LoadSegment[] | null,
): LoadSegment[] | null {
  const usable = steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => step.duration_sec > 0);
  if (!usable.length) return null;
  const canMerge = planned != null && planned.length === steps.length;
  return usable.map(({ step, index }) => {
    const planSegment = canMerge ? planned[index] : undefined;
    const backendZone = step.zone != null && step.zone >= 1 && step.zone <= 5
      ? step.zone as LoadZone
      : null;
    const zone = planSegment?.zone ?? backendZone;
    if (!planSegment) {
      return {
        durationSec: step.duration_sec,
        distanceM: null,
        zone,
        recovery: !step.is_work,
        targetRaw: zone ? `Z${zone}` : "",
        targetKind: zone ? "zone" : "unknown",
        status: step.status,
      };
    }
    return {
      ...planSegment,
      durationSec: step.duration_sec,
      distanceM: planSegment.distanceM,
      zone,
      targetRaw: planSegment.targetRaw,
      status: step.status,
    };
  });
}
