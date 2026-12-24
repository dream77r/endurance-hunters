import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { apiRequest, type Activity, type StateWindow } from "../api";
import { normalizeSport } from "../analyticsCards";
import { INPUT, LABEL, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";
import {
  DEFAULT_SHARE_FIELDS,
  PROJECT_URL,
  morningKeys,
  performanceKeys,
  drawShareCard,
  type CardMetrics,
  type ShareCardFields,
  type ShareCardFormat,
  type ShareCardHero,
  type ShareCardLabels,
  type ShareCardTheme,
} from "./shareCardCanvas";

function formatShortDate(iso: string | null, locale: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  try {
    return new Intl.DateTimeFormat(locale === "en" ? "en-US" : "ru-RU", {
      day: "numeric",
      month: "short",
    })
      .format(date)
      .replace(".", "");
  } catch {
    return iso.slice(0, 10);
  }
}

const SHARE_CARD_SPORT_KEYS: Partial<Record<ReturnType<typeof normalizeSport>, string>> = {
  run: "run",
  bike: "ride",
  swim: "swim",
  strength: "strength",
  nordic_ski: "nordic_ski",
  roller_ski: "roller_ski",
  ski_erg: "ski_erg",
  alpine_ski: "alpine_ski",
  backcountry_ski: "backcountry_ski",
  snowboard: "snowboard",
  hockey: "hockey",
  rowing: "rowing",
  crossfit: "crossfit",
};

function localizedSport(sport: string, t: (key: string, options?: { defaultValue?: string }) => string): string {
  const key = sport.toLowerCase();
  if (key.includes("walk") || key.includes("hike")) {
    return t("shareCard.sports.walk", { defaultValue: sport });
  }
  const shareKey = SHARE_CARD_SPORT_KEYS[normalizeSport(sport)];
  if (shareKey) return t(`shareCard.sports.${shareKey}`, { defaultValue: sport });
  return t("shareCard.sports.other", { defaultValue: sport });
}

function defaultActivityTitle(activity: Activity, t: (key: string, options?: { defaultValue?: string }) => string): string {
  if (activity.name?.trim()) return activity.name.trim();
  return localizedSport(activity.sport, t);
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/png");
  });
}

type Performance = {
  average_power_watts: number | null;
  np_watts: number | null;
  intensity_factor: number | null;
  score: number | null;
  training_load: number | null;
};

function useCardMetrics(activity: Activity | undefined): CardMetrics {
  const { t } = useTranslation();
  const [data, setData] = useState<{ id: string; performance: Performance | null; morning?: StateWindow["metrics"] }>();
  const id = activity?.id;
  const start = activity?.start_at;
  const sport = normalizeSport(activity?.sport);
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const { signal } = controller;
    const date = start ? new Date(start) : null;
    const offset = date ? -date.getTimezoneOffset() : 0;
    const day = date && Number.isFinite(date.getTime())
      ? new Date(date.getTime() + offset * 60000).toISOString().slice(0, 10) : null;
    const zone = (offset < 0 ? "-" : "+") + String(Math.floor(Math.abs(offset) / 60)).padStart(2, "0")
      + ":" + String(Math.abs(offset) % 60).padStart(2, "0");
    const params = new URLSearchParams({ date: day ?? "", zone_offset: zone, morning: "true" });
    void Promise.all([
      apiRequest<Performance>(`/activities/${encodeURIComponent(id)}/performance`, { signal }).catch(() => null),
      day ? apiRequest<StateWindow>("/state-window?" + params, { signal }).catch(() => null) : null,
    ]).then(([performance, state]) => {
      if (signal.aborted) return;
      setData({ id, performance, morning: day && state?.date === day ? state.metrics : undefined });
    });
    return () => controller.abort();
  }, [id, start]);

  return useMemo(() => {
    const result: CardMetrics = {};
    if (!data || data.id !== id) return result;
    const add = (key: keyof CardMetrics, number: number | null | undefined, unit: string) => {
      if (number != null && Number.isFinite(number)) {
        result[key] = { label: t(`shareCard.${key}`), value: String(Math.round(number)), unit };
      }
    };
    const perf = data.performance;
    add("averagePower", perf?.average_power_watts, t("shareCard.watts"));
    add("normalizedPower", perf?.np_watts, t("shareCard.watts"));
    add("ftpPercent", perf?.intensity_factor == null ? null : perf.intensity_factor * 100, "% FTP");
    add("stress", perf?.score, sport === "run" ? "rTSS" : sport === "swim" ? "sTSS" : "TSS");
    add("trainingLoad", perf?.training_load, "");
    const morning = data.morning;
    if (morning) {
      const minutes = morning.sleep_duration_minutes?.value;
      if (minutes != null && Number.isFinite(minutes) && minutes > 0) {
        const total = Math.round(minutes);
        result.sleepTime = {
          label: t("shareCard.sleepTime"),
          value: Math.floor(total / 60) + " " + t("unit.hour") + " " + (total % 60) + " " + t("unit.minute"),
          unit: "",
        };
      }
      add("hrv", morning.hrv_rmssd_ms?.value ?? morning.hrv_sdnn_ms?.value, t("unit.ms"));
      add("restingPulse", morning.resting_heart_rate_bpm?.value, t("unit.bpm"));
      add("battery", morning.body_battery_at_wake?.value, "/100");
      add("sleepScore", morning.sleep_score?.value, "/100");
    }
    return result;
  }, [data, id, sport, t]);
}

export function ShareCardModal({
  activities,
  onClose,
}: {
  activities: Activity[];
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = (i18n.resolvedLanguage ?? "ru").startsWith("en") ? "en" : "ru";
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const photoUrlRef = useRef<string | null>(null);

  const [selectedId, setSelectedId] = useState(activities[0]?.id ?? "");
  const selected = useMemo(
    () => activities.find((item) => item.id === selectedId) ?? activities[0],
    [activities, selectedId],
  );
  const metrics = useCardMetrics(selected);
  const extraKeys = performanceKeys.filter(key => metrics[key]);
  const availableMorning = morningKeys.filter(key => metrics[key]);
  const [format, setFormat] = useState<ShareCardFormat>("story");
  const [theme, setTheme] = useState<ShareCardTheme>("journal");
  const [fields, setFields] = useState<ShareCardFields>(DEFAULT_SHARE_FIELDS);
  const [columns, setColumns] = useState<"auto" | 2 | 3>("auto");
  const [numberSize, setNumberSize] = useState(100);
  const [includeLink, setIncludeLink] = useState(true);
  const [hero, setHero] = useState<ShareCardHero>("distance");
  const [title, setTitle] = useState(() => (selected ? defaultActivityTitle(selected, t) : ""));
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    if (selected) setTitle(defaultActivityTitle(selected, t));
  }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    return () => {
      if (photoUrlRef.current) URL.revokeObjectURL(photoUrlRef.current);
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const labels: ShareCardLabels = useMemo(
    () => ({
      brand: t("brand.name"),
      sportLabel: selected ? localizedSport(selected.sport, t) : "",
      duration: t("shareCard.duration"),
      pace: t("shareCard.pace"),
      speed: t("shareCard.speed"),
      rpe: t("shareCard.rpe"),
      unitKm: t("shareCard.unitKm"),
      unitKmh: t("shareCard.unitKmh"),
      unitMinKm: t("shareCard.unitMinKm"),
      unitMin100m: t("shareCard.unitMin100m"),
    }),
    [selected, t],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !selected) return;
    const paint = () => drawShareCard(canvas, {
      activity: selected,
      format,
      theme,
      title: title.trim() || localizedSport(selected.sport, t),
      dateLabel: formatShortDate(selected.start_at ?? selected.created_at, locale),
      photo,
      labels,
      fields,
      metrics,
      hero,
      columns,
      numberScale: numberSize / 100,
      includeLink,
    });
    paint();
    let active = true;
    if (document.fonts && !document.fonts.check('700 28px "JetBrains Mono"', "Endurance Вт")) {
      void document.fonts.load('700 28px "JetBrains Mono"', "Endurance Вт")
        .then(() => { if (active) paint(); }).catch(() => undefined);
    }
    return () => { active = false; };
  }, [fields, format, hero, columns, numberSize, includeLink, labels, metrics, locale, photo, selected, t, theme, title]);

  function toggleField(key: keyof ShareCardFields) {
    setFields((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  function handlePhotoChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (photoUrlRef.current) URL.revokeObjectURL(photoUrlRef.current);
    const url = URL.createObjectURL(file);
    photoUrlRef.current = url;
    const img = new Image();
    img.onload = () => {
      setPhoto(img);
      setStatus(null);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      photoUrlRef.current = null;
      setPhoto(null);
      setStatus(t("shareCard.photoError"));
    };
    img.src = url;
  }

  function clearPhoto() {
    if (photoUrlRef.current) URL.revokeObjectURL(photoUrlRef.current);
    photoUrlRef.current = null;
    setPhoto(null);
  }

  async function downloadPng() {
    const canvas = canvasRef.current;
    if (!canvas || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const blob = await canvasToBlob(canvas);
      if (!blob) throw new Error("blob_failed");
      const day = (selected?.start_at ?? selected?.created_at ?? "workout").slice(0, 10);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `endurance-hunters-${day}.png`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(t("shareCard.downloaded"));
    } catch {
      setStatus(t("shareCard.exportError"));
    } finally {
      setBusy(false);
    }
  }

  async function sharePng() {
    const canvas = canvasRef.current;
    if (!canvas || busy) return;
    setBusy(true);
    setStatus(null);
    try {
      const blob = await canvasToBlob(canvas);
      if (!blob) throw new Error("blob_failed");
      const day = (selected?.start_at ?? selected?.created_at ?? "workout").slice(0, 10);
      const file = new File([blob], `endurance-hunters-${day}.png`, { type: "image/png" });
      const payload = { files: [file], title: title.trim() || t("brand.name") };
      const linked = { ...payload, url: PROJECT_URL };
      if (navigator.canShare?.(payload)) {
        await navigator.share(includeLink && navigator.canShare(linked) ? linked : payload);
        setStatus(null);
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatus(t("shareCard.downloaded"));
    } catch (caught) {
      if (caught instanceof DOMException && caught.name === "AbortError") return;
      setStatus(t("shareCard.exportError"));
    } finally {
      setBusy(false);
    }
  }

  if (!selected) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-3 sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-card-title"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="max-h-[92dvh] w-full max-w-3xl overflow-auto rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-subtle)] p-4 shadow-2xl sm:p-6">
        <div className="sticky top-0 z-10 flex items-center justify-between gap-3 bg-[var(--eh-subtle)] pb-3">
          <h3 id="share-card-title" className="text-lg font-bold text-[var(--eh-ink)]">
            {t("shareCard.modalTitle")}
          </h3>
          <button type="button" className={SECONDARY_BUTTON} onClick={onClose}>
            {t("common.close")}
          </button>
        </div>

        <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_18rem] md:items-start">
          <div className="flex items-center justify-center rounded-2xl bg-[var(--eh-subtle)] p-3">
            <canvas
              ref={canvasRef}
              aria-label={t("shareCard.previewLabel")}
              className={`block max-h-[58dvh] w-auto max-w-full rounded-xl shadow-lg ${
                format === "story" ? "aspect-[9/16]" : "aspect-[4/5]"
              }`}
            />
          </div>

          <div className="grid gap-3">
            {activities.length > 1 && (
              <label className="grid gap-1">
                <span className={LABEL}>{t("shareCard.workout")}</span>
                <select
                  className={INPUT}
                  value={selected.id}
                  onChange={(event) => {
                    setFields(prev => {
                      const next = { ...prev };
                      for (const key of morningKeys) next[key] = false;
                      return next;
                    });
                    setSelectedId(event.target.value);
                  }}
                >
                  {activities.map((item) => (
                    <option key={item.id} value={item.id}>
                      {formatShortDate(item.start_at ?? item.created_at, locale)} · {defaultActivityTitle(item, t)}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="grid gap-1">
              <span className={LABEL}>{t("shareCard.cardTitle")}</span>
              <input
                type="text"
                className={INPUT}
                maxLength={40}
                value={title}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>

            <div className="grid gap-1">
              <span className={LABEL}>{t("shareCard.style")}</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  className={theme === "journal" ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                  onClick={() => setTheme("journal")}
                >
                  {t("shareCard.styleJournal")}
                </button>
                <button
                  type="button"
                  className={theme === "photo" ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                  onClick={() => setTheme("photo")}
                >
                  {t("shareCard.stylePhoto")}
                </button>
              </div>
            </div>

            <div className="grid gap-1">
              <span className={LABEL}>{t("shareCard.format")}</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  className={format === "story" ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                  onClick={() => setFormat("story")}
                >
                  {t("shareCard.formatStory")}
                </button>
                <button
                  type="button"
                  className={format === "post" ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                  onClick={() => setFormat("post")}
                >
                  {t("shareCard.formatPost")}
                </button>
              </div>
            </div>

            <div className="grid gap-1.5">
              <label className={LABEL}>
                <span className="flex justify-between">
                  {t("shareCard.numberSize")} <span className="tabular-nums">{numberSize}%</span>
                </span>
                <input type="range" min={80} max={130} step={5} value={numberSize}
                  className="block h-8 w-full cursor-pointer accent-[#f06e50]"
                  aria-label={t("shareCard.numberSize")} aria-valuetext={numberSize + "%"}
                  onChange={event => setNumberSize(event.currentTarget.valueAsNumber)} />
              </label>
              <div className="grid grid-cols-3 gap-1" role="group" aria-label={t("shareCard.columns")}>
                {(["auto", 2, 3] as const).map(count => (
                  <button type="button" key={count} aria-pressed={columns === count}
                    className={`min-h-10 rounded-lg text-xs font-semibold ${columns === count
                      ? "bg-[var(--eh-ink)] text-[var(--eh-page)]"
                      : "bg-[var(--eh-page)] text-[var(--eh-ink-2)]"}`}
                    onClick={() => setColumns(count)}>
                    {t(`shareCard.columns_${count}`)}
                  </button>
                ))}
              </div>
              <label className="inline-flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4 accent-[#f06e50]" checked={includeLink}
                  onChange={event => setIncludeLink(event.currentTarget.checked)} />
                {t("shareCard.link", { domain: new URL(PROJECT_URL).hostname })}
              </label>
            </div>

            <div className="grid gap-1.5">
              <span className={LABEL}>{t("shareCard.heroMetric")}</span>
              <div className="flex flex-wrap gap-1.5">
                {([
                  ["distance", "shareCard.fieldDistance", fields.distance && selected.distance_m != null && selected.distance_m > 0],
                  ["duration", "shareCard.fieldDuration", fields.duration && selected.duration_sec != null && selected.duration_sec > 0],
                  ["rate", "shareCard.fieldRate", fields.rate && selected.distance_m != null && selected.duration_sec != null],
                  ["rpe", "shareCard.fieldRpe", fields.rpe && selected.rpe != null],
                  ...extraKeys.map(key => [key, `shareCard.${key}`, true]),
                ] as Array<[ShareCardHero, string, boolean]>)
                  .filter(([, , available]) => available)
                  .map(([key, labelKey]) => {
                    const active = hero === key && fields[key];
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setFields(prev => ({ ...prev, [key]: true }));
                          setHero(key);
                        }}
                        className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                          active
                            ? "bg-[var(--eh-salmon)] text-white"
                            : "border border-[var(--eh-border)] bg-[var(--eh-bg)] text-[var(--eh-ink-3)] hover:text-[var(--eh-ink)]"
                        }`}
                      >
                        {t(labelKey)}
                      </button>
                    );
                  })}
              </div>
            </div>

            <div className="grid gap-1.5">
              <span className={LABEL}>{t("shareCard.showFields")}</span>
              <div className="flex flex-wrap gap-1.5">
                {([
                  ["distance", "shareCard.fieldDistance", selected.distance_m != null && selected.distance_m > 0],
                  ["duration", "shareCard.fieldDuration", selected.duration_sec != null && selected.duration_sec > 0],
                  ["rate", "shareCard.fieldRate", selected.distance_m != null && selected.duration_sec != null],
                  ["rpe", "shareCard.fieldRpe", selected.rpe != null],
                  ...extraKeys.map(key => [key, `shareCard.${key}`, true]),
                  ["date", "shareCard.fieldDate", true],
                  ["title", "shareCard.fieldTitle", true],
                ] as Array<[keyof ShareCardFields, string, boolean]>)
                  .filter(([, , available]) => available)
                  .map(([key, labelKey]) => {
                    const active = fields[key];
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleField(key)}
                        className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                          active
                            ? "bg-[var(--eh-ink)] text-[var(--eh-bg)]"
                            : "border border-[var(--eh-border)] bg-[var(--eh-bg)] text-[var(--eh-ink-3)] hover:text-[var(--eh-ink)]"
                        }`}
                      >
                        {t(labelKey)}
                      </button>
                    );
                  })}
              </div>
            </div>

            {availableMorning.length > 0 && (
              <fieldset className="grid min-w-0 gap-1.5">
                <legend className={LABEL}>{t("shareCard.readiness")}</legend>
                <div className="flex flex-wrap gap-1.5">
                  {availableMorning.map(key => {
                    const metric = metrics[key]!;
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={fields[key]}
                        onClick={() => toggleField(key)}
                        className={`rounded-full px-3 py-1.5 text-xs font-semibold transition ${fields[key]
                          ? "bg-[var(--eh-ink)] text-[var(--eh-bg)]"
                          : "border border-[var(--eh-border)] bg-[var(--eh-bg)] text-[var(--eh-ink-2)]"}`}
                      >
                        {metric.label} {metric.value}{metric.unit.startsWith("/") ? "" : " "}{metric.unit}
                      </button>
                    );
                  })}
                </div>
              </fieldset>
            )}

            <div className="grid gap-1.5 pt-1">
              <div className="flex flex-wrap gap-2">
                <label className={`${SECONDARY_BUTTON} cursor-pointer`}>
                  <span>{t(photo ? "shareCard.changePhoto" : "shareCard.addPhoto")}</span>
                  <input
                    type="file"
                    accept="image/*"
                    className="sr-only"
                    onChange={handlePhotoChange}
                  />
                </label>
                {photo && (
                  <button type="button" className={SECONDARY_BUTTON} onClick={clearPhoto}>
                    {t("shareCard.removePhoto")}
                  </button>
                )}
              </div>
              <p className="text-[11px] leading-snug text-[var(--eh-ink-3)]">{t("shareCard.photoPrivacy")}</p>
            </div>

            <div className="grid gap-2 border-t border-[var(--eh-border)] pt-3">
              <button type="button" className={`${PRIMARY_BUTTON} w-full`} disabled={busy} onClick={() => void sharePng()}>
                {t("shareCard.share")}
              </button>
              <button type="button" className={`${SECONDARY_BUTTON} w-full`} disabled={busy} onClick={() => void downloadPng()}>
                {t("shareCard.download")}
              </button>
              {status && (
                <p role="status" className="text-xs text-[var(--eh-ink-2)]">
                  {status}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
