import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { apiRequest, type Activity, type IntervalRpe } from "../api";
import { ACTIVITY_TAGS } from "../contextTags";
import { INPUT, LABEL, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";
import { TagPicker } from "./TagPicker";

type Mark = { label: string; offset: string; rpe: number };

function initialMarks(activity: Activity | undefined): Mark[] {
  return (activity?.interval_rpe ?? []).map(item => ({
    label: item.label ?? "",
    offset: item.offset_sec == null ? "" : String(item.offset_sec),
    rpe: item.rpe,
  }));
}

export function ActivityContextForm({ activity, readOnly = false, onSaved }: {
  activity: Activity;
  readOnly?: boolean;
  onSaved: (activity: Activity) => void;
}) {
  const { t } = useTranslation();
  const [tags, setTags] = useState<string[]>(activity.tags ?? []);
  const [rpe, setRpe] = useState<number | "">(activity.rpe ?? "");
  const [marks, setMarks] = useState<Mark[]>(initialMarks(activity));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setTags(activity.tags ?? []);
    setRpe(activity.rpe ?? "");
    setMarks(initialMarks(activity));
    setSaved(false);
    setFailed(false);
  }, [activity.id]);

  function updateMark(index: number, change: Partial<Mark>) {
    setMarks(current => current.map((mark, i) => i === index ? { ...mark, ...change } : mark));
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (readOnly || saving) return;
    const interval_rpe: IntervalRpe[] = marks.map(mark => {
      const item: IntervalRpe = { rpe: mark.rpe };
      const label = mark.label.trim();
      if (label) item.label = label;
      if (mark.offset.trim() !== "") item.offset_sec = Number(mark.offset);
      return item;
    });
    setSaving(true);
    setFailed(false);
    try {
      const row = await apiRequest<Activity>(`/activities/${activity.id}/context`, {
        method: "PATCH",
        body: {
          tags,
          rpe: rpe === "" ? null : rpe,
          interval_rpe: interval_rpe.length ? interval_rpe : null,
        },
      });
      onSaved(row);
      setSaved(true);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  return <details className="mt-3">
    <summary className="cursor-pointer">{t("activityContext.summary")}</summary>
    <form className="mt-2 grid gap-3" onSubmit={submit}>
      <TagPicker
        tags={tags}
        options={ACTIVITY_TAGS}
        onChange={value => { setTags(value); setSaved(false); }}
        disabled={readOnly || saving}
        label={t("contextTags.activityTitle")}
      />
      <label className="block max-w-xs space-y-1">
        <span className={LABEL}>{t("activityContext.rpe")}</span>
        <select
          className={INPUT}
          aria-label={t("activityContext.rpe")}
          disabled={readOnly || saving}
          value={rpe}
          onChange={event => {
            setRpe(event.target.value === "" ? "" : Number(event.target.value));
            setSaved(false);
          }}
        >
          <option value="">{t("activityContext.rpeNone")}</option>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(value => (
            <option key={value} value={value}>{t("activityContext.rpeOption", { value })}</option>
          ))}
        </select>
      </label>
      <div>
        <span className={LABEL}>{t("activityContext.intervalTitle")}</span>
        <p className={`${MUTED} text-xs`}>{t("activityContext.intervalHint")}</p>
        {marks.length === 0 && <p className="mt-1 text-xs">{t("activityContext.intervalEmpty")}</p>}
        {marks.map((mark, index) => <div key={index} className="mt-2 grid gap-2 sm:grid-cols-[1fr_9rem_7rem_auto]">
          <input
            className={INPUT}
            aria-label={t("activityContext.intervalLabel") + " " + (index + 1)}
            placeholder={t("activityContext.intervalLabelPlaceholder")}
            maxLength={80}
            disabled={readOnly || saving}
            value={mark.label}
            onChange={event => { updateMark(index, { label: event.target.value }); setSaved(false); }}
          />
          <input
            className={INPUT}
            type="number"
            min={0}
            aria-label={t("activityContext.intervalOffset") + " " + (index + 1)}
            placeholder={t("activityContext.intervalOffset")}
            disabled={readOnly || saving}
            value={mark.offset}
            onChange={event => { updateMark(index, { offset: event.target.value }); setSaved(false); }}
          />
          <select
            className={INPUT}
            aria-label={t("activityContext.intervalRpe") + " " + (index + 1)}
            disabled={readOnly || saving}
            value={mark.rpe}
            onChange={event => { updateMark(index, { rpe: Number(event.target.value) }); setSaved(false); }}
          >
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(value => (
              <option key={value} value={value}>{t("activityContext.rpeOption", { value })}</option>
            ))}
          </select>
          <button
            type="button"
            className={SECONDARY_BUTTON}
            disabled={readOnly || saving}
            onClick={() => { setMarks(current => current.filter((_, i) => i !== index)); setSaved(false); }}
          >
            {t("activityContext.intervalRemove")}
          </button>
        </div>)}
        {!readOnly && <button
          type="button"
          className={SECONDARY_BUTTON + " mt-2"}
          disabled={saving || marks.length >= 100}
          onClick={() => { setMarks(current => [...current, { label: "", offset: "", rpe: 7 }]); setSaved(false); }}
        >
          {t("activityContext.intervalAdd")}
        </button>}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {!readOnly && <button type="submit" className={PRIMARY_BUTTON} disabled={saving}>
          {t("activityContext.save")}
        </button>}
        {readOnly && <span className={MUTED}>{t("activityContext.readOnly")}</span>}
        {saved && <span className="text-xs text-[var(--eh-ink-2)]">{t("activityContext.saved")}</span>}
        {failed && <span role="alert" className="text-xs text-[var(--eh-error)]">{t("activityContext.error")}</span>}
      </div>
    </form>
  </details>;
}
