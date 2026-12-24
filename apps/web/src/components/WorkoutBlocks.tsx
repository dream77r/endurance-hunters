import { useTranslation } from "react-i18next";
import { WorkoutTarget } from "./WorkoutTarget";
import { INPUT, SECONDARY_BUTTON } from "../styles";

const blocks = { warmup: "5m Z1", interval: "4x (3m Z4 / 2m Z1)", recovery: "2m Z1", cooldown: "5m Z1" };

function trainingTarget(sport?: string) {
  if (sport === "running") return "Pace /km";
  if (sport === "cycling") return "W";
  if (sport === "swimming") return "Pace /100m";
  return "Z2";
}

export function initialWorkout(sport: string) {
  return (sport === "swimming" ? "100m " : "30m ") + trainingTarget(sport);
}

function quickBlocks(sport?: string) {
  if (sport === "swimming") return {
    warmup: "200m Pace /100m", interval: "4x (100m Pace /100m / 20s rest)",
    recovery: "20s rest", cooldown: "100m Pace /100m",
  };
  return { ...blocks, interval: "4x (3m "+trainingTarget(sport)+" / 2m Z1)" };
}

const phasePattern = /^(\d*)(m|min|meters|s|km|h) (.*)$/;

function Phase({ text, label, sport, change }: {
  text: string; label: string; sport?: string; change: (v: string) => void;
}) {
  const { t } = useTranslation();
  const phase = phasePattern.exec(text);
  if (!phase) return <input className={INPUT} aria-label={label} value={text} onChange={e => change(e.target.value)} />;
  const [, quantity, unit, target] = phase;
  const swimMeters = sport === "swimming" && unit === "m" && (target.startsWith("CSS") || target.includes("/100m"));
  const distance = unit === "meters" || swimMeters;
  const quantityLabel = distance ? "meters" : ({ s: "seconds", km: "kilometers", h: "hours" }[unit] ?? "minutes");
  function updateTarget(next: string) {
    let nextUnit = unit;
    if (sport === "swimming" && unit === "m") {
      const swimPace = next.startsWith("CSS") || next.includes("/100m");
      if (distance && !swimPace) nextUnit = "meters";
      if (!distance && swimPace) nextUnit = "min";
    }
    change(quantity+nextUnit+" "+next);
  }
  return <div className="flex flex-wrap items-end gap-2">
    <label className="text-xs">{t("planner."+quantityLabel)}
      <input type="number" required min={1} className={INPUT+" max-w-20"} value={quantity}
        onChange={e=>change(e.target.value+unit+" "+target)} />
    </label>
    {target === "rest" ? <span>{t("planner.recovery")}</span>
      : <WorkoutTarget sport={sport} label={label} text={target} change={updateTarget} />}
  </div>;
}

function StepFields({ line, label, sport, change }: {
  line: string; label: string; sport?: string; change: (v: string) => void;
}) {
  const { t } = useTranslation();
  const repeat = /^(\d*)x \((.+) \/ (.+)\)$/.exec(line);
  if (!repeat || !phasePattern.test(repeat[2]) || !phasePattern.test(repeat[3])) {
    return <Phase text={line} label={phasePattern.test(line) ? t("planner.target") : label} sport={sport} change={change} />;
  }
  const [, count, work, rest] = repeat;
  const interval = (n: string, w: string, r: string) => change(n+"x ("+w+" / "+r+")");
  return <div className="grid gap-2">
    <label className="text-xs">{t("planner.reps")}
      <input className={INPUT+" max-w-20"} type="number" min={1} required value={count}
        onChange={e=>interval(e.target.value,work,rest)} />
    </label>
    <Phase text={work} sport={sport} label={t("planner.workTarget")} change={v=>interval(count,v,rest)} />
    <Phase text={rest} sport={sport} label={t("planner.restTarget")} change={v=>interval(count,work,v)} />
  </div>;
}

export function WorkoutBlocks({ value, update, disabled, sport }: {
  value: string; update: (value: string) => void; disabled: boolean; sport?: string;
}) {
  const { t } = useTranslation();
  const lines = value.split("\n");
  function move(index: number, offset: number) {
    const next = [...lines];
    [next[index], next[index+offset]] = [next[index+offset], next[index]];
    update(next.join("\n"));
  }
  return <fieldset disabled={disabled} className="min-w-0 space-y-2">
    <legend>{t("planner.blockEditor")}</legend>
    {lines.map((line, i) => <div key={i} className="flex flex-wrap items-end gap-1 border-b border-[var(--eh-border)] pb-2">
      <StepFields sport={sport} label={t("planner.block", { number: i+1 })} line={line}
        change={text => update(lines.map((v,n) => n===i ? text : v).join("\n"))}/>
      <button type="button" disabled={!i} className={SECONDARY_BUTTON} aria-label={t("planner.up")} onClick={() => move(i,-1)}>↑</button>
      <button type="button" disabled={i+1===lines.length} className={SECONDARY_BUTTON} aria-label={t("planner.down")} onClick={() => move(i,1)}>↓</button>
      <button type="button" className={SECONDARY_BUTTON} aria-label={t("planner.remove")} onClick={() => update(lines.filter((_,n)=>n!==i).join("\n"))}>×</button>
    </div>)}
    <div className="wk-actions">{Object.entries(quickBlocks(sport)).map(([key, text]) =>
      <button type="button" className={SECONDARY_BUTTON} key={key} onClick={() => update(value.trim() ? value+"\n"+text : text)}>+ {t("planner."+key)}</button>)}</div>
    <details><summary className="cursor-pointer text-sm">{t("planner.raw")}</summary>
      <textarea className={INPUT} aria-label={t("workout.dsl")} value={value} onChange={e => update(e.target.value)}/></details>
  </fieldset>;
}
