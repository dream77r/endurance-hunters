import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ScienceCard } from "../api";
import type { Week, WorkoutCompliance } from "./TrainingWeek";
import { applyTemplateChannel, targetChannelsForSport } from "../workoutTemplates";
import { analyzeWorkout, buildGuideFields, type GuideField } from "../workoutGuide";
import { formatLoadDuration, parseWorkoutLoad, type LoadThresholds } from "../workoutLoad";

type Item = {
  sport: string;
  dsl: string;
  name?: string | null;
  alternateName?: string;
  id?: string;
  category?: string;
  summary?: string;
  scienceIds?: string[];
  duration_sec?: number | null;
};

const KINDS = new Set([
  "recovery", "endurance", "tempo", "threshold", "vo2", "sprint",
  "fast", "strength", "brick", "test", "custom",
]);
const GOAL_GROUPS: Record<string, string> = {
  recovery: "easy", endurance: "easy",
  tempo: "hard", threshold: "hard", vo2: "hard", sprint: "hard", fast: "hard",
  strength: "strength", brick: "brick", test: "test",
};

function categoryFor(item: Item) {
  if (item.sport === "strength") return "strength";
  if (item.category) return KINDS.has(item.category) ? item.category : "custom";
  // Only infer a zone when all the work targets explicitly use zones.
  const targets = item.dsl.split(/\n|\/\s*(?=\d)/).filter(line => line.trim());
  if (!targets.length || !targets.every(line => /\b(Z[1-5]|rest)\b/i.test(line))) return "custom";
  const zones = Array.from(item.dsl.matchAll(/\bZ([1-5])\b/gi), m => Number(m[1]));
  if (zones.includes(5)) return "fast";
  return ["custom", "recovery", "endurance", "tempo", "threshold"][Math.max(0, ...zones)];
}

function completeWeek(week: Week | undefined, day: string | undefined) {
  if (!week || !day) return false;
  const base = new Date(day + "T12:00:00Z");
  if (Number.isNaN(base.getTime())) return false;
  const monday = new Date(base);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  for (let index = 0; index < 7; index += 1) {
    const date = new Date(monday);
    date.setUTCDate(monday.getUTCDate() + index);
    const row = week.days?.find(item => item.date === date.toISOString().slice(0, 10));
    if (!row || !Array.isArray(row.planned)) return false;
  }
  return true;
}

function templateFor(item: Item, templates: Item[]) {
  if (item.category) return item;
  return templates.find(template => template.sport === item.sport && !!item.name &&
    (template.name === item.name || template.alternateName === item.name) &&
    targetChannelsForSport(item.sport).some(channel =>
      applyTemplateChannel(template.dsl, item.sport, channel) === item.dsl));
}

type Role = { key: string; options?: Record<string, string> };

export function WorkoutPurpose({
  item,
  week,
  day,
  templates = [],
  science = [],
  embedded = false,
  thresholds,
  done = false,
  compliance = null,
}: {
  item: Item;
  week?: Week;
  day?: string;
  templates?: Item[];
  science?: ScienceCard[];
  embedded?: boolean;
  thresholds?: LoadThresholds;
  done?: boolean;
  compliance?: WorkoutCompliance | null;
}) {
  const { t, i18n } = useTranslation();
  const [scienceOpen, setScienceOpen] = useState(false);
  const scienceId = "workout-science-" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const template = templateFor(item, templates);
  const kind = categoryFor(template ?? item);
  const parsed = parseWorkoutLoad(item.dsl, item.sport, thresholds);
  const shape = parsed ? analyzeWorkout(parsed) : null;
  const guide = buildGuideFields({
    segments: parsed,
    sport: item.sport,
    language: i18n.language,
    done,
    compliance,
    durationSec: item.duration_sec,
    templateSummary: template?.summary,
    t,
  });
  const plan = week?.plan;
  const inPlan = day && plan && (!plan.start || plan.start <= day) && (!plan.end || day <= plan.end);
  const block = inPlan && week?.blocks?.find(b => b.start <= day && day <= b.end);
  const number = inPlan && plan.start ? Math.floor((Date.parse(day) - Date.parse(plan.start)) / 604800000) + 1 : null;
  // Discipline coaches see only part of the plan.
  const sessions = week && (week.role === "owner" || week.role === "head")
    ? week.days.flatMap(d => d.planned.filter(s => s.status !== "skipped")) : [];
  const scheduled = sessions.some(s => s.id === item.id);
  const timed = scheduled && sessions.every(s => s.duration_sec != null);
  const complete = completeWeek(week, day);
  const total = sessions.reduce((sum, s) => sum + (s.duration_sec ?? 0), 0);
  const easy = ["recovery", "endurance"];
  const hard = ["tempo", "threshold", "sprint", "fast", "vo2"];
  const others = sessions.filter(s => s.id !== item.id);
  const peerKinds = others.map(s => categoryFor(templateFor(s, templates) ?? s));
  const mixedStructure = Boolean(
    shape
    && shape.repeats.length > 0
    && shape.aerobic?.zone != null
    && !["strength", "brick", "test"].includes(kind),
  );
  function weeklyRole(): Role | null {
    if (!scheduled) return null;
    const duration = item.duration_sec;
    if (mixedStructure && shape?.aerobic?.zone != null) {
      return { key: "purpose.mixed", options: { zone: `Z${shape.aerobic.zone}` } };
    }
    if (kind === "endurance" && timed && others.length && duration != null &&
        others.every(s => s.duration_sec != null && s.duration_sec < duration)) {
      return { key: "purpose.long" };
    }
    if (easy.includes(kind) && peerKinds.some(k => hard.includes(k))) return { key: "purpose.support" };
    if (hard.includes(kind) && peerKinds.some(k => easy.includes(k))) return { key: "purpose.quality" };
    if (easy.includes(kind) && plan?.goal === "speed") return { key: "purpose.baseSpeed" };
    if (hard.includes(kind) && plan?.goal === "endurance") return { key: "purpose.speedEndurance" };
    if (kind === "endurance" && plan?.goal === "endurance") return { key: "purpose.baseEndurance" };
    if (kind === "strength" && plan?.goal === "strength_power") return { key: "purpose.strengthFocus" };
    if (kind === "test") return { key: "purpose.testRole" };
    if (kind === "brick") return { key: "purpose.brickRole" };
    if (kind === "strength") {
      if (peerKinds.length) return { key: "purpose.strengthRole" };
      return { key: complete ? "purpose.onlyStrength" : "purpose.strengthBase" };
    }
    if (!peerKinds.length) {
      if (!complete || !(hard.includes(kind) || easy.includes(kind))) return null;
      return { key: hard.includes(kind) ? "purpose.onlyHard" : "purpose.onlyEasy" };
    }
    if (easy.includes(kind)) return { key: peerKinds.some(k => hard.includes(k)) ? "purpose.support" : "purpose.easyWeek" };
    if (hard.includes(kind)) return { key: peerKinds.some(k => easy.includes(k)) ? "purpose.quality" : "purpose.hardWeek" };
    return null;
  }
  const role = weeklyRole();
  const related: Record<string, string[]> = {
    strength: ["concurrent_strength"], brick: ["cycle_run_transition"],
    threshold: item.sport === "running" ? ["norwegian_threshold"] : [], custom: [],
  };
  const ids = template?.scienceIds?.length ? template.scienceIds : related[kind] ?? ["seiler_polarized"];
  const cards = science.filter(card => ids.includes(card.id) &&
    (card.id !== "norwegian_threshold" || item.sport === "running"));
  const cyclingIntervals = item.sport === "cycling" && (kind === "threshold" || kind === "vo2");
  const goal = plan?.goal && i18n.exists("goal." + plan.goal) ? plan.goal : null;
  let goalGroup: string | null = GOAL_GROUPS[kind] ?? null;
  if (kind === "custom" && shape) {
    if (mixedStructure) goalGroup = "mixed";
    else if (shape.repeats.length || shape.zones.some(zone => zone >= 3)) goalGroup = "hard";
    else if (shape.zones.length && shape.zones.every(zone => zone <= 2)) goalGroup = "easy";
    else goalGroup = null;
  }
  const goalKey = goal && goalGroup ? `purpose.goal.${goal}.${goalGroup}` : null;
  const goalReason = goalKey && i18n.exists(goalKey) ? t(goalKey) : null;

  const units = {
    hour: t("unit.hour"), minute: t("unit.minute"), sec: t("unit.sec"),
    km: t("unit.km"), m: t("unit.m"),
  };
  const fallbackFields: GuideField[] = [];
  if (guide == null && kind !== "custom") {
    const why = template?.summary || t(`purpose.${kind}.why`);
    fallbackFields.push({ field: "why", text: why });
    fallbackFields.push({ field: "qualities", text: t(`purpose.${kind}.qualities`) });
    if (!done) {
      fallbackFields.push({ field: "before", text: t(`purpose.${kind}.before`) });
      fallbackFields.push({ field: "during", text: t(`purpose.${kind}.during`) });
      fallbackFields.push({ field: "after", text: t(`purpose.${kind}.after`) });
      fallbackFields.push({ field: "focus", text: t(`purpose.${kind}.focus`) });
    }
  }
  if (guide == null && done && compliance?.actual_duration_sec != null) {
    fallbackFields.push({
      field: "result",
      text: t("purpose.resultDurationOnly", {
        actual: formatLoadDuration(compliance.actual_duration_sec, units),
      }),
    });
  }
  const fields = guide ?? fallbackFields;
  const stepDurationSec = shape?.totalDurationSec ?? null;

  const scienceBody = <>
    <p className="wk-hint">{t("purpose.limit")}</p>
    {cyclingIntervals && <div>
      <p>{t("purpose.cyclingStudy")}</p>
      <a className="journal-link" href="https://pubmed.ncbi.nlm.nih.gov/21812820/"
        target="_blank" rel="noopener noreferrer">{t("purpose.cyclingCitation")}</a>
    </div>}
    {cards.map(card => <div key={card.id} className="mt-2">
      <strong>{card.title}</strong>
      <p>{card.summary}</p>
      {card.sources.map((url, index) => <a key={url} className="journal-link mr-3" href={url}
        target="_blank" rel="noopener noreferrer">{t("purpose.source", { number: index + 1 })}</a>)}
    </div>)}
  </>;

  return <section className="my-3 [overflow-wrap:anywhere] space-y-3 rounded-xl border border-[var(--eh-border)] p-4 text-sm leading-relaxed">
    {inPlan && <header className="text-[var(--eh-ink-2)]">
      <p className="font-semibold">{[plan.name, goal && t("goal." + goal)].filter(Boolean).join(" · ")}</p>
      <p>{[number && t("purpose.week", { number }), block && block.name].filter(Boolean).join(" · ")}</p>
      {timed && item.duration_sec != null && total > 0 && <p>{t("purpose.volume", {
        minutes: Math.round(item.duration_sec / 60), total: Math.round(total / 60)
      })}</p>}
      {!done && timed && item.duration_sec != null && stepDurationSec != null
        && Math.abs(item.duration_sec - stepDurationSec) >= 1 && (
        <p>{t("purpose.stepSum", { steps: formatLoadDuration(stepDurationSec, units) })}</p>
      )}
      {role && <p className="mt-2"><span className="font-semibold">{t("purpose.role")}:</span> {t(role.key, role.options)}</p>}
      {goal && <p><span className="font-semibold">{t("purpose.goalLink")}:</span> {t("goal." + goal)}{goalReason ? `. ${goalReason}` : ""}</p>}
    </header>}
    {fields.length > 0 && <dl className="space-y-2">
      {fields.map(({ field, text }) => <div key={field}>
        <dt className="font-semibold">{t(`purpose.${field}`)}</dt>
        <dd>{text}</dd>
      </div>)}
    </dl>}
    {cards.length > 0 || cyclingIntervals ? (embedded ? <div className="border-t border-[var(--eh-border)] pt-2">
      <button type="button" className="cursor-pointer font-semibold" aria-expanded={scienceOpen}
        aria-controls={scienceId} onClick={() => setScienceOpen(open => !open)}>{t("purpose.science")}</button>
      <div id={scienceId} hidden={!scienceOpen}>{scienceBody}</div>
    </div> : <details className="border-t border-[var(--eh-border)] pt-2">
      <summary className="cursor-pointer font-semibold">{t("purpose.science")}</summary>
      {scienceBody}
    </details>) : null}
  </section>;
}
