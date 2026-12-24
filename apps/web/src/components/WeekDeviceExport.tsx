import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { API_PREFIX, apiRequest, type Compatibility } from "../api";
import { readSessionToken } from "../authSession";
import { Link } from "../router";
import { INPUT, LABEL, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";

type IntervalsCfg = { configured: boolean; key_hint: string | null; auth_mode?: string | null };

export function WeekDeviceExport({ base, version, owner }: { base: string; version: string; owner: boolean }) {
  const { t, i18n } = useTranslation();
  const [device, setDevice] = useState("garmin");
  const [format, setFormat] = useState("fit");
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState<Compatibility | null>(null);
  const [savedCfg, setSavedCfg] = useState<IntervalsCfg | null>(null);
  const [directConnected, setDirectConnected] = useState(false);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [key, setKey] = useState("");
  const [receipt, setReceipt] = useState<"direct" | "intervals" | null>(null);
  const locale = i18n.language.startsWith("ru") ? "ru" : "en";
  const query = new URLSearchParams({ device, format, version, locale }).toString();
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    setReport(null);
    setFailed(false);
    void apiRequest<{ compatibility: Compatibility }>(base + "/device?" + query, { signal: abort.signal })
      .then(data => { if (!abort.signal.aborted) setReport(data.compatibility); })
      .catch(() => { if (!abort.signal.aborted) setFailed(true); });
    if (owner) {
      void apiRequest<IntervalsCfg>("/integrations/intervals/config", { signal: abort.signal })
        .then(data => { if (!abort.signal.aborted) setSavedCfg(data); })
        .catch(() => { /* fallback to manual key input */ });
      void apiRequest<{ connected: boolean }>("/integrations/garmin/direct", { signal: abort.signal })
        .then(data => { if (!abort.signal.aborted) setDirectConnected(Boolean(data.connected)); })
        .catch(() => { /* direct Garmin is optional */ });
    }
    return () => abort.abort();
  }, [open, base, query, owner]);

  async function download() {
    if (!report?.compatible || saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const token = readSessionToken();
      const result = await fetch(API_PREFIX + base + "/device/export?" + query + "&acknowledge_warnings=" + (report.warnings.length > 0), {
        method: "POST", headers: token ? { Authorization: "Bearer " + token } : {},
      });
      if (!result.ok) throw new Error("Export failed");
      const url = URL.createObjectURL(await result.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = "workout." + format;
      link.click();
      URL.revokeObjectURL(url);
    } catch { setFailed(true); }
    finally { setSaving(false); }
  }

  async function sendDirect() {
    if (!report?.compatible || saving) return;
    setSaving(true); setFailed(false); setReceipt(null);
    try {
      await apiRequest(base + "/device/garmin?" + query + "&acknowledge_warnings=" + (report.warnings.length > 0), {
        method: "POST",
      });
      setReceipt("direct");
    } catch { setFailed(true); }
    finally { setSaving(false); }
  }

  async function send(useSaved = false) {
    if (!report?.compatible || saving) return;
    if (!useSaved && !key.trim()) return;
    setSaving(true); setFailed(false); setReceipt(null);
    try {
      await apiRequest(base + "/device/intervals?" + query + "&acknowledge_warnings=" + (report.warnings.length > 0), {
        body: useSaved ? {} : { api_key: key.trim() },
      });
      setReceipt("intervals");
    } catch { setFailed(true); }
    finally { setKey(""); setSaving(false); }
  }

  return <details className="my-3" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className={SECONDARY_BUTTON}>{t("calendar.watchFile")}</summary>
    {open && <div className="mt-2 grid gap-2 sm:grid-cols-2">
      <label className={LABEL}>{t("workout.device")}
        <select className={INPUT} value={device} disabled={saving} onChange={e => { setReport(null); setDevice(e.target.value); }}>
          {["garmin", "wahoo", "coros", "suunto", "apple_watch"].map(d => <option key={d} value={d}>{t("device." + d)}</option>)}
        </select>
      </label>
      <label className={LABEL}>{t("workout.exportFormat")}
        <select className={INPUT} value={format} disabled={saving} onChange={e => { setReport(null); setFormat(e.target.value); }}>
          {["fit", "zwo", "erg", "mrc", "ics"].map(f => <option key={f} value={f}>{t("format." + f)}</option>)}
        </select>
      </label>
      {report && <div className="sm:col-span-2 space-y-2">
        <p className={MUTED}>{t(report.compatible ? "workout.compatible" : "workout.incompatible")}</p>
        {report.warnings.map(w => <p key={w.code} className={MUTED}>{w.message}</p>)}
        <div className="flex flex-wrap gap-2">
          {report.compatible && <button type="button" className={SECONDARY_BUTTON} disabled={saving}
            onClick={() => void download()}>{t(report.warnings.length ? "workout.exportAck" : "calendar.downloadWorkout")}</button>}
          {report.compatible && owner && device === "garmin" && format === "fit" && directConnected && (
            <button type="button" className={PRIMARY_BUTTON} disabled={saving} onClick={() => void sendDirect()}>
              {t(report.warnings.length ? "garmin.sendAck" : "garmin.sendDirect")}
            </button>
          )}
          {report.compatible && owner && device === "garmin" && format === "fit" && savedCfg?.configured && (
            <button type="button" className={directConnected ? SECONDARY_BUTTON : PRIMARY_BUTTON}
              disabled={saving} onClick={() => void send(true)}>
              {t(report.warnings.length ? "garmin.sendAck" : "garmin.send")}
            </button>
          )}
        </div>
        {receipt === "direct" && <p role="status" className="text-sm text-[var(--eh-ink)]">{t("garmin.directReceipt")}</p>}
        {receipt === "intervals" && <p role="status" className="text-sm text-[var(--eh-ink)]">{t("garmin.receipt")}</p>}
        {report.compatible && owner && device === "garmin" && format === "fit" && directConnected && (
          <p className={MUTED}>
            {t("garmin.directSaved")} ·{" "}
            <Link to="/settings#garmin" className="underline">{t("garminDirect.manage")}</Link>
          </p>
        )}
        {report.compatible && owner && device === "garmin" && format === "fit" && (
          savedCfg?.configured ? (
            <p className={MUTED}>
              {savedCfg.auth_mode === "oauth"
                ? "Intervals.icu · OAuth"
                : `Intervals.icu (${savedCfg.key_hint ?? ""})`} ·{" "}
              <Link to="/settings#intervals" className="underline">{t("settings.intervalsSavedManage")}</Link>
            </p>
          ) : (
            <details className="mt-2">
              <summary>{t("garmin.sendTitle")}</summary>
              <p className={MUTED}>
                {t("garmin.sendHint")}{" "}
                <a className="underline" href="https://intervals.icu/settings" target="_blank" rel="noreferrer">Intervals.icu</a>
                {" · "}
                <Link to="/settings#intervals" className="underline">{t("settings.intervalsSaveLink")}</Link>
              </p>
              <label className={LABEL}>{t("garmin.intervalsKey")}
                <input type="password" autoComplete="off" className={INPUT} value={key} onChange={e => { setKey(e.target.value); setReceipt(null); }} />
              </label>
              <button type="button" className={SECONDARY_BUTTON} disabled={saving || !key.trim()} onClick={() => void send(false)}>
                {t(report.warnings.length ? "garmin.sendAck" : "garmin.send")}</button>
            </details>
          )
        )}
      </div>}
      {failed && <p role="alert" className={MUTED}>{t("common.error")}</p>}
    </div>}
  </details>;
}
