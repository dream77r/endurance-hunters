import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ApiError, apiRequest } from "../../api";
import { TimezoneSelect } from "../../components/TimezoneSelect";
import { navigate } from "../../router";
import { BODY, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON, SUBTLE_CARD } from "../../styles";
import { divisors, goalPath, suggestedGoalName, unit, removeGoalPin, type Goal } from "./goals";

export type EditableGoal = Goal & { can_edit_rules: boolean; can_delete: boolean };
type Changes = {
  name: string;
  target_value?: number;
  daily_target?: number;
  starts_on?: string;
  ends_on?: string;
  timezone?: string;
};

function EditFields({ item, submit }: { item: EditableGoal; submit: (body: Changes) => void }) {
  const { t, i18n } = useTranslation();
  const { mode, can_edit_rules: unlocked } = item;
  const divisor = divisors[mode] ?? 1;
  const sleep = mode === "sleep";
  const [customName, setName] = useState<string>();
  const [start, setStart] = useState(item.starts_on);
  const [end, setEnd] = useState(item.ends_on);
  const [tz, setTz] = useState(item.timezone);
  const [target, setTarget] = useState(String(item.target_value / divisor));
  const [daily, setDaily] = useState(String((item.daily_target ?? 0) / (sleep ? 60 : 1)));
  const days = 1 + (Date.parse(end) - Date.parse(start)) / 86400000;
  const regular = ["sleep", "step_days", "habit"].includes(mode);
  const max = regular && item.scoring !== "team" && days > 0 ? days :
    mode === "plan_adherence" ? 100 : 10000000 / divisor;
  const title = (value: number) => suggestedGoalName(mode, item.sport_filter, value, i18n.language, t);
  const initial = item.daily_target ? item.daily_target / (sleep ? 60 : 1) : item.target_value / divisor;
  const autoName = mode !== "habit" && item.name === title(initial);
  const value = item.daily_target ? daily : target;
  const name = customName ?? (autoName && value ? title(Number(value)) : item.name);
  return <form className="goal-form grid gap-3" onSubmit={e => {
    e.preventDefault();
    if (!name.trim()) return;
    const body: Changes = { name: name.trim() };
    if (unlocked) {
      if (start !== item.starts_on) body.starts_on = start;
      if (end !== item.ends_on) body.ends_on = end;
      if (tz !== item.timezone) body.timezone = tz;
      if (Number(target) !== item.target_value / divisor) {
        body.target_value = Math.round(Number(target) * divisor * 100) / 100;
      }
      if (item.daily_target) body.daily_target = Math.round(Number(daily) * (sleep ? 60 : 1));
    }
    submit(body);
  }}>
    <label>{t("social.challengesName")}
      <input className={INPUT} required maxLength={120} value={name} onChange={e => setName(e.target.value)} />
    </label>
    {unlocked ? <div className="grid gap-3 sm:grid-cols-2">
      <label>{t("social.challengesTarget")} · {unit(mode, t)}
        <input className={INPUT} type="number" required min={divisor === 1000 ? .001 : 1}
          step={divisor === 1000 ? .001 : 1} max={max} value={target} onChange={e => setTarget(e.target.value)} />
      </label>
      {item.daily_target != null && <label>{t("goals.threshold." + mode)}
        <input className={INPUT} type="number" required min={sleep ? 0.25 : 1}
          step={sleep ? 0.25 : 1} max={sleep ? 24 : 10000000} value={daily} onChange={e => setDaily(e.target.value)} />
      </label>}
      <label className="sm:col-start-1">{t("social.challengesStart")}
        <input className={INPUT} type="date" required value={start} onChange={e => setStart(e.target.value)} />
      </label>
      <label>{t("social.challengesEnd")}
        <input className={INPUT} type="date" required min={start} value={end} onChange={e => setEnd(e.target.value)} />
      </label>
      <label className="sm:col-span-2">{t("profile.timezone")}
        <TimezoneSelect value={tz} onChange={setTz} />
      </label>
    </div> : <p className={BODY}>{t(item.can_delete ? "goals.rulesLocked" : "goals.rewardLocked")}</p>}
    <button className={PRIMARY_BUTTON} disabled={!name.trim()}>{t("common.save")}</button>
  </form>;
}

export function GoalManagement({ item, reload }: { item: EditableGoal; reload: () => void }) {
  const { t } = useTranslation();
  const [panel, setPanel] = useState<"menu" | "edit" | "delete">();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function change(body?: Changes) {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await apiRequest("/challenges/" + encodeURIComponent(item.id), { method: body ? "PATCH" : "DELETE", body });
      if (body) {
        setPanel(undefined);
        reload();
      } else {
        removeGoalPin(goalPath(item));
        navigate("/community");
      }
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409 ? "goals.rulesChanged" : "goals.actionError");
    } finally { setSaving(false); }
  }
  return <>
    <button type="button" className="journal-link min-h-10 text-sm" aria-expanded={!!panel}
      disabled={saving} onClick={() => { setError(""); setPanel(panel ? undefined : "menu"); }}>
      {t("goals.manage")}
    </button>
    {panel && <fieldset className={SUBTLE_CARD + " grid w-full min-w-0 gap-3"} disabled={saving}>
      {panel === "menu" && <div className="flex flex-wrap items-center gap-3">
        <button className={SECONDARY_BUTTON} onClick={() => setPanel("edit")}>{t("goals.edit")}</button>
        {item.can_delete ? <button className="journal-link min-h-10 text-sm" onClick={() => setPanel("delete")}>
          {t("goals.delete")}
        </button> : <p className={BODY}>{t("goals.rewardLocked")}</p>}
      </div>}
      {panel === "edit" && <EditFields item={item} submit={change} />}
      {panel === "delete" && <>
        <strong className="break-words">{t("goals.confirmDelete", { name: item.name })}</strong>
        <p className={BODY}>{t("goals.deleteHint")}</p>
        <button className={PRIMARY_BUTTON} onClick={() => change()}>{t("common.delete")}</button>
      </>}
      {error && <p role="alert">{t(error)}</p>}
      {panel !== "menu" && <button className={SECONDARY_BUTTON} onClick={() => { setError(""); setPanel("menu"); }}>
        {t("common.cancel")}
      </button>}
    </fieldset>}
  </>;
}
