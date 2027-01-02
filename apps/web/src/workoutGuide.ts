import type { WorkoutCompliance } from "./components/TrainingWeek";
import {
  formatLoadDistance,
  formatLoadDuration,
  segmentPowerLabel,
  segmentTargetLabel,
  type LoadFormatUnits,
  type LoadSegment,
  type LoadZone,
} from "./workoutLoad";

export type Translate = (key: string, options?: Record<string, unknown>) => string;

export type RepeatGroup = {
  count: number;
  startIndex: number;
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
  let current: { count: number; startIndex: number; first: LoadSegment[] } | null = null;
  let lastRepeatIndex = 0;
  const flush = () => {
    if (!current) return;
    const work = current.first.filter(segment => !segment.recovery && segment.targetKind !== "rest");
    const recovery = current.first.filter(segment => segment.recovery || segment.targetKind === "rest");
    if (work.length || recovery.length) {
      blocks.push({
        count: current.count,
        startIndex: current.startIndex,
        first: current.first,
        work,
        recovery,
      });
    }
    current = null;
    lastRepeatIndex = 0;
  };
  for (const [index, segment] of segments.entries()) {
    const repeated = segment.repeatCount != null && segment.repeatCount > 1;
    if (!repeated) { flush(); continue; }
    const repeatIndex = segment.repeatIndex ?? 0;
    if (!current || current.count !== segment.repeatCount || (repeatIndex === 1 && lastRepeatIndex > 1)) {
      flush();
      current = { count: segment.repeatCount!, startIndex: index, first: [] };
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

function russianPlural(value: number, one: string, few: string, many: string): string {
  const mod10 = value % 10;
  const mod100 = value % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function durationWords(seconds: number, language: string): string {
  const total = Math.max(0, Math.round(seconds));
  const russian = language.toLowerCase().startsWith("ru");
  if (russian) {
    if (total < 60) return `${total} ${russianPlural(total, "секунду", "секунды", "секунд")}`;
    const minutes = Math.floor(total / 60);
    const rest = total % 60;
    const main = `${minutes} ${russianPlural(minutes, "минуту", "минуты", "минут")}`;
    return rest
      ? `${main} ${rest} ${russianPlural(rest, "секунду", "секунды", "секунд")}`
      : main;
  }
  if (total < 60) return `${total} ${total === 1 ? "second" : "seconds"}`;
  const minutes = Math.floor(total / 60);
  const rest = total % 60;
  const main = `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  return rest ? `${main} ${rest} ${rest === 1 ? "second" : "seconds"}` : main;
}

const RU_EFFORT_COUNTS = ["", "одного", "двух", "трёх", "четырёх", "пяти", "шести", "семи", "восьми", "девяти", "десяти"];
const EN_EFFORT_COUNTS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

function effortsPhrase(count: number, language: string): string {
  if (language.toLowerCase().startsWith("ru")) {
    if (count === 1) return "одного отрезка";
    const word = RU_EFFORT_COUNTS[count] ?? String(count);
    const noun = count <= 10 ? "отрезков" : russianPlural(count, "отрезка", "отрезков", "отрезков");
    return `${word} ${noun}`;
  }
  if (count === 1) return "one effort";
  const word = EN_EFFORT_COUNTS[count] ?? String(count);
  return `${word} efforts`;
}

function sportKey(sport: string): "cycling" | "running" | "swimming" | "default" {
  const normalized = sport.toLowerCase();
  if (normalized === "cycling" || normalized === "bike") return "cycling";
  if (normalized === "running" || normalized === "run") return "running";
  if (normalized === "swimming" || normalized === "swim") return "swimming";
  return "default";
}

function targetInPhrase(segment: LoadSegment, units: LoadFormatUnits, t: Translate): string {
  const power = segmentPowerLabel(segment, units.watt);
  if (power) return t("purpose.targetPower", { target: power });
  if (segment.zone != null) return t("purpose.targetZone", { target: `Z${segment.zone}` });
  return t("purpose.targetOther", { target: targetPhrase(segment, units, t) });
}

function compareHint(shape: WorkoutShape, t: Translate): string | null {
  if (shape.aerobic) {
    if (shape.hasPowerTargets) return t("purpose.compareAerobicPower");
    if (shape.hasPaceTargets) return t("purpose.compareAerobicPace");
    return t("purpose.compareAerobicGeneric");
  }
  if (shape.repeats.length) return t("purpose.compareIntervals");
  if (!shape.longestWork) return null;
  if (shape.hasPowerTargets) return t("purpose.compareContinuousPower");
  if (shape.hasPaceTargets) return t("purpose.compareContinuousPace");
  return t("purpose.compareContinuousGeneric");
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

function whyText(shape: WorkoutShape, sport: string, language: string, templateSummary: string | undefined, units: LoadFormatUnits, t: Translate): string | null {
  if (templateSummary) return templateSummary;
  if (shape.repeats.length) {
    const aerobic = shape.aerobic;
    if (aerobic?.zone != null && aerobic.durationSec != null) {
      const zone = `Z${aerobic.zone}`;
      const after = shape.aerobicIndex > shape.lastRepeatIndex;
      if (after) {
        const prior = shape.repeats
          .filter(group => group.startIndex < shape.aerobicIndex && group.work.length > 0)
          .at(-1);
        const work = prior && prior.work.length === 1 ? prior.work[0] : null;
        if (prior && work && work.durationSec != null) {
          const key = sportKey(sport);
          return t("purpose.whyAfterEfforts", {
            efforts: effortsPhrase(prior.count, language),
            duration: durationWords(work.durationSec, language),
            target: targetInPhrase(work, units, t),
            aerobicDuration: durationWords(aerobic.durationSec, language),
            verb: t(`purpose.motion.${key}`),
            zone,
            context: t(`purpose.context.${key}`),
          });
        }
        return t("purpose.whyAerobicAfterIntervals", { zone });
      }
      return t("purpose.whyAerobicBeforeIntervals", { zone });
    }
    return t("purpose.whyIntervals");
  }
  if (shape.hasUnknownTargets && !shape.hasPowerTargets && !shape.hasPaceTargets && shape.zones.length === 0) {
    const target = shape.unknownTargets.join(", ");
    const main = shape.longestWork;
    if (main) {
      return t("purpose.whyUnknownTarget", {
        target,
        duration: main.durationSec != null ? durationWords(main.durationSec, language) : formatMeasure(main, units),
      });
    }
    return t("purpose.whyUnknownTargetShort", { target });
  }
  const main = shape.longestWork;
  if (main) {
    const duration = main.durationSec != null ? durationWords(main.durationSec, language) : formatMeasure(main, units);
    if (shape.zones.length === 1 && shape.zones[0] <= 2 && main.zone != null) {
      return t("purpose.whyAerobicContinuous", { zone: `Z${main.zone}`, duration });
    }
    if (main.zone != null) {
      const hasConcreteTarget = main.powerWatts != null || main.powerRangeWatts != null
        || main.targetKind === "pace" || main.targetKind === "css";
      if (hasConcreteTarget) {
        return t("purpose.whyZoneContinuousTarget", {
          zone: `Z${main.zone}`,
          duration,
          target: targetInPhrase(main, units, t),
          quality: t(`purpose.zone.${main.zone}`),
        });
      }
      return t("purpose.whyZoneContinuous", {
        zone: `Z${main.zone}`,
        duration,
        quality: t(`purpose.zone.${main.zone}`),
      });
    }
    return t("purpose.whyTargetContinuous", {
      duration,
      target: main.durationSec != null ? targetPhrase(main, units, t) : formatBlock(main, units, t),
    });
  }
  return null;
}

function beforeText(shape: WorkoutShape, segments: LoadSegment[], t: Translate): string | null {
  if (shape.repeats.length) {
    const prefix = segments.slice(0, shape.firstRepeatIndex).filter(segment => segment.targetKind !== "rest");
    return t(prefix.length ? "purpose.beforeIntervalsPlain" : "purpose.beforeNoWarmup");
  }
  const first = segments.find(segment => segment.targetKind !== "rest") ?? segments[0];
  return first ? t("purpose.beforeContinuous") : null;
}

function duringText(shape: WorkoutShape, t: Translate): string | null {
  if (shape.repeats.length) return t("purpose.duringIntervals");
  return shape.longestWork ? t("purpose.duringContinuous") : null;
}

function afterText(shape: WorkoutShape, t: Translate): string | null {
  return compareHint(shape, t);
}

function focusText(shape: WorkoutShape, t: Translate): string | null {
  if (shape.repeats.length) {
    return t(shape.aerobic ? "purpose.focusIntervalsAerobic" : "purpose.focusIntervals");
  }
  return shape.longestWork ? t("purpose.focusContinuous") : null;
}

function planText(shape: WorkoutShape, durationSec: number | null | undefined, language: string, units: LoadFormatUnits, t: Translate): string | null {
  if (!shape.totalDurationSec && !shape.totalDistanceM) return null;
  if (shape.totalDistanceM != null) {
    return t("purpose.planStepsOnly", { steps: formatLoadDistance(shape.totalDistanceM, units) });
  }
  const stepsSec = shape.totalDurationSec!;
  const steps = durationWords(stepsSec, language);
  if (durationSec == null) return t("purpose.planStepsOnly", { steps });
  const diff = durationSec - stepsSec;
  if (Math.abs(diff) < 1) return t("purpose.planStepsEqual", { steps });
  return t(diff > 0 ? "purpose.planStepsLess" : "purpose.planStepsMore", {
    steps,
    delta: durationWords(Math.abs(diff), language),
  });
}

function resultText(shape: WorkoutShape, compliance: WorkoutCompliance | null | undefined, language: string, t: Translate): string | null {
  if (!compliance) return null;
  const hasStepData = compliance.steps.some(step => step.status !== "no_data");
  const actual = compliance.actual_duration_sec != null
    ? durationWords(compliance.actual_duration_sec, language)
    : null;
  const compare = compareHint(shape, t);
  if (!hasStepData) {
    const parts: string[] = [];
    if (actual) parts.push(t("purpose.resultNoSteps", { actual }));
    if (compare) parts.push(compare);
    return parts.length ? parts.join(" ") : null;
  }
  const parts: string[] = [];
  if (actual) parts.push(t("purpose.resultDurationOnly", { actual }));
  if (compliance.target_pct != null && compliance.channel !== "duration_only") {
    parts.push(t("purpose.resultTarget", {
      channel: t(`today.complianceChannel_${compliance.channel}`),
      pct: Math.round(compliance.target_pct),
    }));
  }
  if (compare) parts.push(compare);
  return parts.length ? parts.join(" ") : null;
}

function doneFocusText(segments: LoadSegment[], compliance: WorkoutCompliance | null | undefined, units: LoadFormatUnits, t: Translate): string | null {
  if (!compliance || compliance.steps.length !== segments.length) return null;
  const nonHit: string[] = [];
  compliance.steps.forEach((step, index) => {
    if (step.status !== "partial" && step.status !== "missed") return;
    const segment = segments[index];
    if (!segment || segment.targetKind === "rest") return;
    const block = formatBlock(segment, units, t);
    if (!nonHit.includes(block)) nonHit.push(block);
  });
  if (!nonHit.length) return null;
  return t("purpose.focusDoneMissed", { targets: nonHit.slice(0, 3).join(", ") });
}

export function buildGuideFields({
  segments,
  sport,
  language,
  done,
  compliance,
  durationSec,
  templateSummary,
  t,
}: {
  segments: LoadSegment[] | null;
  sport: string;
  language: string;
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
  const why = whyText(shape, sport, language, templateSummary, units, t);
  if (why) fields.push({ field: "why", text: why });
  const qualities = qualitiesText(shape, sport, t);
  if (qualities) fields.push({ field: "qualities", text: qualities });
  if (done) {
    const plan = planText(shape, durationSec, language, units, t);
    if (plan) fields.push({ field: "plan", text: plan });
    const result = resultText(shape, compliance, language, t);
    if (result) fields.push({ field: "result", text: result });
    const focus = doneFocusText(segments, compliance, units, t);
    if (focus) fields.push({ field: "focus", text: focus });
    return fields;
  }
  const before = beforeText(shape, segments, t);
  if (before) fields.push({ field: "before", text: before });
  const during = duringText(shape, t);
  if (during) fields.push({ field: "during", text: during });
  const after = afterText(shape, t);
  if (after) fields.push({ field: "after", text: after });
  const focus = focusText(shape, t);
  if (focus) fields.push({ field: "focus", text: focus });
  return fields;
}
