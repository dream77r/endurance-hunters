export type LoadZone = 1 | 2 | 3 | 4 | 5;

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

function percentZone(value: number, basis: string): LoadZone {
  // Same explicit zone bounds the backend uses for power and LTHR fractions.
  const bounds = basis === "LTHR" ? [81, 89, 94, 100] : [55, 75, 90, 105];
  if (value < bounds[0]) return 1;
  if (value < bounds[1]) return 2;
  if (value < bounds[2]) return 3;
  if (value < bounds[3]) return 4;
  return 5;
}

export function parseLoadTarget(raw: string): LoadTarget {
  const trimmed = raw.trim();
  if (!trimmed) return { raw: "", kind: "unknown", zone: null };
  const lower = trimmed.toLowerCase();
  if (lower === "rest") return { raw: trimmed, kind: "rest", zone: null };
  if (lower === "open") return { raw: trimmed, kind: "open", zone: null };
  const zone = ZONE_RE.exec(trimmed);
  if (zone) return { raw: trimmed, kind: "zone", zone: Number(zone[1]) as LoadZone };
  const percent = PERCENT_RE.exec(trimmed);
  if (percent) {
    return {
      raw: trimmed, kind: "percent",
      zone: percentZone(Number(percent[1]), percent[2].toUpperCase()),
    };
  }
  if (/\bCSS\b/i.test(trimmed)) return { raw: trimmed, kind: "css", zone: null };
  if (/\bPACE\b/i.test(trimmed) || /\/\s*(?:KM|100M)\b/i.test(trimmed)) {
    return { raw: trimmed, kind: "pace", zone: null };
  }
  if (/\b(?:HR|BPM)\b/i.test(trimmed)) return { raw: trimmed, kind: "hr", zone: null };
  if (/\d+(?:\.\d+)?\s*(?:[-–—]\s*\d+(?:\.\d+)?\s*)?(?:W|WATTS)\b/i.test(trimmed)) {
    return { raw: trimmed, kind: "power", zone: null };
  }
  return { raw: trimmed, kind: "unknown", zone: null };
}

function parseStep(text: string, sport: string): LoadStage | null {
  const match = QUANTITY_RE.exec(text);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  const unit = match[2].toLowerCase();
  const targetText = match[3].trim();
  const target = targetText ? parseLoadTarget(targetText) : null;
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

function parseSequence(text: string, sport: string): LoadStage[] | null {
  const repeat = REPEAT_RE.exec(text);
  if (repeat) {
    const count = Number(repeat[1]);
    if (!Number.isInteger(count) || count < 1) return null;
    const inner = repeat[2].trim();
    if (!inner) return null;
    const parts = splitTopLevel(inner);
    const children: LoadStage[] = [];
    for (const part of parts.length > 1 ? parts : [inner]) {
      const parsed = parseSequence(part, sport);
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
      const parsed = parseSequence(part, sport);
      if (!parsed) return null;
      combined.push(...parsed);
    }
    return combined;
  }
  const step = parseStep(text, sport);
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

export function parseWorkoutLoad(dsl: string | null | undefined, sport = ""): LoadSegment[] | null {
  const lines = (dsl ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(line => line.trim().replace(/^-+\s*/, "").trim())
    .filter(Boolean);
  const segments: LoadSegment[] = [];
  for (const line of lines) {
    const parsed = parseSequence(line, sport.toLowerCase());
    if (!parsed) continue;
    parsed.forEach(assignRoles);
    for (const stage of parsed) {
      if (!flattenStage(stage, segments)) return null;
    }
  }
  if (!segments.length) return null;
  return segments;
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
