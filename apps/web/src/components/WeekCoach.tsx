import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest, type Proposal } from "../api";
import { journalDate, todayIso } from "../format";
import { Link } from "../router";
import { INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";
import { RouteFallback } from "./RouteFallback";
import type { Week } from "./TrainingWeek";
import type { Entry } from "./WeekCopy";

const AiCoachChat = lazy(() =>
  import("./AiCoachChat").then(module => ({ default: module.AiCoachChat })),
);

const sports = ["running", "cycling", "swimming", "strength"];

// The chat can only describe new sessions. Never interpret commands or accept raw DSL.
function parseReply(text: string, available: string[]) {
  const lines = text.trim().replace(/^\x60{3}(?:text)?\s*\n|\n\x60{3}$/g, "").split(/\r?\n/);
  const entries: { date: string; sport: string; minutes: string; zone: string; name: string }[] = [];
  for (const [index, line] of lines.entries()) {
    const fields = line.split("|").map(s => s.trim());
    const [date, sport, minutes, zone, name] = fields;
    if (fields.length !== 5 || !sports.includes(sport) || !/^[1-9]\d{0,2}$/.test(minutes)
      || !/^(open|Z[1-5])$/.test(zone) || !name || name.length > 120 || /[\u202a-\u202e\u2066-\u2069]/.test(name))
      return { error: "coach.format", line: index + 1 };
    if (!available.includes(date) || entries.some(e => e.date === date))
      return { error: "coach.date", line: index + 1 };
    entries.push({ date, sport, name, minutes, zone });
  }
  return { entries: entries.sort((a, b) => a.date.localeCompare(b.date)) };
}

export function WeekCoach({ week, pending, insert, review }: {
  week: Week; pending: boolean; insert: (entries: Entry[], date: string) => void;
  review: (rows: Proposal[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const plan = week.plan!;
  const [goal, setGoal] = useState("");
  const [reply, setReply] = useState("");
  const [mcp, setMcp] = useState(false);
  const [builtinOpen, setBuiltinOpen] = useState(false);
  const [copied, setCopied] = useState("");
  const preview = useRef<HTMLDetailsElement>(null);
  const checkingRequest = useRef<AbortController | null>(null);
  useEffect(() => () => checkingRequest.current?.abort(), []);
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState("");
  const today = todayIso();
  const free = week.days.filter(d => d.date >= today && (!plan.start || d.date >= plan.start)
    && (!plan.end || d.date <= plan.end) && !d.actual.length && !d.planned.length).map(d => d.date);
  const display = (d: string) => journalDate(d, i18n.language);
  const request = [
    t("coach.request", { dates: free.join(", ") }), goal.trim(),
    mcp ? t("coach.tools", { id: plan.id }) : t("coach.lines"),
  ].filter(Boolean).join("\n");
  const draft = reply.trim() ? parseReply(reply, free) : null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(request);
      setCopied(request);
    } catch {
      if (preview.current) {
        preview.current.open = true;
        preview.current.querySelector("textarea")?.focus();
      }
    }
  }
  async function check() {
    const abort = new AbortController();
    checkingRequest.current = abort;
    setChecking(true);
    setNotice("");
    try {
      const { proposals } = await apiRequest<{ proposals: Proposal[] }>("/ai/proposals", { signal: abort.signal });
      if (abort.signal.aborted) return;
      const matches = proposals.filter(p => p.plan_id === plan.id && p.status === "pending"
        && p.operation === "plan_week" && p.diff_payload.preview?.after_items?.some(item =>
          week.days.some(day => day.date === item.scheduled_date)));
      if (!matches.length) setNotice("coach.waiting");
      else review([...matches, ...proposals.filter(p => !matches.includes(p))]);
    } catch { setNotice("common.error"); }
    finally { setChecking(false); }
  }
  return <div className="week-coach">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <strong>{display(week.days[0].date)} – {display(week.days[6].date)}</strong>
      <button
        type="button"
        className={builtinOpen ? SECONDARY_BUTTON : PRIMARY_BUTTON}
        onClick={() => setBuiltinOpen((current) => !current)}
      >
        {builtinOpen ? t("aiChat.backToManual") : t("aiChat.openBuiltinWeek")}
      </button>
    </div>
    {builtinOpen ? (
      <Suspense fallback={<RouteFallback />}>
        <AiCoachChat
          hasSession
          compact
          weekContext={`Plan ${plan.id}: ${week.days[0].date}..${week.days[6].date}; free dates: ${free.join(", ") || "none"}`}
        />
      </Suspense>
    ) : <>
    {!free.length ? <p>{t("coach.full")}</p> : <>
      <p>{t(mcp ? "coach.direct" : "coach.guide")}</p>
      <label>{t("coach.goal")}
        <textarea className={INPUT} placeholder={t("coach.example")} rows={2} maxLength={600}
          value={goal} onChange={e => setGoal(e.target.value)} />
      </label>
      <button className="journal-action" type="button" onClick={() => void copy()}>
        {copied === request ? t("common.copied") : t("coach.copy")}
      </button>
      <details ref={preview}>
        <summary>{t("coach.view")}</summary>
        <textarea className={INPUT} aria-label={t("coach.view")} readOnly rows={6}
          value={request} onFocus={e => e.target.select()} />
      </details>
      {!mcp && <>
        <label>{t("coach.reply")}
          <textarea className={INPUT} placeholder={t("coach.paste")} rows={3} maxLength={3000}
            value={reply} disabled={pending} onChange={e => setReply(e.target.value)} />
        </label>
        {draft?.error && <p role="alert">{t(draft.error, { line: draft.line })}</p>}
        {draft?.entries && <>
          <ul>{draft.entries.map(e => <li key={e.date}>
            <b>{e.name}</b>
            <p>{display(e.date)} · {t("sport." + e.sport)} · {e.minutes} {t("unit.minute")} · {e.zone === "open" ? t("coach.open") : e.zone}</p>
          </li>)}</ul>
          <button type="button" className="journal-action" disabled={pending}
            onClick={() => insert(draft.entries.map(({ date, name, sport, minutes, zone }) =>
              ({ date, name, sport, dsl: minutes + "m " + zone })), draft.entries[0].date)}>
            {t("planner.toPlan")}
          </button>
        </>}
      </>}
    </>}
    <label className="coach-mode">
      <input type="checkbox" checked={mcp} disabled={pending || checking}
        onChange={e => { setMcp(e.target.checked); setNotice(""); }} />
      {t("coach.connected")}
    </label>
    {mcp && <>
      <button type="button" className={SECONDARY_BUTTON} disabled={checking} onClick={() => void check()}>
        {t("coach.check")}
      </button>
      {notice && <p role="status">{t(notice)}</p>}
      <Link to="/settings#ai-coach" className="underline">{t("settings.starterTitle")}</Link>
    </>}
    </>}
  </div>;
}
