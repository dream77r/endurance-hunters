import { useTranslation } from "react-i18next";

export type WorkoutStageRole = "work" | "recovery" | "step";

export type WorkoutTarget = {
  raw: string;
  kind: "rest" | "open" | "zone" | "percent" | "power" | "pace" | "hr" | "css" | "unknown";
  zone: 1 | 2 | 3 | 4 | 5 | null;
  level: 1 | 2 | 3 | 4 | 5 | null;
};

export type WorkoutStage = {
  kind: "step" | "repeat";
  raw: string;
  role: WorkoutStageRole;
  durationSec: number | null;
  distanceM: number | null;
  target: WorkoutTarget | null;
  repeat?: number;
  children?: WorkoutStage[];
};

export type WorkoutStructure = {
  stages: WorkoutStage[];
  unparsed: string[];
  complete: boolean;
  hasMissingTarget: boolean;
};

type FlatStage = {
  stage: WorkoutStage;
  repeatIndex: number | null;
  repeatCount: number | null;
};

const ZONE_RE = /\bZ([1-5])\b/i;
const REPEAT_RE = /^(\d+)\s*[x×х]\s*\((.*)\)$/i;
const QUANTITY_RE = /^(\d+(?:\.\d+)?)\s*(s|min|meters|m|h|km)\b\s*(.*)$/i;
const PERCENT_RE = /(\d+(?:\.\d+)?)\s*%\s*(FTP|CP|LTHR)\b/i;

const ZONE_HEIGHT: Record<1 | 2 | 3 | 4 | 5, number> = {
  1: 34, 2: 50, 3: 66, 4: 82, 5: 96,
};

const ZONE_COLOR: Record<1 | 2 | 3 | 4 | 5, string> = {
  1: "var(--eh-zone-1, var(--eh-ink-3))",
  2: "var(--eh-zone-2)",
  3: "var(--eh-zone-3)",
  4: "var(--eh-zone-4)",
  5: "var(--eh-zone-5)",
};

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

function percentLevel(value: number, basis: string): 1 | 2 | 3 | 4 | 5 {
  const bounds = basis === "LTHR" ? [81, 89, 94, 100] : [55, 75, 90, 105];
  if (value < bounds[0]) return 1;
  if (value < bounds[1]) return 2;
  if (value < bounds[2]) return 3;
  if (value < bounds[3]) return 4;
  return 5;
}

export function parseWorkoutTarget(raw: string): WorkoutTarget {
  const trimmed = raw.trim();
  if (!trimmed) return { raw: "", kind: "unknown", zone: null, level: null };
  const lower = trimmed.toLowerCase();
  if (lower === "rest") return { raw: trimmed, kind: "rest", zone: null, level: null };
  if (lower === "open") return { raw: trimmed, kind: "open", zone: null, level: null };
  const zone = ZONE_RE.exec(trimmed);
  if (zone) {
    const value = Number(zone[1]) as 1 | 2 | 3 | 4 | 5;
    return { raw: trimmed, kind: "zone", zone: value, level: value };
  }
  const percent = PERCENT_RE.exec(trimmed);
  if (percent) {
    return {
      raw: trimmed, kind: "percent", zone: null,
      level: percentLevel(Number(percent[1]), percent[2].toUpperCase()),
    };
  }
  if (/\bCSS\b/i.test(trimmed)) return { raw: trimmed, kind: "css", zone: null, level: null };
  if (/\bPACE\b/i.test(trimmed) || /\/\s*(?:KM|100M)\b/i.test(trimmed)) {
    return { raw: trimmed, kind: "pace", zone: null, level: null };
  }
  if (/\b(?:HR|BPM)\b/i.test(trimmed)) return { raw: trimmed, kind: "hr", zone: null, level: null };
  if (/\d+(?:\.\d+)?\s*(?:[-–—]\s*\d+(?:\.\d+)?\s*)?(?:W|WATTS)\b/i.test(trimmed)) {
    return { raw: trimmed, kind: "power", zone: null, level: null };
  }
  return { raw: trimmed, kind: "unknown", zone: null, level: null };
}

function parseStep(text: string, sport: string): WorkoutStage | null {
  const match = QUANTITY_RE.exec(text);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount)) return null;
  const unit = match[2].toLowerCase();
  const targetText = match[3].trim();
  const target = targetText ? parseWorkoutTarget(targetText) : null;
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
    kind: "step", raw: text, role: target?.kind === "rest" ? "recovery" : "work",
    durationSec, distanceM, target,
  };
}

function sumDuration(children: WorkoutStage[]): number | null {
  let total = 0;
  for (const child of children) {
    if (child.durationSec == null) return null;
    total += child.durationSec;
  }
  return total;
}

function parseSequence(text: string, sport: string): WorkoutStage[] | null {
  const repeat = REPEAT_RE.exec(text);
  if (repeat) {
    const count = Number(repeat[1]);
    if (!Number.isInteger(count) || count < 1) return null;
    const inner = repeat[2].trim();
    if (!inner) return null;
    const parts = splitTopLevel(inner);
    const children: WorkoutStage[] = [];
    for (const part of parts.length > 1 ? parts : [inner]) {
      const parsed = parseSequence(part, sport);
      if (!parsed) return null;
      children.push(...parsed);
    }
    if (!children.length) return null;
    const childDuration = sumDuration(children);
    return [{
      kind: "repeat", raw: text, role: "work",
      durationSec: childDuration == null ? null : childDuration * count,
      distanceM: null, target: null, repeat: count, children,
    }];
  }
  const parts = splitTopLevel(text);
  if (parts.length > 1) {
    const combined: WorkoutStage[] = [];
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

function roleRank(target: WorkoutTarget | null): number | null {
  if (!target || target.kind === "rest" || target.kind === "open" || target.kind === "unknown") return null;
  if (target.level != null) return target.level;
  return 2;
}

function assignRoles(stage: WorkoutStage): void {
  if (stage.kind === "step") {
    stage.role = stage.target?.kind === "rest" ? "recovery" : "work";
    return;
  }
  const children = stage.children ?? [];
  children.forEach(assignRoles);
  const direct = children.filter(child => child.kind === "step" && child.target?.kind !== "rest");
  const ranks = direct.map(child => roleRank(child.target));
  if (ranks.length > 0 && ranks.every(rank => rank != null)) {
    const max = Math.max(...ranks.map(rank => rank!));
    direct.forEach((child, index) => {
      const rank = ranks[index]!;
      child.role = max >= 2 && rank === max ? "work" : "recovery";
    });
  } else if (ranks.length > 0) {
    direct.forEach(child => { child.role = "step"; });
  }
}

function hasMissingTarget(stages: WorkoutStage[]): boolean {
  return stages.some(stage => stage.kind === "repeat"
    ? hasMissingTarget(stage.children ?? [])
    : !stage.target || stage.target.kind === "unknown" && !stage.target.raw);
}

export function parseWorkoutStructure(dsl: string | null | undefined, sport = ""): WorkoutStructure {
  const lines = (dsl ?? "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map(line => line.trim().replace(/^-+\s*/, "").trim())
    .filter(Boolean);
  const stages: WorkoutStage[] = [];
  const unparsed: string[] = [];
  for (const line of lines) {
    const parsed = parseSequence(line, sport.toLowerCase());
    if (!parsed) {
      unparsed.push(line);
      continue;
    }
    parsed.forEach(assignRoles);
    stages.push(...parsed);
  }
  const missing = hasMissingTarget(stages);
  return {
    stages, unparsed,
    complete: stages.length > 0 && unparsed.length === 0 && !missing,
    hasMissingTarget: missing,
  };
}

export function flattenWorkoutStages(stages: WorkoutStage[]): FlatStage[] {
  const out: FlatStage[] = [];
  function walk(list: WorkoutStage[], repeatIndex: number | null, repeatCount: number | null) {
    for (const stage of list) {
      if (stage.kind === "repeat") {
        const count = stage.repeat ?? 0;
        for (let index = 1; index <= count; index += 1) {
          walk(stage.children ?? [], index, count);
        }
      } else {
        out.push({ stage, repeatIndex, repeatCount });
      }
    }
  }
  walk(stages, null, null);
  return out;
}

function formatSeconds(seconds: number, units: { hour: string; minute: string; sec: string }): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${total} ${units.sec}`;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  const parts: string[] = [];
  if (hours) parts.push(`${hours} ${units.hour}`);
  if (minutes) parts.push(`${minutes} ${units.minute}`);
  if (rest) parts.push(`${rest} ${units.sec}`);
  return parts.join(" ");
}

function formatMeters(meters: number, units: { km: string; m: string }): string {
  if (meters >= 1000) {
    const km = meters / 1000;
    return `${Number.isInteger(km) ? km : km.toFixed(1)} ${units.km}`;
  }
  return `${Math.round(meters)} ${units.m}`;
}

function useStageCopy() {
  const { t } = useTranslation();
  const units = {
    hour: t("unit.hour"), minute: t("unit.minute"), sec: t("unit.sec"),
    km: t("unit.km"), m: t("unit.m"),
  };
  const quantity = (stage: WorkoutStage) => {
    if (stage.durationSec != null) return formatSeconds(stage.durationSec, units);
    if (stage.distanceM != null) return formatMeters(stage.distanceM, units);
    return t("today.structureNoDuration");
  };
  const role = (value: WorkoutStageRole) => value === "recovery"
    ? t("today.structureRecovery")
    : value === "work" ? t("today.structureWork") : t("today.structureSegment");
  const target = (item: WorkoutTarget | null) => {
    if (!item || !item.raw) return t("today.structureNoTarget");
    if (item.kind === "rest") return t("today.structureRecovery");
    return item.raw;
  };
  const summary = (stage: WorkoutStage, includeRole = false): string => {
    if (stage.kind === "repeat") {
      const inner = (stage.children ?? []).map(child => summary(child, true)).join(" / ");
      return `${stage.repeat ?? 1} × (${inner})`;
    }
    const parts = [quantity(stage), target(stage.target)];
    if (includeRole && stage.role !== "step" && stage.target?.kind !== "rest") {
      parts.push(`· ${role(stage.role)}`);
    }
    return parts.filter(Boolean).join(" ");
  };
  return { quantity, role, target, summary };
}

function chartSegmentStyle(stage: WorkoutStage) {
  const isRest = stage.target?.kind === "rest" || stage.role === "recovery";
  const level = isRest ? null : stage.target?.level ?? null;
  const known = level != null;
  return {
    flexGrow: Math.max(1, stage.durationSec ?? 1),
    flexBasis: 0,
    minWidth: 3,
    borderRadius: 3,
    height: `${isRest ? 22 : known ? ZONE_HEIGHT[level] : 48}%`,
    background: isRest ? "var(--eh-ok-muted)" : known ? ZONE_COLOR[level] : "transparent",
    border: known || isRest ? "0" : "1px dashed var(--eh-ink-3)",
    opacity: isRest ? 0.65 : 1,
  };
}

export function WorkoutStructureSummary({ structure }: { structure: WorkoutStructure }) {
  const { t } = useTranslation();
  const { summary } = useStageCopy();
  const stages = structure.stages;
  if (!stages.length) {
    return <div className="today-structure mt-2 rounded-lg border border-[var(--eh-border)] bg-[var(--eh-subtle)] p-2.5 text-xs leading-relaxed text-[var(--eh-ink-2)]">
      <p className="font-medium text-[var(--eh-ink)]">{t("today.structurePlan")}</p>
      <p>{t("today.structureEmpty")}</p>
      {structure.unparsed.length > 0 && <p className="mt-1 [overflow-wrap:anywhere]">{t("today.structureUnparsed")}: {structure.unparsed.join(" · ")}</p>}
    </div>;
  }
  const flat = flattenWorkoutStages(stages);
  const allTimed = flat.length > 0 && flat.every(item => item.stage.durationSec != null && item.stage.durationSec > 0);
  const labels = stages.map(stage => summary(stage));
  const knownLevels = Array.from(new Set(flat
    .map(item => item.stage.target?.level ?? null)
    .filter((level): level is 1 | 2 | 3 | 4 | 5 => level != null)));
  const hasRest = flat.some(item => item.stage.target?.kind === "rest" || item.stage.role === "recovery");
  const hasOther = flat.some(item => {
    const level = item.stage.target?.level ?? null;
    return item.stage.target?.kind !== "rest" && item.stage.role !== "recovery" && level == null;
  });
  const chartAria = `${t("today.structurePlan")}: ${labels.join(" → ")}`;
  return <div className="today-structure mt-2 space-y-2 rounded-lg border border-[var(--eh-border)] bg-[var(--eh-subtle)] p-2.5 text-xs leading-relaxed">
    <p className="font-medium text-[var(--eh-ink)]">{t("today.structurePlan")}</p>
    <ol className="flex flex-wrap items-center gap-1.5 text-[var(--eh-ink-2)]" aria-label={t("today.structureStagesAria")}>
      {stages.map((stage, index) => <li key={index}
        className="inline-flex max-w-full items-center rounded-md border border-[var(--eh-border)] bg-[var(--eh-bg)] px-1.5 py-0.5 [overflow-wrap:anywhere]">
        <span className="mr-1 text-[var(--eh-ink-3)]">{index + 1}.</span>
        <span className="font-medium text-[var(--eh-ink)]">{summary(stage)}</span>
      </li>)}
    </ol>
    {allTimed && <div className="space-y-1">
      <div className="lib-profile-bars today-structure-chart" role="img" aria-label={chartAria}
        style={{ height: "2.25rem", alignItems: "flex-end" }}>
        {flat.map((item, index) => <span key={index} className="today-structure-seg lib-profile-seg"
          aria-hidden="true" title={summary(item.stage, true)}
          data-role={item.stage.role} data-level={item.stage.target?.level ?? ""}
          style={chartSegmentStyle(item.stage)} />)}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--eh-ink-2)]">
        <span>{t("today.structureChartHint")}</span>
        {knownLevels.map(level => <span key={level} className="inline-flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-sm" style={{ background: ZONE_COLOR[level] }} aria-hidden="true" />
          {`Z${level}`}
        </span>)}
        {hasRest && <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-sm opacity-65" style={{ background: "var(--eh-ok-muted)" }} aria-hidden="true" />
          {t("today.structureRecovery")}
        </span>}
        {hasOther && <span className="inline-flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-sm border border-dashed border-[var(--eh-ink-3)]" aria-hidden="true" />
          {t("today.structureOtherTarget")}
        </span>}
      </div>
    </div>}
    {!allTimed && <p className="text-[11px] text-[var(--eh-ink-2)]">{t("today.structureNoChart")}</p>}
    {structure.unparsed.length > 0 && <p className="text-[11px] text-[var(--eh-warn)]">
      {t("today.structurePartial")}: {structure.unparsed.join(" · ")}
    </p>}
    {structure.hasMissingTarget && <p className="text-[11px] text-[var(--eh-warn)]">{t("today.structureMissingTarget")}</p>}
  </div>;
}

export function WorkoutStructureStages({ structure }: { structure: WorkoutStructure }) {
  const { t } = useTranslation();
  const { quantity, role, target } = useStageCopy();
  const flat = flattenWorkoutStages(structure.stages);
  if (!flat.length) {
    return <p className="text-sm text-[var(--eh-ink-2)]">{t("today.structureEmpty")}</p>;
  }
  return <ol className="today-stage-list space-y-1.5" aria-label={t("today.structureAllStagesAria")}>
    {flat.map((item, index) => <li key={index}
      className="flex flex-wrap items-baseline gap-x-2 gap-y-1 rounded-lg border border-[var(--eh-border)] bg-[var(--eh-bg)] px-2.5 py-1.5 text-xs">
      <span className="text-[var(--eh-ink-3)] tabular-nums">{index + 1}.</span>
      <span className="font-medium text-[var(--eh-ink)] tabular-nums">{quantity(item.stage)}</span>
      <span className="rounded-md bg-[var(--eh-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--eh-ink-2)]">
        {role(item.stage.role)}
      </span>
      <span className="text-[var(--eh-ink-2)] [overflow-wrap:anywhere]">
        {item.stage.target ? target(item.stage.target) : t("today.structureNoTarget")}
      </span>
      {item.repeatIndex != null && item.repeatCount != null && <span className="ml-auto text-[11px] text-[var(--eh-ink-3)] tabular-nums">
        {item.repeatIndex}/{item.repeatCount}
      </span>}
    </li>)}
  </ol>;
}
