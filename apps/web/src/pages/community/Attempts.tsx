import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest, ApiError } from "../../api";
import { journalDate } from "../../format";
import { BODY, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../styles";
import { caption, ConfirmAction, errorKey, field, line, row, time, type BoardControls, type Run } from "./shared";
import type { Segment } from "./Segments";

type Candidate = {
  id: string; start_at: string; day: string; fingerprint: string;
  digest: string; elapsed_ms: number; point_count: number;
};

export function Attempts({ segment, run, status, fail }: BoardControls & { segment: Segment }) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const path = "/community/segments/" + encodeURIComponent(segment.id);
  const pending = new Set(status.segment_deliveries?.filter(d => d.segment_id === segment.id).map(d => d.fingerprint));
  const attempts = segment.attempts.filter(a => !pending.has(a.fingerprint));
  return <section>
    <div className={row}>
      <h4>{t("segments.mine")}</h4>
      <button className={SECONDARY_BUTTON} aria-expanded={open} onClick={() => setOpen(!open)}>
        {t(open ? "segments.close" : "segments.search")}
      </button>
    </div>
    {!attempts.length && !pending.size && <p className={BODY + " mt-2"}>{t("segments.noAttempts")}</p>}
    {attempts.map(a => <div className={line + " mt-3"} key={a.fingerprint}>
      <div>
        <strong>{time(a.elapsed_ms)} · {t("segments." + a.category)}</strong>
        <p className={caption}>{journalDate(a.day, i18n.language)} UTC</p>
        {a.reason && <p className={BODY}>{t("segments.reason", { reason: a.reason })}</p>}
      </div>
      <span className={caption}>{t("segments." + a.status)}</span>
      {a.status !== "withdrawing" && <ConfirmAction label={t("community.withdraw")} hint={t("segments.withdrawHint")}
        confirm={t("segments.confirmWithdraw")} onConfirm={() => run(() => apiRequest(
          path + "/attempts/" + encodeURIComponent(a.fingerprint), { method: "DELETE" },
        ))} />}
    </div>)}
    {open && <Candidates segment={segment} path={path} run={run} fail={fail} close={() => setOpen(false)} />}
  </section>;
}

function Candidates({ segment, path, run, fail, close }: {
  segment: Segment; path: string; run: Run; fail: BoardControls["fail"]; close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [options, setOptions] = useState<Candidate[]>();
  const [error, setError] = useState("");
  const [chosen, setChosen] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setChosen(undefined);
    setOptions(undefined);
    setError("");
    apiRequest<{ activities: Candidate[] }>(path + "/candidates", { signal })
      .then(data => {
        if (signal.aborted) return;
        const known = new Set(segment.attempts.map(a => a.fingerprint));
        setOptions(data.activities.filter(a => !known.has(a.fingerprint)));
      })
      .catch(e => {
        if (signal.aborted) return;
        if (e instanceof ApiError && e.status === 403) fail(e);
        else setError(errorKey(e));
      });
    return () => controller.abort();
  }, [path, segment]);

  return <div className="mt-4">
    <p className={BODY + " mb-2"}>{t("segments.searchHint")}</p>
    {error ? <p role="alert">{t(error)}</p> : !options ? <p role="status">{t("common.loading")}</p> :
      !options.length && <p>{t("segments.noMatches")}</p>}
    {options?.map(c => <div className={line} key={c.id}>
      <div>
        <strong>{time(c.elapsed_ms)} · {journalDate(c.day, i18n.language)} UTC</strong>
        <p className={caption}>{t("community.localStart")} · {new Date(c.start_at).toLocaleString(i18n.language,
          { dateStyle: "medium", timeStyle: "short" })}</p>
        <a className="journal-link" href={"/pro?activity=" + encodeURIComponent(c.id)} target="_blank" rel="noreferrer">
          {t("community.diary")} · {c.id.slice(0, 8)} ↗
        </a>
      </div>
      {chosen !== c.id ? <button className={SECONDARY_BUTTON} onClick={() => setChosen(c.id)}>{t("segments.choose")}</button>
        : <form className="grid w-full gap-3 rounded-xl bg-[var(--eh-subtle)] p-4" onSubmit={e => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const evidence = String(form.get("evidence")).trim();
          void run(async () => {
            await apiRequest(path + "/attempts", { body: {
              activity_id: c.id, digest: c.digest, category: form.get("category"), evidence, consent: true,
            } });
            close();
          }, undefined, { 409: "segments.conflict", 422: "segments.invalidAttempt" });
        }}>
          <label className={field}>{t("segments.category")}
            <select className={INPUT} name="category">
              {["open", "men", "women"].map(k => <option key={k} value={k}>{t("segments." + k)}</option>)}
            </select>
          </label>
          <label className={field}>{t("segments.evidence")}
            <input className={INPUT} minLength={3} maxLength={160} autoComplete="off" name="evidence" required />
          </label>
          <p className={caption}>{t("segments.evidenceHint")}</p>
          <p className={BODY}>{t("segments.consent", { name: segment.name, count: c.point_count })}</p>
          <div className="flex flex-wrap items-center gap-3">
            <button className={PRIMARY_BUTTON}>{t("community.send")}</button>
            <button type="button" className="journal-link" onClick={() => setChosen(undefined)}>{t("common.cancel")}</button>
          </div>
        </form>}
    </div>)}
  </div>;
}
