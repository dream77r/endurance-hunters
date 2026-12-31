import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest, type Club } from "../../api";
import { TimezoneSelect } from "../../components/TimezoneSelect";
import { isoDayOffset, journalDate } from "../../format";
import { navigate } from "../../router";
import { BODY, INPUT, PRIMARY_BUTTON } from "../../styles";
import { browserTimezone } from "../../timezones";
import { dayIn, divisors, goalPath, suggestedGoalName, unit, type Score, type Goal } from "./goals";

const sports = ["workouts", "active_days", "moving_time", "mono_sport_distance", "mono_sport_elevation", "normalized_load", "plan_adherence"];
const types = ["step_days", "sleep", "workouts", "habit"];
const defaults: Record<string, number> = {
  moving_time: 150, workouts: 3, active_days: 5, mono_sport_distance: 20, mono_sport_elevation: 500,
  plan_adherence: 100, normalized_load: 100, steps: 50000,
};

export function Scoring({ score, change }: { score: Score; change: (score: Score) => void }) {
  const { t } = useTranslation();
  return <fieldset>
    <legend className="mb-2 text-sm">{t("goals.scoring")}</legend>
    <div className="grid gap-2 sm:grid-cols-2">
      {(["individual", "team"] as const).map(key =>
        <button type="button" key={key} className="goal-option" aria-pressed={score === key} onClick={() => change(key)}>
          <strong>{t("goals." + key)}</strong>
          <span className="mt-1 block text-xs font-normal">{t("goals." + key + "Hint")}</span>
        </button>)}
    </div>
  </fieldset>;
}

export function CreateGoal({
  clubId,
  preset,
  profileTimezone,
}: {
  clubId: string | null;
  preset: string | null;
  profileTimezone?: string | null;
}) {
  const { t } = useTranslation();
  const [club, setClub] = useState<Club>();
  const [error, setError] = useState(false);
  const [scope, setScope] = useState<Goal["scope"] | null>(clubId ? "club" : null);
  const [type, setType] = useState(clubId ? "workouts" : preset && types.includes(preset) ? preset : "");
  const [score, setScore] = useState<Score>("individual");
  useEffect(() => {
    if (!clubId) return;
    const controller = new AbortController();
    apiRequest<Club[]>("/clubs", { signal: controller.signal }).then(list => {
      const selected = list.find(c => c.id === clubId && c.owner);
      if (!selected) setError(true);
      else setClub(selected);
    }).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [clubId]);
  if (clubId && !club) return <p role="status">{t(error ? "goals.noClub" : "common.loading")}</p>;
  if (!scope || !type) {
    const choices = scope ? types : ["personal", "group"];
    return <div className="community-create max-w-xl">
      <h3>{t(scope ? "goals.what" : "goals.who")}</h3>
      {choices.map(key => <button className="goal-option" key={key} onClick={() => {
        if (!scope) {
          setScore("individual");
          setScope(key === "personal" ? "personal" : "group");
        }
        else setType(key);
      }}>
        <strong>{t("goals.type." + key)}</strong>
        <span className={BODY + " mt-1 block"}>{t("goals.hint." + key)}</span>
      </button>)}
      {scope && <button className="journal-link justify-self-start" onClick={() => setScope(null)}>← {t("goals.who")}</button>}
    </div>;
  }
  return <GoalForm scope={scope} type={type} score={score} club={club} profileTimezone={profileTimezone} changeScore={setScore}
    back={() => { if (preset) setScope(null); else setType(""); }} />;
}

function GoalForm({ scope, type, score, changeScore, club, profileTimezone, back }: {
  scope: Goal["scope"]; type: string; score: Score; changeScore: (s: Score) => void; club?: Club; profileTimezone?: string | null; back: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [zone, setZone] = useState(() => club?.timezone ?? profileTimezone ?? browserTimezone());
  const [start, setStart] = useState(() => dayIn(zone));
  const [days, setDays] = useState(7);
  const [mode, setMode] = useState(type);
  const [sport, setSport] = useState("");
  const [daily, setDaily] = useState(type === "sleep" ? "8" : "8000");
  const [target, setTarget] = useState<string>();
  const [customSteps, setCustomSteps] = useState(false);
  const [reward, setReward] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [name, setName] = useState("");
  const end = start ? isoDayOffset(start, days - 1) : "";
  const dailyMode = mode === "step_days" || mode === "sleep";
  const regular = dailyMode || mode === "habit";
  const singleSport = mode.startsWith("mono_sport");
  const allowIndoorChoice = type === "workouts" && mode !== "plan_adherence";
  const sportFilter = singleSport ? sport || "running" : sport;
  const team = score === "team";
  const withRewards = !!club && !team;
  const goal = Number(target || defaults[mode] || days);
  const language = i18n.language;
  const suggested = suggestedGoalName(mode, sportFilter, dailyMode ? Number(daily) : goal, language, t);
  function switchMode(value: string) {
    setMode(value);
    setTarget(undefined);
  }
  function changeDays(value: number) {
    setDays(value);
    if (regular) setTarget(undefined);
  }
  const targetField = <label>{t(team ? "goals.teamTarget" : regular ? "goals.requiredDays" : "social.challengesTarget")} · {unit(mode, t)}
      <input className={INPUT} required type="number" min={mode === "mono_sport_distance" ? .001 : 1}
        step={mode === "mono_sport_distance" ? .001 : 1} value={target ?? (regular ? days : defaults[mode])}
        max={regular && !team ? days : mode === "plan_adherence" ? 100 : Math.floor(10000000 / (divisors[mode] ?? 1))}
        onChange={e => setTarget(e.target.value)} />
    </label>;
  return <form className="community-create goal-form max-w-2xl" onSubmit={async e => {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError(false);
    try {
      const item = await apiRequest<Goal>("/challenges", { body: {
        name: name.trim() || suggested, scope, scoring: score, club_id: club?.id, timezone: zone,
        mode, sport_filter: sportFilter || null, starts_on: start, ends_on: end,
        daily_target: dailyMode ? Math.round(Number(daily) * (mode === "sleep" ? 60 : 1)) : null,
        target_value: Math.round(goal * (divisors[mode] ?? 1) * 100) / 100,
        indoor_allowed: !allowIndoorChoice || data.has("indoor"), require_device_file: data.has("device"),
        reward_type: withRewards && reward || null, reward_code_template: data.get("code"),
        draw_date: data.get("draw") ? new Date(String(data.get("draw"))).toISOString() : null,
      } });
      navigate(goalPath(item));
    } catch { setError(true); setBusy(false); }
  }}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      {!club && <button type="button" className="journal-link text-sm" onClick={back}>
        ← {t("goals.type." + scope)}
      </button>}
      <h3>{club?.name ?? t("goals.type." + type)}</h3>
    </div>
    {scope !== "personal" && <Scoring score={score} change={value => {
      changeScore(value);
      if (value === "team" && mode === "plan_adherence") switchMode("workouts");
      if (regular && value === "individual" && goal > days) setTarget(undefined);
    }} />}
    {type === "workouts" && <div className="grid gap-3 sm:grid-cols-2">
      <label>{t("goals.measure")}
        <select className={INPUT} value={mode} onChange={e => switchMode(e.target.value)}>
          {sports.filter(m => m !== "plan_adherence" || !team).map(m => <option key={m} value={m}>{t("mode." + m)}</option>)}
        </select>
      </label>
      <label>{t("social.challengesSport")}
        <select className={INPUT} value={sportFilter} onChange={e => setSport(e.target.value)}>
          {!singleSport && <option value="">{t(mode === "workouts" ? "goals.anySport" : "goals.triSports")}</option>}
          {["running", "cycling", "swimming"].map(s => <option key={s} value={s}>{t("sport." + s)}</option>)}
        </select>
      </label>
    </div>}
    {type === "step_days" && <div className="flex flex-wrap gap-2">
      {["step_days", "steps"].map(key => <button type="button" key={key} className="goal-option"
        aria-pressed={mode === key} onClick={() => switchMode(key)}>{t("goals." + key)}</button>)}
    </div>}
    {mode === "habit" && <label>{t("goals.habitName")}
      <input className={INPUT} required pattern=".*\S.*" maxLength={120} placeholder={t("goals.habitExample")}
        value={name} onChange={e => setName(e.target.value)} />
    </label>}
    {mode === "step_days" && <fieldset>
      <legend className="mb-2 text-sm">{t("goals.threshold.step_days")}</legend>
      <div className="flex flex-wrap gap-2">
        {[5000, 8000, 10000].map(n => <button type="button" key={n} className="goal-option"
          aria-pressed={!customSteps && Number(daily) === n}
          onClick={() => { setDaily(String(n)); setCustomSteps(false); }}>{n.toLocaleString(language)}</button>)}
        <button type="button" className="goal-option" aria-pressed={customSteps}
          onClick={() => setCustomSteps(true)}>{t("goals.custom")}</button>
      </div>
    </fieldset>}
    {(mode === "sleep" || (mode === "step_days" && customSteps)) && <label>{t(mode === "sleep" ? "goals.threshold.sleep" : "goals.customSteps")}
      <input className={INPUT} required type="number" value={daily} min={mode === "sleep" ? 0.25 : 1}
        max={mode === "sleep" ? 24 : 100000} step={mode === "sleep" ? 0.25 : 1} onChange={e => setDaily(e.target.value)} />
    </label>}
    <fieldset>
      <legend className="mb-2 text-sm">{t("goals.duration")}</legend>
      <div className="flex flex-wrap gap-2">
        {[7, 14, 30].map(n => <button className="goal-option" type="button" key={n}
          aria-pressed={days === n} onClick={() => changeDays(n)}>{t("goals.days" + n)}</button>)}
      </div>
    </fieldset>
    {(!regular || team) && targetField}
    <details className="journal-fold">
      <summary>{t("goals.more")}</summary>
      <div className="mt-3 grid gap-3">
        {regular && !team && targetField}
        {mode !== "habit" && <label>{t("social.challengesName")}
          <input className={INPUT} maxLength={120} value={name} placeholder={suggested} onChange={e => setName(e.target.value)} />
        </label>}
        <div className="grid gap-3 sm:grid-cols-2">
          <label>{t("social.challengesStart")}<input className={INPUT} type="date" required value={start}
            onChange={e => setStart(e.target.value)} /></label>
          <label>{t("social.challengesEnd")}<input className={INPUT} type="date" required min={start} value={end}
            onChange={e => {
              if (start && e.target.value >= start) changeDays(1 + (Date.parse(e.target.value) - Date.parse(start)) / 86400000);
            }} /></label>
        </div>
        <label>{t("profile.timezone")}
          <TimezoneSelect
            value={zone}
            onChange={next => {
              if (start === dayIn(zone)) setStart(dayIn(next));
              setZone(next);
            }}
          />
        </label>
        {allowIndoorChoice && <label><input type="checkbox" name="indoor" defaultChecked />{t("social.challengesIndoor")}</label>}
        {type === "workouts" && <label><input type="checkbox" name="device" />{t("social.challengesDeviceFile")}</label>}
        {withRewards && <>
          <label>{t("social.challengesReward")}
            <select className={INPUT} value={reward} onChange={e => setReward(e.target.value)}>
              <option value="">{t("social.challengesRewardNone")}</option>
              <option value="promo_code">{t("social.challengesRewardPromo")}</option>
              <option value="certificate">{t("social.challengesRewardCertificate")}</option>
            </select>
          </label>
          {reward === "promo_code" && <label>{t("social.challengesCode")}<input className={INPUT} required name="code" maxLength={120} /></label>}
          {reward && <label>{t("social.challengesDraw")}<input className={INPUT} name="draw" type="datetime-local" /></label>}
        </>}
      </div>
    </details>
    <p className={BODY + " break-words"}>
      {regular && t(mode === "sleep" ? "goals.nights" : "goals.dates", { count: goal }) + " · "}
      {journalDate(start, language)} – {journalDate(end, language)} · {zone}
    </p>
    {scope !== "personal" && <p className={BODY}>{t(club ? "goals.publicHint" : "goals.groupHint")}</p>}
    {error && <p role="alert">{t("goals.createError")}</p>}
    <button className={PRIMARY_BUTTON} disabled={busy}>{t("social.challengesCreate")}</button>
  </form>;
}
