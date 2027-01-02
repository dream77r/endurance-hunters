import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ScienceCard } from "../api";
import type { Week } from "./TrainingWeek";
import { applyTemplateChannel, targetChannelsForSport } from "../workoutTemplates";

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

export function WorkoutPurpose({ item, week, day, templates = [], science = [], embedded = false }: {
  item: Item; week?: Week; day?: string; templates?: Item[]; science?: ScienceCard[]; embedded?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [scienceOpen, setScienceOpen] = useState(false);
  const scienceId = "workout-science-" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const template = templateFor(item, templates);
  const kind = categoryFor(template ?? item);
  const key = "purpose." + kind;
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
  function weeklyRole() {
    if (!scheduled) return null;
    const duration = item.duration_sec;
    if (kind === "endurance" && timed && others.length && duration != null &&
        others.every(s => s.duration_sec != null && s.duration_sec < duration)) return "long";
    if (easy.includes(kind) && peerKinds.some(k => hard.includes(k))) return "support";
    if (hard.includes(kind) && peerKinds.some(k => easy.includes(k))) return "quality";
    if (easy.includes(kind) && plan?.goal === "speed") return "baseSpeed";
    if (hard.includes(kind) && plan?.goal === "endurance") return "speedEndurance";
    if (kind === "endurance" && plan?.goal === "endurance") return "baseEndurance";
    if (kind === "strength" && plan?.goal === "strength_power") return "strengthFocus";
    if (kind === "test") return "testRole";
    if (kind === "brick") return "brickRole";
    if (kind === "strength") {
      if (peerKinds.length) return "strengthRole";
      return complete ? "onlyStrength" : "strengthBase";
    }
    if (!peerKinds.length) return complete && (hard.includes(kind) || easy.includes(kind))
      ? (hard.includes(kind) ? "onlyHard" : "onlyEasy") : "partWeek";
    if (easy.includes(kind)) return peerKinds.some(k => hard.includes(k)) ? "support" : "easyWeek";
    if (hard.includes(kind)) return peerKinds.some(k => easy.includes(k)) ? "quality" : "hardWeek";
    return "partWeek";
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
  const why = kind === "threshold" && item.sport === "cycling"
    ? t("purpose.bikeThreshold") : template?.summary || t(key + ".why");
  const goal = plan?.goal && i18n.exists("goal." + plan.goal) ? plan.goal : null;
  const goalGroup = GOAL_GROUPS[kind] ?? "custom";
  const goalKey = goal ? `purpose.goal.${goal}.${goalGroup}` : null;
  const goalReason = goalKey && i18n.exists(goalKey) ? t(goalKey) : t("purpose.goalFallback");
  const fields = [
    ["why", why],
    ["qualities", t(key + ".qualities")],
    ["before", t(key + ".before")],
    ["during", t(key + ".during")],
    ["after", t(key + ".after")],
    ["focus", t(key + ".focus")],
  ] as const;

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
      {role && <p className="mt-2"><span className="font-semibold">{t("purpose.role")}:</span> {t("purpose." + role)}</p>}
      {goal && <p><span className="font-semibold">{t("purpose.goalLink")}:</span> {t("goal." + goal)}. {goalReason}</p>}
    </header>}
    <dl className="space-y-2">
      {fields.map(([field, value]) => <div key={field}>
        <dt className="font-semibold">{t("purpose." + field)}</dt>
        <dd>{value}</dd>
      </div>)}
    </dl>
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
