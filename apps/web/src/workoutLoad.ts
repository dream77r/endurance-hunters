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
};

export type LoadSegment = {
  durationSec: number;
  zone: LoadZone | null;
  recovery: boolean;
  targetRaw: string;
  repeatIndex?: number;
  repeatCount?: number;
  status?: string;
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

const ZONE_RE = /\bZ([1-5])\b/i;
const REPEAT_RE = /^(\d+)\s*[x×х]\s*\((.*)\)$/i;
const QUANTITY_RE = /^(\d+(?:\.\d+)?)\s*(s|min|meters|m|h|km)\b\s*(.*)$/i;
const PERCENT_RE = /(\d+(?:\.\d+)?)\s*%\s*(FTP|CP|LTHR)\b/i;
const POWER_RANGE_RE = /(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*(?:W|WATTS)\b/i;
const POWER_RE = /(\d+(?:\.\d+)?)\s*(?:W|WATTS)\b/i;
const HR_RANGE_RE = /(?:HR\s*)?(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)\s*(?:BPM)?/i;
const HR_RE = /(?:HR\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*BPM)\b/i;
const PACE_RANGE_RE = /(?:PACE\s+)?(\d+):([0-5]\d)\s*[-–—]\s*(\d+):([0-5]\d)\s*\/\s*(KM|100M)\b/i;
const PACE_RE = /(?:PACE\s+)?(\d+):([0-5]\d)\s*\/\s*(KM|100M)\b/i;
const CSS_RE = /\bCSS(?:\s*([+-])\s*(\d+)\s*S?)?\b/i;

const POWER_BOUNDS = [0.55, 0.75, 0.90, 1.05];
const HR_LTHR_BOUNDS = [0.81, 0.89, 0.94, 1.00];
const HR_MAX_BOUNDS = [0.68, 0.78, 0.87, 0.93];
const PACE_BOUNDS = [0.78, 0.88, 0.95, 1.03];

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === "(") depth += 1;
    else if (character === ")") depth -= 1;
    else if (character === "/" && depth === 0) {
      const following = text.slice(index + 1).trimStart();
      const before = text.slice(start, index);
      if (/^100m\b/i.test(following) && /\d+:\d{2}\s*$/.test(before)) continue;
      if (!/^\d/.test(following)) continue;
      parts.push(before.trim());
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

function paceZoneSec(targetPace: number, thresholdPace: number): LoadZone | null {
  if (!(targetPace > 0) || !(thresholdPace > 0)) return null;
  // Threshold speed divided by target speed = threshold pace / target pace.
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
  const zone = ZONE_RE.exec(trimmed);
  if (zone) return { raw: trimmed, kind: "zone", zone: Number(zone[1]) as LoadZone };

  const percent = PERCENT_RE.exec(trimmed);
  if (percent) {
    const value = Number(percent[1]);
    const basis = percent[2].toUpperCase();
    const bounds = basis === "LTHR" ? HR_LTHR_BOUNDS.map(item => item * 100) : POWER_BOUNDS.map(item => item * 100);
    return { raw: trimmed, kind: "percent", zone: zoneFromRatio(value, bounds) };
  }

  const css = CSS_RE.exec(trimmed);
  if (css) {
    const cssSpeed = thresholds.css_mps;
    if (sport === "swimming" && cssSpeed && cssSpeed > 0) {
      const cssPace = 100 / cssSpeed;
      const offset = css[2] ? Number(css[2]) * (css[1] === "-" ? -1 : 1) : 0;
      return { raw: trimmed, kind: "css", zone: paceZoneSec(cssPace + offset, cssPace) };
    }
    return { raw: trimmed, kind: "css", zone: null };
  }

  const paceRange = PACE_RANGE_RE.exec(trimmed);
  if (paceRange) {
    const unit = paceRange[5].toUpperCase();
    const first = Number(paceRange[1]) * 60 + Number(paceRange[2]);
    const second = Number(paceRange[3]) * 60 + Number(paceRange[4]);
    const target = (first + second) / 2;
    const reference = unit === "100M"
      ? (sport === "swimming" && thresholds.css_mps ? 100 / thresholds.css_mps : null)
      : (sport === "running" ? thresholds.threshold_pace_sec_km ?? null : null);
    return {
      raw: trimmed, kind: "pace",
      zone: reference != null ? paceZoneSec(target, reference) : null,
    };
  }
  const pace = PACE_RE.exec(trimmed);
  if (pace) {
    const unit = pace[3].toUpperCase();
    const target = Number(pace[1]) * 60 + Number(pace[2]);
    const reference = unit === "100M"
      ? (sport === "swimming" && thresholds.css_mps ? 100 / thresholds.css_mps : null)
      : (sport === "running" ? thresholds.threshold_pace_sec_km ?? null : null);
    return {
      raw: trimmed, kind: "pace",
      zone: reference != null ? paceZoneSec(target, reference) : null,
    };
  }

  const powerRange = POWER_RANGE_RE.exec(trimmed);
  if (powerRange) {
    const watts = (Number(powerRange[1]) + Number(powerRange[2])) / 2;
    const reference = powerReference(thresholds, sport);
    return {
      raw: trimmed, kind: "power",
      zone: reference && reference > 0 ? zoneFromRatio(watts / reference, POWER_BOUNDS) : null,
    };
  }
  const power = POWER_RE.exec(trimmed);
  if (power) {
    const watts = Number(power[1]);
    const reference = powerReference(thresholds, sport);
    return {
      raw: trimmed, kind: "power",
      zone: reference && reference > 0 ? zoneFromRatio(watts / reference, POWER_BOUNDS) : null,
    };
  }

  const hrRange = HR_RANGE_RE.exec(trimmed);
  const hr = HR_RE.exec(trimmed);
  if (hrRange || hr) {
    const bpm = hrRange
      ? (Number(hrRange[1]) + Number(hrRange[2])) / 2
      : Number(hr?.[1] ?? hr?.[2]);
    const lthr = sportThreshold(thresholds, sport, "threshold_hr");
    if (lthr && lthr > 0) {
      return { raw: trimmed, kind: "hr", zone: zoneFromRatio(bpm / lthr, HR_LTHR_BOUNDS) };
    }
    const maxHr = sportThreshold(thresholds, sport, "max_hr");
    return {
      raw: trimmed, kind: "hr",
      zone: maxHr && maxHr > 0 ? zoneFromRatio(bpm / maxHr, HR_MAX_BOUNDS) : null,
    };
  }

  if (/\bPACE\b/i.test(trimmed)) return { raw: trimmed, kind: "pace", zone: null };
  if (/\b(?:HR|BPM)\b/i.test(trimmed)) return { raw: trimmed, kind: "hr", zone: null };
  return { raw: trimmed, kind: "unknown", zone: null };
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
  if (isDistance) distanceM = unit === "km" ? amount * 1000 : amount;
  else if (unit === "s") durationSec = amount;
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
    const parts = splitTopLevel(inner);
    const children: LoadStage[] = [];
    for (const part of parts.length > 1 ? parts : [inner]) {
      const parsed = parseSequence(part, sport, thresholds);
      if (!parsed) return null;
      children.push(...parsed);
    }
    if (!children.length) return null;
    return [{ kind: "repeat", durationSec: null, distanceM: null, target: null, recovery: false, repeat: count, children }];
  }
  const parts = splitTopLevel(text);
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
  if (target.zone != null) return target.zone;
  return 2;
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
  if (stage.durationSec == null || stage.durationSec <= 0) return false;
  segments.push({
    durationSec: stage.durationSec,
    zone: stage.target?.zone ?? null,
    recovery: stage.recovery,
    targetRaw: stage.target?.raw ?? "",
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
  return segments;
}

export function thresholdsForDate(
  rows: Array<{ metric: string; value: number; effective_from: string }>,
  day: string,
): LoadThresholds {
  const latest: Record<string, { date: string; value: number }> = {};
  for (const row of rows) {
    const effective = row.effective_from.slice(0, 10);
    if (effective > day) continue;
    const current = latest[row.metric];
    if (!current || effective >= current.date) {
      latest[row.metric] = { date: effective, value: row.value };
    }
  }
  const result: LoadThresholds = {};
  for (const [metric, item] of Object.entries(latest)) {
    (result as Record<string, number>)[metric] = item.value;
  }
  return result;
}

export function segmentsFromCompliance(steps: Array<{
  duration_sec: number;
  zone: number | null;
  is_work: boolean;
  status?: string;
}>): LoadSegment[] | null {
  const usable = steps.filter(step => step.duration_sec > 0);
  if (!usable.length) return null;
  return usable.map(step => {
    const zone = step.zone != null && step.zone >= 1 && step.zone <= 5 ? step.zone as LoadZone : null;
    return {
      durationSec: step.duration_sec,
      zone,
      recovery: !step.is_work,
      targetRaw: zone ? `Z${zone}` : "",
      status: step.status,
    };
  });
}
