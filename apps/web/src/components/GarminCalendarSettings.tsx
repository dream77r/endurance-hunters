import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { ApiError, apiRequest } from "../api";
import { INPUT, LABEL, MUTED, SECONDARY_BUTTON } from "../styles";

const path = "/integrations/garmin/calendar";
type Status = { connected: boolean; count: number; updated_at: string | null; failed: boolean };

export function GarminCalendarSettings({ canSave }: { canSave: boolean }) {
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState<Status | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const abort = new AbortController();
    void apiRequest<Status>(path, { signal: abort.signal }).then(data => {
      if (!abort.signal.aborted) setStatus(data);
    }).catch(() => { if (!abort.signal.aborted) setError("common.error"); });
    return () => abort.abort();
  }, [retry]);

  async function update(action: "connect" | "refresh" | "disconnect") {
    setBusy(true);
    setError("");
    try {
      if (action === "disconnect") {
        await apiRequest(path, { method: "DELETE" });
        setStatus({ connected: false, count: 0, updated_at: null, failed: false });
      } else {
        const result = action === "refresh"
          ? await apiRequest<Status>(path + "/refresh", { method: "POST" })
          : await apiRequest<Status>(path, { method: "PUT", body: {
            url: url.trim(), timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
          } });
        setStatus(result);
      }
    } catch (err) {
      setError(err instanceof ApiError && err.status === 422 ? "garminFeed.invalid" : "common.error");
    } finally {
      setUrl("");
      setBusy(false);
    }
  }

  return <details className="journal-fold">
    <summary>{t("garminFeed.title")}</summary>
    <p className={MUTED}>{t("garminFeed.scope")}</p>
    {error && <p role="alert">{t(error)}</p>}
    {!status && (error ? <button className={SECONDARY_BUTTON} onClick={() => {
      setError(""); setRetry(n => n + 1);
    }}>{t("planner.retry")}</button> : <p role="status">{t("common.loading")}</p>)}
    {status?.connected ? <>
      {status.updated_at && <p role="status">{t("garminFeed.result", {
        count: status.count, date: new Date(status.updated_at).toLocaleString(i18n.language),
      })}</p>}
      {status.failed && <p role="alert">{t("garminFeed.failed")}</p>}
      <div className="flex flex-wrap gap-2">
        <button className={SECONDARY_BUTTON} disabled={busy} onClick={() => void update("refresh")}>{t("garminFeed.refresh")}</button>
        <button className={SECONDARY_BUTTON} disabled={busy} onClick={() => void update("disconnect")}>{t("garminFeed.disconnect")}</button>
      </div>
    </> : status && (canSave ? <form className="mt-2 grid gap-2" onSubmit={e => {
      e.preventDefault(); void update("connect");
    }}>
      <p>{t("garminFeed.steps")}</p>
      <p>
        <a className="font-semibold text-[var(--eh-salmon-deep)] underline underline-offset-4"
          href="https://connect.garmin.com/modern/calendar" target="_blank" rel="noreferrer">
          {t("garminFeed.openCalendar")}
        </a>
      </p>
      <p className={MUTED}>{t("garminFeed.privacy")}</p>
      <label className={LABEL}>{t("garminFeed.link")}<input type="password" className={INPUT}
        autoComplete="off" spellCheck={false} maxLength={2048} required value={url}
        onChange={e => setUrl(e.target.value)} /></label>
      <button className={SECONDARY_BUTTON} disabled={!url.trim() || busy}>{t("garminFeed.connect")}</button>
    </form> : <p className={MUTED}>{t("garminFeed.storage")}</p>)}
  </details>;
}
