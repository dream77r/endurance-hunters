import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest, ApiError } from "../../api";
import { journalDate } from "../../format";
import { BODY, CARD, INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../../styles";
import { SegmentRoute, type Sample } from "./SegmentRoute";
import type { Category, SegmentData } from "./Segments";
import { caption, errorKey, field, row, time, type BoardControls, type Run } from "./shared";

type Case = {
  id: string; segment_id: string; alias: string; day: string; elapsed_ms: number; category: Category;
  status: "pending" | "approved"; own: boolean; evidence: string; track: Sample[]; reason: string | null;
};
type Queue = { items: Case[]; more: boolean };

export function SegmentReview({ data, run, fail }: { data: SegmentData; run: Run; fail: BoardControls["fail"] }) {
  const { t, i18n } = useTranslation();
  // Changing the catalogue resets pagination before requesting fresh private records.
  const [page, setPage] = useState({ data, offset: 0 });
  const offset = page.data === data ? page.offset : 0;
  const [queue, setQueue] = useState<Queue>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setQueue(undefined);
    setError("");
    apiRequest<Queue>("/community/segments/review" + (offset ? "?offset=" + offset : ""), { signal })
      .then(value => { if (!signal.aborted) setQueue(value); })
      .catch(e => {
        if (signal.aborted) return;
        if (e instanceof ApiError && e.status === 403) fail(e);
        else setError(errorKey(e));
      });
    return () => controller.abort();
  }, [data, offset]);
  if (error) return <p role="alert">{t(error)}</p>;
  if (!queue) return <p role="status">{t("common.loading")}</p>;
  return <>
    <div className={row}>
      <h3>{t("segments.judge")}</h3>
      <div className="flex flex-wrap gap-2">
        {offset > 0 && <button className={SECONDARY_BUTTON} onClick={() => setPage({ data, offset: offset - 8 })}>{t("segments.prev")}</button>}
        {queue.more && <button className={SECONDARY_BUTTON} onClick={() => setPage({ data, offset: offset + 8 })}>{t("segments.next")}</button>}
      </div>
    </div>
    {!queue.items.length && <p>{t("segments.nothing")}</p>}
    {queue.items.map(item => {
      const segment = data.segments.find(s => s.id === item.segment_id);
      return <article key={item.id} className={CARD + " grid gap-3"}>
        <header className={row}>
          <h3>{segment?.name ?? item.segment_id} · {item.alias}</h3>
          <strong>{time(item.elapsed_ms)}</strong>
        </header>
        <p className={caption}>{journalDate(item.day, i18n.language)} UTC · {t("segments." + item.category)}
          {" · "}{t("segments." + item.status)}</p>
        {item.own ? <p className={BODY}>{t("segments.own")}</p> : <>
          {segment && item.track.length > 0 && <SegmentRoute route={segment.route} track={item.track} />}
          {item.track.length > 0 && <TrackPoints points={item.track} />}
          {item.evidence && <p className={BODY}>{t("segments.evidence")} · {item.evidence}</p>}
          {item.reason && <p className={BODY}>{t("segments.reason", { reason: item.reason })}</p>}
          <Decision key={item.status} item={item} run={run} onDecided={() => setQueue(undefined)}
            onInvalidated={() => setQueue(current => current && ({
              ...current, items: current.items.filter(c => c.id !== item.id),
            }))} />
        </>}
      </article>;
    })}
  </>;
}

// Never mount tens of thousands of GPS samples in the browser.
function TrackPoints({ points }: { points: Sample[] }) {
  const { t } = useTranslation();
  const [first, setFirst] = useState(0);
  return <details>
    <summary className="cursor-pointer font-semibold">{t("segments.samples", { count: points.length })}</summary>
    <p className={caption}>{t("segments.columns")}</p>
    <ol className="my-2 max-h-60 overflow-auto text-xs">
      {points.slice(first, first + 100).map(([lat, lon, ms], i) => <li key={i}>{lat} · {lon} · {time(ms)}</li>)}
    </ol>
    <div className={row}>
      {first > 0 && <button className={SECONDARY_BUTTON} onClick={() => setFirst(first - 100)}>{t("segments.prev")}</button>}
      {first + 100 < points.length &&
        <button className={SECONDARY_BUTTON} onClick={() => setFirst(first + 100)}>{t("segments.next")}</button>}
    </div>
  </details>;
}

function Decision({ item, run, onDecided, onInvalidated }: {
  item: Case; run: Run; onDecided: () => void; onInvalidated: () => void;
}) {
  const { t } = useTranslation();
  const [verified, setVerified] = useState(false);
  const [reason, setReason] = useState("");
  const pending = item.status === "pending";
  const valid = reason.trim().length >= 3;
  function decide(approve: boolean) {
    void run(async () => {
      try {
        await apiRequest("/community/segments/review/" + encodeURIComponent(item.id),
          { body: { approve, verified, reason: reason.trim(), expected_status: item.status } });
      } catch (error) {
        // Discard coordinates, evidence and the decision together, even offline.
        if (error instanceof ApiError && [404, 409, 410].includes(error.status)) onInvalidated();
        throw error;
      }
      onDecided();
    }, "common.saved", {
      404: "segments.reviewChanged", 409: "segments.reviewChanged", 410: "segments.reviewChanged",
    });
  }
  return <div className="grid gap-3">
    {!pending && <p className={BODY}>{t("segments.removeHint")}</p>}
    <label className={field}>{t("segments.decision")}
      <input className={INPUT} minLength={3} maxLength={160} required value={reason} onChange={e => setReason(e.target.value)} />
    </label>
    <p className={caption}>{t("segments.decisionHint")}</p>
    {pending && <label className="flex items-start gap-3">
      <input type="checkbox" checked={verified} onChange={e => setVerified(e.target.checked)} />
      {t("segments.verified")}
    </label>}
    <div className={row}>
      {pending && <button className={PRIMARY_BUTTON} disabled={!valid || !verified}
        onClick={() => decide(true)}>{t("segments.approve")}</button>}
      <button className={SECONDARY_BUTTON} disabled={!valid}
        onClick={() => decide(false)}>{t(pending ? "segments.reject" : "segments.remove")}</button>
    </div>
  </div>;
}
