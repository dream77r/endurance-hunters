import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../../api";
import { isoDayOffset } from "../../format";
import { INPUT, MUTED, SECONDARY_BUTTON } from "../../styles";
import { amount, dayIn, unit, type Goal } from "./goals";
import { row } from "./shared";

type Member = {
  number: number; nickname: string | null; me: boolean;
  day_value: number | null; total_value: number; manual: boolean; has_manual: boolean;
};
type Contributions = { day: string; rows: Member[] };

function Nickname({ path, member, refresh }: { path: string; member: Member; refresh: () => void }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!editing) return <button className="journal-link min-h-10 text-sm" onClick={() => setEditing(true)}>
    {t("goals.myName")}
  </button>;
  return <form className="grid gap-2 py-3" onSubmit={async e => {
    e.preventDefault();
    if (busy) return;
    const nickname = String(new FormData(e.currentTarget).get("nickname")).trim() || null;
    setBusy(true);
    setFailed(false);
    try {
      await apiRequest(path + "/nickname", { method: "PATCH", body: { nickname } });
      setEditing(false);
      refresh();
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }}>
    <label className="grid gap-1 text-sm">{t("goals.nickname")}
      <input className={INPUT} name="nickname" defaultValue={member.nickname ?? ""} maxLength={32}
        placeholder={t("goals.memberNumber", { number: member.number })} />
    </label>
    <p className={MUTED}>{t("goals.nicknameHint")}</p>
    {failed && <p role="alert">{t("goals.actionError")}</p>}
    <div className="flex gap-3">
      <button className={SECONDARY_BUTTON} disabled={busy}>{t("common.save")}</button>
      <button className="journal-link text-sm" disabled={busy} type="button" onClick={() => {
        setEditing(false); setFailed(false);
      }}>{t("common.cancel")}</button>
    </div>
  </form>;
}

export function GoalContributions({ item, path, refresh }: { item: Goal; path: string; refresh: () => void }) {
  const { t, i18n } = useTranslation();
  const today = dayIn(item.timezone);
  const last = today < item.ends_on ? today : item.ends_on;
  const [selected, setSelected] = useState("");
  const day = selected >= item.starts_on && selected <= last ? selected : last;
  const [data, setData] = useState<Contributions>();
  const [failed, setFailed] = useState(false);
  const team = item.scoring === "team";
  const binary = ["sleep", "step_days", "habit"].includes(item.mode);
  const manualInput = ["steps", "sleep", "step_days"].includes(item.mode);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setData(undefined);
    setFailed(false);
    apiRequest<Contributions>(path + "/contributions?day=" + day, { signal })
      .then(result => {
        if (result?.day !== day || !Array.isArray(result.rows)) throw new Error();
        if (!signal.aborted) setData(result);
      }).catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [path, day, item]);
  const rows = data?.day === day ? [...data.rows] : undefined;
  if (!team) rows?.sort((a, b) => b.total_value - a.total_value);
  const me = rows?.find(member => member.me);
  const format = (value: number) => amount(value, item.mode, i18n.language);
  const title = t(team ? "goals.contributions" : "social.challengesLeaderboard");
  return <section className="goal-members min-w-0" aria-label={title}>
    <div className={row}>
      <h4>{title}</h4>
      <button className="journal-link min-h-10 text-sm" onClick={refresh}>{t("goals.refresh")}</button>
    </div>
    {!team && item.rank != null && <p className={MUTED}>{t("goals.rank", { rank: item.rank, total: item.participant_count })}</p>}
    <div className="my-2 flex max-w-64 items-center gap-1">
      <button className={SECONDARY_BUTTON} aria-label={t("goals.prevDay")} disabled={day <= item.starts_on}
        onClick={() => setSelected(isoDayOffset(day, -1))}>‹</button>
      <input type="date" className={INPUT + " min-w-0"} aria-label={t("goals.day")}
        min={item.starts_on} max={last} value={day} onChange={e => setSelected(e.target.value)} />
      <button className={SECONDARY_BUTTON} aria-label={t("goals.nextDay")} disabled={day >= last}
        onClick={() => setSelected(isoDayOffset(day, 1))}>›</button>
    </div>
    {failed ? <p role="alert">{t("common.error")}</p> : !rows ? <p role="status">{t("common.loading")}</p> :
      <div className="max-h-96 overflow-y-auto"><table className="w-full table-fixed text-right text-sm tabular-nums" aria-label={title}>
        <thead className="sticky top-0 bg-[var(--eh-bg)]"><tr>
          <th scope="col" className="w-[40%] text-left">{t("goals.member")}</th>
          <th scope="col">{t(day === today ? "goals.today" : "goals.forDay")}{!binary && <><br />{unit(item.mode, t)}</>}</th>
          <th scope="col">{t("goals.total")}<br />{unit(item.mode, t)}</th>
        </tr></thead>
        <tbody>{rows.map(member => <tr key={member.number} className={member.me ? "bg-[var(--eh-subtle)]" : ""}>
          <th scope="row" className="text-left">
            <span>{member.nickname || t("goals.memberNumber", { number: member.number })}</span>
            {member.me && <span className="ml-1 text-xs text-[var(--eh-salmon-deep)]">{t("goals.you")}</span>}
          </th>
          <td>{member.day_value == null ? <span aria-label={t("common.noData")}>—</span>
            : binary ? t(member.day_value ? "common.yes" : "common.no") : format(member.day_value)}
            {manualInput && member.manual && <small>{t("goals.enteredManually")}</small>}
          </td>
          <td>{format(member.total_value)}
            {manualInput && member.has_manual && <small>{t("goals.includesManual")}</small>}
          </td>
        </tr>)}</tbody>
      </table></div>}
    {me && <Nickname member={me} path={path} refresh={refresh} />}
  </section>;
}
