import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest, type ChallengeDetail } from "../../api";
import { journalDate } from "../../format";
import { Link } from "../../router";
import { BODY, CARD, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../styles";
import { GoalManagement, type EditableGoal } from "./GoalManagement";
import { GoalContributions } from "./GoalContributions";
import { RhythmHero } from "./RhythmChallenge";
import { isLeveledActiveDays } from "../../rhythm";
import { Scoring } from "./CreateGoal";
import { Pin, Progress } from "./TodayChallenges";
import { amount, goalPath, overview, percent, phase, unit, type Goal, type Score } from "./goals";
import { caption, row } from "./shared";

type Detail = Omit<ChallengeDetail, "challenge"> & { challenge: EditableGoal };
type Update = (action: string, body: object) => Promise<void>;

function Invite({ item, update }: { item: Goal; update: Update }) {
  const { t } = useTranslation();
  const [score, setScore] = useState<Score>("individual");
  const [copied, setCopied] = useState(false);
  if (item.scope === "personal") return item.owner && <details className="journal-fold">
    <summary>{t("goals.invite")}</summary>
    <div className="mt-3 grid gap-3">
      <p className={BODY}>{t("goals.convert")}</p>
      {item.mode !== "plan_adherence" && <Scoring score={score} change={setScore} />}
      <button className={PRIMARY_BUTTON} onClick={() => update("invite", { scoring: score })}>
        {t("goals.open")}
      </button>
    </div>
  </details>;
  const url = location.origin + goalPath(item);
  return <section>
    <h4>{t("goals.invite")}</h4>
    <p className={BODY + " my-2"}>{t(item.scope === "club" ? "goals.publicHint" : "goals.linkHint")}</p>
    <div className="flex flex-wrap gap-2">
      <input className={INPUT + " min-w-0 flex-[1_1_12rem]"} readOnly aria-label={t("goals.invite")}
        value={url} onFocus={e => e.target.select()} />
      <button className={SECONDARY_BUTTON} onClick={async e => {
        const input = e.currentTarget.previousElementSibling as HTMLInputElement;
        try { await navigator.clipboard.writeText(url); setCopied(true); }
        catch { input.focus(); input.select(); }
      }}>{t(copied ? "goals.copied" : "goals.copy")}</button>
    </div>
  </section>;
}

function DailyMark({ item, update }: { item: Goal; update: Update }) {
  const { t, i18n } = useTranslation();
  const { mode, marked_today, today_value, daily_target } = item;
  const sleep = mode === "sleep";
  if (mode === "habit") return <button className={marked_today ? SECONDARY_BUTTON : PRIMARY_BUTTON}
    onClick={() => update("mark", { value: marked_today ? null : 1 })}>
    {t(marked_today ? "goals.undo" : "goals.doneToday")}
  </button>;
  if (!["step_days", "steps", "sleep"].includes(mode)) return null;
  const format = (value: number) => value.toLocaleString(i18n.language);
  return <section>
    <h4>{t("goals.today")} · {today_value == null ? t("common.noData") :
      sleep ? t("goals.sleepReading", { hours: Math.floor(today_value / 60), minutes: Math.floor(today_value % 60) })
        : t("goals.stepReading", { value: format(today_value) })}</h4>
    {mode === "step_days" && today_value != null && <Progress item={overview(item, true)} />}
    {today_value != null && daily_target != null && <p className={BODY}>
      {today_value >= daily_target ? t("social.challengesCompleted") :
        sleep ? t("goals.below") : t("goals.remaining", { value: format(daily_target - today_value) })}
    </p>}
    {marked_today && <p className={caption}>{t("goals.enteredManually")}</p>}
    <details className="journal-fold mt-2" key={String(today_value) + marked_today}>
      <summary>{t("goals.manual")}</summary>
      <form className="mt-2 grid gap-2" onSubmit={e => {
        e.preventDefault();
        const value = Number(new FormData(e.currentTarget).get("value"));
        void update("mark", { value });
      }}>
        <p className={BODY}>{t("goals.manualHint")}</p>
        <label className="grid gap-1 text-sm">{t(sleep ? "goals.sleepMinutes" : "goals.todaySteps")}
          <input className={INPUT} name="value" type="number" min={0} max={sleep ? 1440 : 10000000}
            required defaultValue={today_value == null ? "" : Math.round(today_value)} />
        </label>
        <button className={SECONDARY_BUTTON}>{t("common.save")}</button>
        {marked_today && <button type="button" className="journal-link" onClick={() => update("mark", { value: null })}>
          {t("goals.undo")}
        </button>}
      </form>
    </details>
  </section>;
}

export function GoalDetail({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const [detail, setDetail] = useState<Detail>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [consent, setConsent] = useState(false);
  const [revision, setRevision] = useState(0);
  const path = "/challenges/" + encodeURIComponent(id);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setBusy(true);
    setError(false);
    apiRequest<Detail>(path, { signal }).then(data => {
      if (data.challenge?.id !== id) throw new Error();
      if (!signal.aborted) setDetail(data);
    }).catch(() => { if (!signal.aborted) { setError(true); setDetail(undefined); } })
      .finally(() => { if (!signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [path, revision]);
  const update: Update = async (action, body) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      await apiRequest(path + "/" + action, { body });
      setRevision(n => n + 1);
    } catch { setError(true); setBusy(false); }
  };
  if (!detail) return error ? <div role="alert">
    <p>{t("community.unavailableInvite")}</p>
    <button className={SECONDARY_BUTTON} onClick={() => setRevision(n => n + 1)}>{t("common.retry")}</button>
  </div> : <p role="status">{t("common.loading")}</p>;
  const { challenge: item, entry } = detail;
  const reload = () => setRevision(n => n + 1);
  const lang = i18n.language;
  const leveled = isLeveledActiveDays(item);
  const format = (value: number) => amount(value, item.mode, lang) + " " + unit(item.mode, t);
  const state = phase(item);
  const team = item.scoring === "team";
  const personal = item.scope === "personal";
  const dailyName = item.daily_target && t("goals.name." + item.mode, {
    value: (item.daily_target / (item.mode === "sleep" ? 60 : 1)).toLocaleString(lang),
  });
  const dailySteps = item.joined && item.mode === "step_days" && state === "active";
  return <fieldset disabled={busy} aria-busy={busy} className={CARD + " grid min-w-0 gap-5"}>
    {leveled ? <RhythmHero item={item} entry={entry} busy={busy} consent={consent} update={update}
      management={item.owner ? <GoalManagement item={item} reload={reload} /> : null} /> : <header className="min-w-0">
      <div className={row}>
        <p className={caption}>{t(personal ? "goals.personal" : team ? "goals.team" : "goals.individual")}
          {!personal && " · " + t("social.challengesParticipants", { count: item.participant_count })}</p>
        {item.owner && <GoalManagement item={item} reload={reload} />}
      </div>
      <h3 className="my-1 break-words">{item.name}</h3>
      <p className={BODY}>{journalDate(item.starts_on, lang)} – {journalDate(item.ends_on, lang)} · {item.timezone}</p>
      <p className={BODY}>{[item.sport_filter && t("sport." + item.sport_filter), t("mode." + item.mode),
        item.require_device_file && t("social.challengesDeviceFile"), item.indoor_allowed === false && t("goals.outdoors")].filter(Boolean).join(" · ")}</p>
      {dailyName && dailyName.replace(/\s/g, "") !== item.name.replace(/\s/g, "") && <p className={BODY}>{dailyName}</p>}
    </header>}
    {dailySteps && <DailyMark item={item} update={update} />}
    {!leveled && <div aria-live="polite">
      <strong>{dailySteps && t("goals.earnedDays") + " · "}{item.joined && item.progress_value != null ? t("goals.progress", {
        value: amount(item.progress_value, item.mode, lang), target: format(item.target_value),
      }) : t("social.challengesTarget") + " · " + format(item.target_value)}</strong>
      {item.joined && (!dailySteps || team) && <Progress item={item} />}
      {team && item.my_value != null && <p className={BODY}>{t("goals.contribution", { value: format(item.my_value) })}</p>}
      {percent(item) === 100 && <p className={BODY}>{t("social.challengesCompleted")}</p>}
    </div>}
    {item.joined && !personal && (state !== "future" || leveled) && <GoalContributions item={item} path={path} refresh={reload} />}
    {item.joined && state === "active" && !dailySteps && <DailyMark item={item} update={update} />}
    {!leveled && !item.joined && state !== "past" && <>
      <p className={BODY}>{t(item.scope === "club" ? "goals.publicHint" : "goals.groupHint")}</p>
      <button className={PRIMARY_BUTTON} onClick={() => update("join", { sponsor_consent: consent })}>{t("social.challengesJoin")}</button>
    </>}
    {item.reward_type && <div className="grid gap-2">
      <p>{t(item.reward_type === "certificate" ? "social.challengesRewardCertificate" : "social.challengesRewardPromo")}</p>
      {entry?.unlocked_promo_code ? <p>{t("social.challengesPromo", { code: entry.unlocked_promo_code })}</p>
        : entry?.unlocked_certificate_id ? <p>{t("social.challengesCertificate", { id: entry.unlocked_certificate_id })}</p>
        : <label className={BODY}><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} /> {t("publicChallenge.consentAgree")}</label>}
      {item.joined && consent && !entry?.unlocked_promo_code && !entry?.unlocked_certificate_id &&
        <button className={SECONDARY_BUTTON} onClick={() => update("join", { sponsor_consent: true })}>{t("publicChallenge.claim")}</button>}
    </div>}
    {item.joined && state !== "past" && <Invite item={item} update={update} />}
    {item.scope === "club" && <Link className="journal-link text-sm" to={"/c/" + item.slug}>{t("social.challengesPublicLink")}</Link>}
    <Pin item={item} />
    {error && <p role="alert">{t("goals.actionError")}</p>}
  </fieldset>;
}
