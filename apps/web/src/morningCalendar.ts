import { apiRequest } from "./api";
import type { CalendarActivity, ScheduledSession, Week, WorkoutCompliance } from "./components/TrainingWeek";
import { isoDayOffset } from "./format";

type Session = { sport: string; id: string; owner: string; plan_id: string; name: string; dsl: string; version: string };
export type MorningSession = Session & {
  duration_sec?: number | null;
  week?: Week;
  done?: boolean;
  matched_activity?: CalendarActivity | null;
  compliance?: WorkoutCompliance | null;
  tomorrow?: ScheduledSession[];
};
type Day = Week["days"][number];

function available(day: Day, session: ScheduledSession) {
  return session.status === "planned" && session.choice?.mode !== "manual"
    && !day.matches?.some(m => m.workout_id === session.id);
}

export function calendarWeek(
  date: string,
  timezone: string,
  plan_id?: string,
  options?: { includeCompliance?: boolean },
) {
  const params = new URLSearchParams({ date, timezone });
  if (plan_id) params.set("plan_id", plan_id);
  if (options?.includeCompliance) params.set("include_compliance", "true");
  return apiRequest<Week>("/calendar/week?" + params).catch(() => null);
}

// /sessions includes overlapping seasons. A default week only exposes one of them.
export async function morningSessions(date: string, timezone: string): Promise<MorningSession[] | null> {
  const sessions = await apiRequest<Session[]>("/calendar/sessions?date=" + date).catch(() => null);
  if (!Array.isArray(sessions)) return null;
  const plans = [...new Set(sessions.map(s => s.plan_id))];
  const weeks = await Promise.all(
    plans.map(id => calendarWeek(date, timezone, id, { includeCompliance: true })),
  );
  return sessions.map(session => {
    const week = weeks.find(w => w?.plan?.id === session.plan_id && w?.owner === session.owner);
    const today = week?.days.find(d => d.date === date);
    const tomorrow = week?.days.find(d => d.date === isoDayOffset(date, 1));
    const slot = today?.planned.find(s => s.id === session.id);
    if (!today || !slot || slot.version !== session.version) return session;
    const match = today.matches?.find(m => m.workout_id === session.id);
    const matchedActivity = match
      ? (today.actual.find(a => a.id === match.activity_id) ?? null)
      : null;
    const done = !available(today, slot);
    return {
      ...session,
      week: week ?? undefined,
      duration_sec: slot.duration_sec,
      done,
      matched_activity: matchedActivity,
      compliance: match?.compliance ?? null,
      tomorrow: done ? undefined : tomorrow?.planned.filter(s => available(tomorrow, s)) ?? [],
    };
  });
}

export function yesterdaySummary(day: Day) {
  const planned = day.planned.filter(s => s.status !== "skipped");
  const total = (rows: { duration_sec: number | null }[]) =>
    rows.reduce<number | null>((sum, row) =>
      sum == null || row.duration_sec == null ? null : sum + row.duration_sec, 0);
  return {
    actual: total(day.actual), planned: total(planned),
    unmatched: day.actual.some(a => !day.matches?.some(m => m.activity_id === a.id))
      || planned.some(p => !day.matches?.some(m => m.workout_id === p.id)),
  };
}
