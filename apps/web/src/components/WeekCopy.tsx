import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../api";
import { formatClock, isoDayOffset, journalDate, todayIso } from "../format";
import { INPUT } from "../styles";
import type { Week } from "./TrainingWeek";

export type Entry = ({ name: string; sport: string; dsl: string } | { source: string; version: string }) & { date: string };
type Row = {
  key: string; offset: number; name: string | null; sport: string;
  seconds: number | null; copy?: { source: string; version: string };
};
const sports = ["running", "cycling", "swimming", "strength"];
const disciplines = new Map([["run", "running"], ["bike", "cycling"], ["swim", "swimming"]]);

// Keep a linked plan's original structure. An unpaired recording only describes time.
export function weekRows(week: Week): Row[] {
  return week.days.flatMap((day, offset) => {
    const plans = day.planned.filter(s => s.status === "planned");
    const rows: Row[] = plans.map(s => ({
      key: "p" + s.id, offset, name: s.name, sport: s.sport, seconds: s.duration_sec,
      copy: { source: s.id, version: s.version },
    }));
    if (week.role !== "owner") return rows;
    for (const a of day.actual) {
      if (day.matches?.some(m => m.activity_id === a.id && plans.some(p => p.id === m.workout_id))) continue;
      const sport = disciplines.get(a.sport) ?? a.sport;
      rows.push({ key: "a" + a.id, offset, name: a.name, sport: sports.includes(sport) ? sport : "",
        seconds: a.duration_sec == null ? null : Math.round(a.duration_sec) });
    }
    return rows;
  });
}

function monday(date: string) {
  return isoDayOffset(date, -((new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7));
}

function suggestedWeek(source: string, plan: NonNullable<Week["plan"]>, rows: Row[]) {
  const usable = rows.filter(r => r.copy || (r.seconds ?? 0) > 0);
  const first = usable[0]?.offset ?? 0;
  const last = usable.at(-1)?.offset ?? 6;
  const next = isoDayOffset(source, 7);
  const current = monday(todayIso());
  const start = plan.start ? monday(plan.start) : next;
  const earliest = plan.start && isoDayOffset(start, first) < plan.start ? isoDayOffset(start, 7) : start;
  const preferred = current > next ? current : next;
  const fits = (day: string) => day !== source && (!plan.end || isoDayOffset(day, last) <= plan.end);
  return [preferred, earliest, next].find(day => day >= earliest && fits(day)) ?? start;
}

export function WeekCopy({ week, rows, pending, insert }: {
  week: Week; rows: Row[]; pending: boolean; insert: (entries: Entry[], day: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const plan = week.plan!;
  const source = week.days[0].date;
  const [date, setDate] = useState(() => suggestedWeek(source, plan, rows));
  const target = date ? monday(date) : "";
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [excluded, setExcluded] = useState(() => new Set(rows.some(r => r.copy)
    ? rows.filter(r => !r.copy).map(r => r.key) : []));
  const [preview, setPreview] = useState<{ target: string; count: number | null }>();
  const display = (day: string) => journalDate(day, i18n.language);
  const destination = (r: Row) => target && isoDayOffset(target, r.offset);
  const eligible = (r: Row) => !!r.copy || ((r.seconds ?? 0) > 0 && !!(r.sport || chosen[r.key]));
  const selected = rows.filter(r => eligible(r) && !excluded.has(r.key));
  const inRange = (day: string) => (!plan.start || day >= plan.start) && (!plan.end || day <= plan.end);
  const valid = !!target && target !== source && selected.every(r => inRange(destination(r)));
  const ready = valid && selected.length > 0 && selected.length <= 200 &&
    preview?.target === target && preview.count != null && !pending;

  useEffect(() => {
    if (!valid) return;
    const abort = new AbortController();
    const query = new URLSearchParams({ date: target, athlete_id: week.owner, plan_id: plan.id,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });
    setPreview(undefined);
    void apiRequest<Week>("/calendar/week?" + query, { signal: abort.signal })
      .then(result => {
        const count = result.days.reduce((n, d) => n + d.planned.filter(s => s.status === "planned").length, 0);
        if (!abort.signal.aborted) setPreview({ target, count });
      })
      .catch(() => { if (!abort.signal.aborted) setPreview({ target, count: null }); });
    return () => abort.abort();
  }, [valid, target, week.owner, plan.id]);

  return <form className="week-copy" onSubmit={event => {
    event.preventDefault();
    if (!ready) return;
    insert(selected.map(r => {
      const sport = r.sport || chosen[r.key];
      const name = Array.from(r.name?.trim() || t("sport." + sport)).slice(0, 120).join("");
      return { date: destination(r), ...(r.copy ?? { sport, name, dsl: r.seconds + "s open" }) };
    }), target);
  }}>
    <label>{t("planner.destination")}
      <input className={INPUT} type="date" required value={date} disabled={pending}
        min={plan.start && monday(plan.start)} max={plan.end} onChange={e => setDate(e.target.value)} />
    </label>
    {target && <strong>{display(target)} – {display(isoDayOffset(target, 6))} · {plan.name}</strong>}
    {rows.some(r => !r.copy) && <p>{t("planner.fromRecordings")}</p>}
    <div className="copy-list">
      {rows.map(r => {
        const sport = r.sport || chosen[r.key];
        const missing = !r.copy && !(r.seconds && r.seconds > 0);
        const name = r.name || t("sport." + (sport || "unknown"));
        return <div key={r.key}>
          <label>
            <input type="checkbox" disabled={pending || !eligible(r)} checked={eligible(r) && !excluded.has(r.key)}
              onChange={e => {
                const next = new Set(excluded);
                if (e.target.checked) next.delete(r.key); else next.add(r.key);
                setExcluded(next);
              }} />
            <span>{name}
              <small>{target && display(destination(r))} · {t(r.copy ? "balance.plan" : "calendar.actual")}
                {sport && " · " + t("sport." + sport)}{r.seconds != null && " · " + formatClock(r.seconds, "")}</small>
              {missing && <small>{t("planner.noTime")}</small>}
            </span>
          </label>
          {!missing && !r.sport && <select className={INPUT} aria-label={t("workout.sport") + " · " + name}
            disabled={pending} value={sport || ""} onChange={e => setChosen({ ...chosen, [r.key]: e.target.value })}>
            <option value="">{t("planner.pickSport")}</option>
            {sports.map(s => <option key={s} value={s}>{t("sport." + s)}</option>)}
          </select>}
        </div>;
      })}
    </div>
    <p role="status">{!valid ? t("planner.weekRange") : selected.length > 200 ? t("planner.tooMany")
      : !selected.length ? t("planner.chooseSessions") : preview?.target !== target ? t("common.loading")
      : preview.count == null ? t("common.error") : t("planner.weekPreview", { count: selected.length, existing: preview.count })}</p>
    <button className="journal-action" disabled={!ready}>{t("planner.toPlan")}</button>
  </form>;
}
