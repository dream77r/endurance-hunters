import type { WorkoutCompliance } from "./components/TrainingWeek";
import {
  formatLoadDistance,
  formatLoadDuration,
  formatWattsValue,
  segmentTargetLabel,
  type LoadFormatUnits,
  type LoadSegment,
  type LoadZone,
} from "./workoutLoad";

export type Translate = (key: string, options?: Record<string, unknown>) => string;

export type RepeatGroup = {
  count: number;
  first: LoadSegment[];
  work: LoadSegment[];
  recovery: LoadSegment[];
};

export type WorkoutShape = {
  timed: boolean;
  totalDurationSec: number | null;
  totalDistanceM: number | null;
  repeats: RepeatGroup[];
  topLevel: LoadSegment[];
  aerobic: LoadSegment | null;
  aerobicIndex: number;
  firstRepeatIndex: number;
  lastRepeatIndex: number;
  zones: LoadZone[];
  hasPowerTargets: boolean;
  hasPaceTargets: boolean;
  hasUnknownTargets: boolean;
  unknownTargets: string[];
  workSegments: LoadSegment[];
  longestWork: LoadSegment | null;
};

function collectRepeats(segments: LoadSegment[]): RepeatGroup[] {
  const blocks: RepeatGroup[] = [];
  let current: { count: number; first: LoadSegment[] } | null = null;
  let lastRepeatIndex = 0;
  const flush = () => {
    if (!current) return;
    const work = current.first.filter(segment => !segment.recovery && segment.targetKind !== "rest");
    const recovery = current.first.filter(segment => segment.recovery || segment.targetKind === "rest");
    if (work.length || recovery.length) {
      blocks.push({ count: current.count, first: current.first, work, recovery });
    }
    current = null;
    lastRepeatIndex = 0;
  };
  for (const segment of segments) {
    const repeated = segment.repeatCount != null && segment.repeatCount > 1;
    if (!repeated) { flush(); continue; }
    const repeatIndex = segment.repeatIndex ?? 0;
    if (!current || current.count !== segment.repeatCount || (repeatIndex === 1 && lastRepeatIndex > 1)) {
      flush();
      current = { count: segment.repeatCount!, first: [] };
    }
    if (current && repeatIndex === 1) current.first.push(segment);
    lastRepeatIndex = repeatIndex;
  }
  flush();
  return blocks;
}

function longest(segments: LoadSegment[]): LoadSegment | null {
  return segments.reduce<LoadSegment | null>((best, segment) => {
    if (segment.durationSec == null) return best;
    if (best == null || segment.durationSec > (best.durationSec ?? 0)) return segment;
    return best;
  }, null);
}

export function analyzeWorkout(segments: LoadSegment[]): WorkoutShape {
  const timed = segments.every(segment => segment.durationSec != null && segment.durationSec > 0);
  const measured = !timed && segments.every(segment => segment.distanceM != null && segment.distanceM > 0);
  const totalDurationSec = timed
    ? segments.reduce((sum, segment) => sum + segment.durationSec!, 0)
    : null;
  const totalDistanceM = measured
    ? segments.reduce((sum, segment) => sum + segment.distanceM!, 0)
    : null;
  const repeats = collectRepeats(segments);
  const repeatedSegments = segments.filter(segment => segment.repeatCount != null && segment.repeatCount > 1);
  const firstRepeatIndex = repeatedSegments.length ? segments.indexOf(repeatedSegments[0]) : -1;
  const lastRepeatIndex = repeatedSegments.length
    ? segments.indexOf(repeatedSegments[repeatedSegments.length - 1])
    : -1;
  const topLevel = segments.filter(segment => !(segment.repeatCount != null && segment.repeatCount > 1));
  const aerobicCandidates = topLevel.filter(segment =>
    !segment.recovery && segment.targetKind !== "rest" && segment.zone != null && segment.zone <= 2);
  const aerobic = longest(aerobicCandidates);
  const zones = Array.from(new Set(
    segments
      .filter(segment => !segment.recovery && segment.targetKind !== "rest")
      .map(segment => segment.zone)
      .filter((zone): zone is LoadZone => zone != null),
  )).sort() as LoadZone[];
  const workSegments = segments.filter(segment => !segment.recovery && segment.targetKind !== "rest");
  const unknownTargets = Array.from(new Set(
    segments
      .filter(segment => segment.targetKind === "unknown" && segment.targetRaw
        && !["rest", "open"].includes(segment.targetRaw.toLowerCase()))
      .map(segment => segment.targetRaw),
  ));
  return {
    timed,
    totalDurationSec,
    totalDistanceM,
    repeats,
    topLevel,
    aerobic,
    aerobicIndex: aerobic ? segments.indexOf(aerobic) : -1,
    firstRepeatIndex,
    lastRepeatIndex,
    zones,
    hasPowerTargets: segments.some(segment => segment.powerWatts != null || segment.powerRangeWatts != null),
    hasPaceTargets: segments.some(segment => segment.targetKind === "pace" || segment.targetKind === "css"),
    hasUnknownTargets: unknownTargets.length > 0,
    unknownTargets,
    workSegments,
    longestWork: longest(workSegments),
  };
}

export type GuideField = {
  field: "why" | "qualities" | "before" | "during" | "after" | "plan" | "result" | "focus";
  text: string;
};

function capitalized(text: string): string {
  return text ? text[0].toLocaleUpperCase() + text.slice(1) : text;
}

function buildUnits(t: Translate): LoadFormatUnits {
  return {
    hour: t("unit.hour"),
    minute: t("unit.minute"),
    sec: t("unit.sec"),
    km: t("unit.km"),
    m: t("unit.m"),
    watt: t("today.loadWattUnit"),
  };
}

function targetPhrase(segment: LoadSegment, units: LoadFormatUnits, t: Translate): string {
  if (segment.targetKind === "rest") return t("today.loadRestWord");
  return segmentTargetLabel(segment, units.watt) || segment.targetRaw || t("today.loadNoZone");
}

function formatMeasure(segment: LoadSegment, units: LoadFormatUnits): string {
  if (segment.durationSec != null) return formatLoadDuration(segment.durationSec, units);
  if (segment.distanceM != null) return formatLoadDistance(segment.distanceM, units);
  return "";
}

function formatBlock(segment: LoadSegment, units: LoadFormatUnits, t: Translate): string {
  return [formatMeasure(segment, units), targetPhrase(segment, units, t)].filter(Boolean).join(" ");
}

function repeatPhrase(group: RepeatGroup, units: LoadFormatUnits, t: Translate): string {
  const work = group.work.map(segment => formatBlock(segment, units, t)).join(" + ")
    || group.recovery.map(segment => formatBlock(segment, units, t)).join(" + ");
  const recovery = group.work.length
    ? group.recovery.map(segment => formatBlock(segment, units, t)).join(" + ")
    : "";
  if (recovery) {
    return t("purpose.repeatWithRecovery", { count: group.count, work, recovery });
  }
  return t("purpose.repeat", { count: group.count, work });
}

function structureLine(shape: WorkoutShape, segments: LoadSegment[], units: LoadFormatUnits, t: Translate): string {
  const parts: string[] = [];
  const seen = new Set<RepeatGroup>();
  for (const segment of segments) {
    if (segment.repeatCount != null && segment.repeatCount > 1) {
      if (segment.repeatIndex !== 1) continue;
      const group = shape.repeats.find(item => item.first[0] === segment);
      if (!group || seen.has(group)) continue;
      seen.add(group);
      parts.push(repeatPhrase(group, units, t));
    } else {
      parts.push(formatBlock(segment, units, t));
    }
  }
  return parts.join(" → ");
}

function qualitiesText(shape: WorkoutShape, sport: string, t: Translate): string | null {
  const values: string[] = [];
  const add = (value: string) => { if (!values.includes(value)) values.push(value); };
  if (shape.zones.includes(2)) add(t("purpose.qualityTerms.aerobic"));
  if (shape.zones.includes(3)) add(t("purpose.qualityTerms.tempo"));
  if (shape.zones.includes(4)) add(t("purpose.qualityTerms.threshold"));
  if (shape.zones.includes(5)) add(t("purpose.qualityTerms.fast"));
  const repeatedPower = shape.repeats.some(group => group.work.some(segment =>
    segment.powerWatts != null || segment.powerRangeWatts != null));
  if (repeatedPower) {
    add(sport === "cycling" ? t("purpose.qualityTerms.powerBike")
      : sport === "running" || sport === "swimming" ? t("purpose.qualityTerms.speed")
        : t("purpose.qualityTerms.work"));
  } else if (shape.hasPowerTargets) {
    add(t("purpose.qualityTerms.power"));
  }
  const repeatedPace = shape.repeats.some(group => group.work.some(segment =>
    segment.targetKind === "pace" || segment.targetKind === "css"));
  if (repeatedPace) {
    add(t("purpose.qualityTerms.speed"));
  } else if (shape.hasPaceTargets) {
    add(t("purpose.qualityTerms.pace"));
  }
  if (!values.length && shape.zones.includes(1)) add(t("purpose.qualityTerms.recovery"));
  return values.length ? capitalized(values.join(", ")) : null;
}

function whyText(shape: WorkoutShape, templateSummary: string | undefined, units: LoadFormatUnits, t: Translate): string | null {
  if (templateSummary) return templateSummary;
  if (shape.repeats.length) {
    const aerobic = shape.aerobic;
    if (aerobic?.zone != null && aerobic.durationSec != null) {
      const zone = `Z${aerobic.zone}`;
      const duration = formatLoadDuration(aerobic.durationSec, units);
      const after = shape.aerobicIndex > shape.lastRepeatIndex;
      return t(after ? "purpose.whyIntervalsAerobicAfter" : "purpose.whyIntervalsAerobicBefore", { zone, duration });
    }
    return t("purpose.whyIntervals");
  }
  if (shape.hasUnknownTargets && !shape.hasPowerTargets && !shape.hasPaceTargets && shape.zones.length === 0) {
    const target = shape.unknownTargets.join(", ");
    const main = shape.longestWork;
    if (main) {
      return t("purpose.whyUnknownTarget", {
        target,
        duration: formatMeasure(main, units),
      });
    }
    return t("purpose.whyUnknownTargetShort", { target });
  }
  const main = shape.longestWork;
  if (main) {
    const block = formatBlock(main, units, t);
    if (shape.zones.length === 1 && shape.zones[0] <= 2 && main.zone != null) {
      return t("purpose.whyAerobicContinuous", { zone: `Z${main.zone}`, duration: formatMeasure(main, units) });
    }
    if (main.zone != null) {
      return t("purpose.whyZoneContinuous", {
        zone: `Z${main.zone}`,
        duration: formatMeasure(main, units),
        quality: t(`purpose.zone.${main.zone}`),
      });
    }
    return t("purpose.whyTargetContinuous", { block });
  }
  return null;
}

function beforeText(shape: WorkoutShape, segments: LoadSegment[], units: LoadFormatUnits, t: Translate): string | null {
  if (shape.repeats.length) {
    const prefix = segments.slice(0, shape.firstRepeatIndex).filter(segment => segment.targetKind !== "rest");
    if (prefix.length) {
      return t("purpose.beforeIntervals", { blocks: prefix.map(segment => formatBlock(segment, units, t)).join(", ") });
    }
    return t("purpose.beforeNoWarmup", { sets: shape.repeats.map(group => repeatPhrase(group, units, t)).join("; ") });
  }
  const first = segments.find(segment => segment.targetKind !== "rest") ?? segments[0];
  return first ? t("purpose.beforeContinuous") : null;
}

function duringText(shape: WorkoutShape, units: LoadFormatUnits, t: Translate): string | null {
  if (shape.repeats.length) {
    const sets = shape.repeats.map(group => repeatPhrase(group, units, t)).join("; ");
    let text = t("purpose.duringIntervals", { sets });
    const aerobic = shape.aerobic;
    if (aerobic?.zone != null && aerobic.durationSec != null) {
      text += " " + t("purpose.duringAerobic", {
        zone: `Z${aerobic.zone}`,
        duration: formatLoadDuration(aerobic.durationSec, units),
      });
    }
    return text;
  }
  const main = shape.longestWork;
  return main ? t("purpose.duringContinuous", { block: formatBlock(main, units, t) }) : null;
}

function afterText(shape: WorkoutShape, units: LoadFormatUnits, t: Translate): string | null {
  if (shape.repeats.length) {
    const aerobic = shape.aerobic;
    if (aerobic?.zone != null && aerobic.durationSec != null) {
      return t("purpose.afterIntervalsAerobic", {
        zone: `Z${aerobic.zone}`,
        duration: formatLoadDuration(aerobic.durationSec, units),
      });
    }
    return t("purpose.afterIntervals");
  }
  const main = shape.longestWork;
  return main ? t("purpose.afterContinuous", { block: formatBlock(main, units, t) }) : null;
}

function focusText(shape: WorkoutShape, units: LoadFormatUnits, t: Translate): string | null {
  if (shape.repeats.length) {
    const targets = Array.from(new Set(shape.repeats.flatMap(group =>
      group.work.map(segment => formatBlock(segment, units, t))))).join(", ");
    const aerobic = shape.aerobic;
    if (aerobic?.zone != null && aerobic.durationSec != null) {
      return t("purpose.focusTargetsAerobic", {
        targets,
        zone: `Z${aerobic.zone}`,
        duration: formatLoadDuration(aerobic.durationSec, units),
      });
    }
    return targets ? t("purpose.focusTargets", { targets }) : null;
  }
  const main = shape.longestWork;
  if (!main || main.targetKind === "unknown" || main.targetKind === "open") return null;
  return t("purpose.focusContinuous", { block: formatBlock(main, units, t) });
}

function planText(shape: WorkoutShape, segments: LoadSegment[], durationSec: number | null | undefined, units: LoadFormatUnits, t: Translate): string | null {
  if (!shape.totalDurationSec && !shape.totalDistanceM) return null;
  const structure = structureLine(shape, segments, units, t);
  if (!structure) return null;
  const parts = [t("purpose.planStructure", { structure })];
  if (shape.totalDurationSec != null) {
    const steps = formatLoadDuration(shape.totalDurationSec, units);
    if (durationSec != null && Math.abs(durationSec - shape.totalDurationSec) >= 1) {
      parts.push(t("purpose.planMismatch", { steps, plan: formatLoadDuration(durationSec, units) }));
    } else {
      parts.push(t("purpose.planSum", { steps }));
    }
  } else if (shape.totalDistanceM != null) {
    parts.push(t("purpose.planSum", { steps: formatLoadDistance(shape.totalDistanceM, units) }));
  }
  return parts.join(" ");
}

function meanResult(segments: LoadSegment[], compliance: WorkoutCompliance, units: LoadFormatUnits, t: Translate): string | null {
  if (compliance.steps.length !== segments.length) return null;
  const metric = compliance.channel === "power" ? "power" : compliance.channel === "hr" ? "hr" : null;
  if (!metric) return null;
  const unit = metric === "power" ? units.watt : t("unit.bpm");
  const pairs = segments.map((segment, index) => ({ segment, step: compliance.steps[index] }));
  const repeatedWork = pairs.filter(pair =>
    (pair.segment.repeatCount ?? 0) > 1
    && !pair.segment.recovery
    && pair.segment.targetKind !== "rest"
    && pair.step.mean_value != null);
  let selected = repeatedWork;
  if (!selected.length) {
    const longestPair = pairs
      .filter(pair => !pair.segment.recovery && pair.segment.targetKind !== "rest" && pair.step.mean_value != null)
      .reduce<typeof pairs[number] | null>((best, pair) => {
        if (pair.segment.durationSec == null) return best;
        if (!best || pair.segment.durationSec > (best.segment.durationSec ?? 0)) return pair;
        return best;
      }, null);
    selected = longestPair ? [longestPair] : [];
  }
  if (!selected.length) return null;
  const groups = new Map<string, { total: number; count: number }>();
  for (const pair of selected) {
    const key = formatBlock(pair.segment, units, t);
    const current = groups.get(key) ?? { total: 0, count: 0 };
    current.total += pair.step.mean_value!;
    current.count += 1;
    groups.set(key, current);
  }
  const values = Array.from(groups.entries()).map(([block, value]) => {
    const mean = value.total / value.count;
    const formatted = metric === "power" ? formatWattsValue(mean) : String(Math.round(mean));
    return t("purpose.meanEntry", { block, value: `${formatted} ${unit}` });
  }).join("; ");
  return t(metric === "power" ? "purpose.resultMeanPower" : "purpose.resultMeanHr", { values });
}

function resultText(segments: LoadSegment[], compliance: WorkoutCompliance | null | undefined, units: LoadFormatUnits, t: Translate): string | null {
  if (!compliance) return null;
  const hasStepData = compliance.steps.some(step => step.status !== "no_data");
  const actual = compliance.actual_duration_sec != null
    ? formatLoadDuration(compliance.actual_duration_sec, units)
    : null;
  if (!hasStepData) {
    return actual ? t("purpose.resultNoSteps", { actual }) : null;
  }
  const parts: string[] = [];
  if (actual && compliance.planned_duration_sec != null) {
    parts.push(t("purpose.resultDuration", {
      actual,
      planned: formatLoadDuration(compliance.planned_duration_sec, units),
    }));
  }
  if (compliance.work_intervals_total > 0 && compliance.work_intervals_hit != null) {
    let text = t("purpose.resultIntervals", {
      hit: compliance.work_intervals_hit,
      total: compliance.work_intervals_total,
    });
    if ((compliance.work_intervals_partial ?? 0) > 0) {
      text += " " + t("purpose.resultPartial", { partial: compliance.work_intervals_partial });
    }
    parts.push(text);
  }
  if (compliance.target_pct != null && compliance.channel !== "duration_only") {
    parts.push(t("purpose.resultTarget", {
      channel: t(`today.complianceChannel_${compliance.channel}`),
      pct: Math.round(compliance.target_pct),
    }));
  }
  const mean = meanResult(segments, compliance, units, t);
  if (mean) parts.push(mean);
  return parts.length ? parts.join(" ") : null;
}

function doneFocusText(shape: WorkoutShape, segments: LoadSegment[], compliance: WorkoutCompliance | null | undefined, units: LoadFormatUnits, t: Translate): string | null {
  if (!compliance) return null;
  const hasStepData = compliance.steps.some(step => step.status !== "no_data");
  if (!hasStepData) return null;
  const nonHit: string[] = [];
  if (compliance.steps.length === segments.length) {
    compliance.steps.forEach((step, index) => {
      if (step.status !== "partial" && step.status !== "missed") return;
      const segment = segments[index];
      if (!segment || segment.targetKind === "rest") return;
      const block = formatBlock(segment, units, t);
      if (!nonHit.includes(block)) nonHit.push(block);
    });
  }
  if (nonHit.length) {
    return t("purpose.focusDoneMissed", { targets: nonHit.slice(0, 3).join(", ") });
  }
  if (compliance.steps.some(step => step.status === "no_data")) return null;
  const aerobic = shape.aerobic;
  if (aerobic?.zone != null && aerobic.durationSec != null) {
    return t("purpose.focusDoneAerobic", {
      zone: `Z${aerobic.zone}`,
      duration: formatLoadDuration(aerobic.durationSec, units),
    });
  }
  return null;
}

export function buildGuideFields({
  segments,
  sport,
  done,
  compliance,
  durationSec,
  templateSummary,
  t,
}: {
  segments: LoadSegment[] | null;
  sport: string;
  done: boolean;
  compliance?: WorkoutCompliance | null;
  durationSec?: number | null;
  templateSummary?: string;
  t: Translate;
}): GuideField[] | null {
  if (!segments?.length) return null;
  const units = buildUnits(t);
  const shape = analyzeWorkout(segments);
  const fields: GuideField[] = [];
  const why = whyText(shape, templateSummary, units, t);
  if (why) fields.push({ field: "why", text: why });
  const qualities = qualitiesText(shape, sport, t);
  if (qualities) fields.push({ field: "qualities", text: qualities });
  if (done) {
    const plan = planText(shape, segments, durationSec, units, t);
    if (plan) fields.push({ field: "plan", text: plan });
    const result = resultText(segments, compliance, units, t);
    if (result) fields.push({ field: "result", text: result });
    const focus = doneFocusText(shape, segments, compliance, units, t);
    if (focus) fields.push({ field: "focus", text: focus });
    return fields;
  }
  const before = beforeText(shape, segments, units, t);
  if (before) fields.push({ field: "before", text: before });
  const during = duringText(shape, units, t);
  if (during) fields.push({ field: "during", text: during });
  const after = afterText(shape, units, t);
  if (after) fields.push({ field: "after", text: after });
  const focus = focusText(shape, units, t);
  if (focus) fields.push({ field: "focus", text: focus });
  return fields;
}
