import { useState } from "react";
import { useTranslation } from "react-i18next";
import { WorkoutBlocks } from "./WorkoutBlocks";
import { ApiError, apiRequest } from "../api";
import { INPUT, LABEL, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON, SUBTLE_CARD } from "../styles";

type Version = {
  scheduled_date: string; name?: string; workout_dsl: string; duration_sec: number | null; status: string;
};
type Diff = { before: Version; after: Version; snapshot_id?: string };

export function SessionChange({ base, name, day, dsl, version, sport, rest = false, onChanged, onClose }: {
  base: string; name: string; day: string; dsl: string; version: string; rest?: boolean; sport?: string;
  onChanged: () => void; onClose: () => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(name);
  const [scheduled, setScheduled] = useState(day);
  const [steps, setSteps] = useState(dsl);
  const [diff, setDiff] = useState<Diff | null>(null);
  const [snapshot, setSnapshot] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function act(mode: "preview" | "apply" | "undo") {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const trimmedName = title.trim();
      const body = mode === "undo" ? { snapshot_id: snapshot }
        : rest ? { skip: true, version }
          : { date: scheduled, dsl: steps, version, ...(trimmedName && trimmedName !== name ? { name: trimmedName } : {}) };
      const result = await apiRequest<Diff>(base + "/" + mode, { method: "POST", body });
      if (mode === "preview") setDiff(result);
      else {
        if (mode === "apply") setSnapshot(result.snapshot_id!);
        onChanged();
        if (mode === "undo") onClose();
      }
    } catch (e) {
      setError(t(e instanceof ApiError && e.status === 409 ? "calendar.changeConflict" : "common.error"));
    } finally {
      setBusy(false);
    }
  }
  return <section className={SUBTLE_CARD + " my-3 grid gap-2"} aria-label={name}>
    <h4 className="font-medium">{name}</h4>
    {!rest && !snapshot && <>
      <label className={LABEL}>{t("workout.name")}
        <input className={INPUT} type="text" maxLength={120} value={title} disabled={busy}
          onChange={e => { setTitle(e.target.value); setDiff(null); }} />
      </label>
      <label className={LABEL}>{t("calendar.sessionDate")}
        <input className={INPUT} type="date" value={scheduled} disabled={busy}
          onChange={e => { setScheduled(e.target.value); setDiff(null); }} />
      </label>
      <WorkoutBlocks sport={sport} disabled={busy} value={steps} update={value => { setSteps(value); setDiff(null); }} />

    </>}
    {diff && <dl className="grid gap-2 sm:grid-cols-2">
      {(["before", "after"] as const).map(side => (
        <div key={side}><dt className={MUTED}>{t("calendar." + side)}</dt>
          <dd>
            {diff[side].name ? <strong>{diff[side].name} · </strong> : null}
            {diff[side].scheduled_date} · <span>{diff[side].status === "skipped" ? t("calendar.restDay") : diff[side].workout_dsl}</span>
          </dd>
        </div>
      ))}
    </dl>}
    {error && <p role="alert">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {!diff && !snapshot && <>
        <button className={PRIMARY_BUTTON} disabled={busy} onClick={() => void act("apply")}>{t("common.save")}</button>
        <button className={SECONDARY_BUTTON} disabled={busy} onClick={() => void act("preview")}>{t("calendar.previewChange")}</button>
      </>}
      {diff && !snapshot && <button className={PRIMARY_BUTTON} disabled={busy} onClick={() => void act("apply")}>{t("common.save")}</button>}
      {snapshot && <button className={SECONDARY_BUTTON} disabled={busy} onClick={() => void act("undo")}>{t("calendar.undoChange")}</button>}
      <button className={SECONDARY_BUTTON} disabled={busy} onClick={onClose}>{t("common.close")}</button>
    </div>
  </section>;
}
