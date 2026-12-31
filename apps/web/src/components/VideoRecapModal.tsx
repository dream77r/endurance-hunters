import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { INPUT, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";
import type { Fact } from "../year";
import {
  DEFAULT_METRIC_TOGGLES,
  DEFAULT_SCENES,
  applyVideoPreset,
  availablePeriods,
  buildPeriodRecap,
  buildVideoTimeline,
  computeSceneDuration,
  isScenePlayable,
  resolveServiceDomain,
  type MetricToggles,
  type PeriodOption,
  type RecapAchievement,
  type RecapComparison,
  type SceneConfig,
  type VideoAudioTrack,
  type VideoFormat,
  type VideoPace,
  type VideoPreset,
  type VideoTheme,
} from "../videoRecapModel";
import { DeviceConnectGuide } from "./DeviceConnectGuide";
import { renderSoundtrackBuffer } from "./videoRecapAudio";
import { preloadRecapPatches, renderRecapFrame, type VideoCanvasStrings } from "./videoRecapCanvas";
import { exportRecapVideo, videoDimensions, type ExportProgress, type ExportResult, type VideoQuality } from "./videoRecapExport";

type Props = {
  rows: Fact[];
  initialYear: number;
  initialNight?: boolean;
  initialSafe?: boolean;
  close: () => void;
};

type ExportedBundle = {
  result: ExportResult;
  url: string;
  file: File;
  localOnly: boolean;
  configKey: string;
};

const AUDIO_TRACKS: readonly VideoAudioTrack[] = ["pulse", "sprint", "horizon", "silent"];
const PACES: readonly VideoPace[] = [0.75, 1, 1.3, 1.7];
const PRESETS: readonly VideoPreset[] = ["balanced", "fast", "medals"];
const FOCUS_RING = "focus-within:ring-2 focus-within:ring-[var(--eh-salmon)] focus-within:ring-offset-1";

function canShareFile(file: File): boolean {
  try {
    return !!navigator.share && !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
}

export default function VideoRecapModal({ rows, initialYear, initialNight = false, initialSafe = false, close }: Props) {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage ?? i18n.language ?? "ru";
  const dialogRef = useRef<HTMLDialogElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mountedRef = useRef(true);

  const periods = useMemo(() => availablePeriods(rows), [rows]);
  const [periodId, setPeriodId] = useState<string>(() => {
    const match = periods.find(p => p.kind === "year" && p.year === initialYear);
    return match?.id ?? periods[0]?.id ?? String(initialYear);
  });
  const activePeriod: PeriodOption = useMemo(
    () => periods.find(p => p.id === periodId) ?? periods[0] ?? { id: String(initialYear), kind: "year", year: initialYear, count: 0 },
    [periods, periodId, initialYear],
  );

  const [format, setFormat] = useState<VideoFormat>("9x16");
  const [theme, setTheme] = useState<VideoTheme>(initialNight ? "night" : "sun");
  const [pace, setPace] = useState<VideoPace>(1);
  const [activePreset, setActivePreset] = useState<VideoPreset | null>("balanced");
  const [audioTrack, setAudioTrack] = useState<VideoAudioTrack>("pulse");
  const [previewSoundOn, setPreviewSoundOn] = useState(false);
  const [signature, setSignature] = useState("");
  const [safeOnly, setSafeOnly] = useState(initialSafe);
  const [quality, setQuality] = useState<VideoQuality>("720");
  const [photo, setPhoto] = useState<HTMLImageElement | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const pendingPhotoUrlRef = useRef<string | null>(null);
  const [metricToggles, setMetricToggles] = useState<MetricToggles>(DEFAULT_METRIC_TOGGLES);
  const [scenes, setScenes] = useState<SceneConfig[]>(() => DEFAULT_SCENES.map(s => ({ ...s })));

  const data = useMemo(() => buildPeriodRecap(rows, activePeriod, safeOnly), [rows, activePeriod, safeOnly]);

  // Track checked achievements & comparisons per period (default: top 5 achievements, all comparisons)
  const [medalSelection, setMedalSelection] = useState<Record<string, boolean>>({});
  const [compareSelection, setCompareSelection] = useState<Record<string, boolean>>({});

  useEffect(() => {
    const nextMedals: Record<string, boolean> = {};
    data.achievements.forEach((m, i) => {
      nextMedals[m.id] = i < 5;
    });
    setMedalSelection(nextMedals);
    const nextCmp: Record<string, boolean> = {};
    data.comparisons.forEach(c => {
      nextCmp[c.id] = true;
    });
    setCompareSelection(nextCmp);
    void preloadRecapPatches(data.achievements);
  }, [data.achievements, data.comparisons]);

  const selectedMedals = useMemo(
    () => data.achievements.filter(m => medalSelection[m.id] ?? false),
    [data.achievements, medalSelection],
  );
  const selectedComparisons = useMemo(
    () => data.comparisons.filter(c => compareSelection[c.id] ?? true),
    [data.comparisons, compareSelection],
  );

  const timeline = useMemo(
    () =>
      buildVideoTimeline(scenes, pace, selectedMedals.length, selectedComparisons.length, {
        data,
        metricToggles,
      }),
    [scenes, pace, selectedMedals.length, selectedComparisons.length, data, metricToggles],
  );

  // Deterministic configuration key so any settings change invalidates a stale exported video
  const configKey = useMemo(
    () =>
      JSON.stringify([
        activePeriod.id,
        format,
        theme,
        pace,
        audioTrack,
        signature,
        safeOnly,
        quality,
        photoUrl,
        scenes,
        metricToggles,
        medalSelection,
        compareSelection,
      ]),
    [
      activePeriod.id,
      format,
      theme,
      pace,
      audioTrack,
      signature,
      safeOnly,
      quality,
      photoUrl,
      scenes,
      metricToggles,
      medalSelection,
      compareSelection,
    ],
  );

  // Playback state
  const [playing, setPlaying] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const timeRef = useRef(0);
  const wallAnchorRef = useRef<{ wallMs: number; mediaOffset: number }>({ wallMs: performance.now(), mediaOffset: 0 });
  const [activeSegIdx, setActiveSegIdx] = useState(0);

  // Export state
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [exportError, setExportError] = useState("");
  const [exported, setExported] = useState<ExportedBundle | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  // Audio preview engine (single source of truth with stale-request cancellation)
  const audioCtxRef = useRef<AudioContext | null>(null);
  const audioSrcRef = useRef<AudioBufferSourceNode | null>(null);
  const audioBufCacheRef = useRef<{ key: string; buffer: AudioBuffer } | null>(null);
  const audioReqIdRef = useRef(0);
  const audioClockAnchorRef = useRef<{ ctxTime: number; mediaOffset: number } | null>(null);

  const stopPreviewAudio = useCallback(() => {
    audioReqIdRef.current += 1;
    audioClockAnchorRef.current = null;
    try {
      audioSrcRef.current?.stop();
    } catch {
      // Already stopped.
    }
    audioSrcRef.current = null;
  }, []);

  const startPreviewAudio = useCallback(
    async (track: VideoAudioTrack, offsetSec: number) => {
      stopPreviewAudio();
      const reqId = audioReqIdRef.current;
      if (track === "silent" || timeline.total <= 0) return;
      if (typeof AudioContext === "undefined") return;

      const transitions = timeline.segments.map(s => s.start);
      const cacheKey = `${track}:${timeline.total}:${transitions.join(",")}`;
      let buffer = audioBufCacheRef.current?.key === cacheKey ? audioBufCacheRef.current.buffer : null;
      if (!buffer) {
        buffer = await renderSoundtrackBuffer(track, timeline.total, transitions);
        if (!buffer || !mountedRef.current || audioReqIdRef.current !== reqId) return;
        audioBufCacheRef.current = { key: cacheKey, buffer };
      }
      if (!mountedRef.current || audioReqIdRef.current !== reqId) return;

      if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
        audioCtxRef.current = new AudioContext();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === "suspended") {
        await ctx.resume();
      }
      if (!mountedRef.current || audioReqIdRef.current !== reqId) return;

      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;
      src.connect(ctx.destination);
      const startOffset = ((offsetSec % Math.max(0.1, buffer.duration)) + buffer.duration) % Math.max(0.1, buffer.duration);
      src.start(0, startOffset);
      audioSrcRef.current = src;
      audioClockAnchorRef.current = { ctxTime: ctx.currentTime, mediaOffset: startOffset };
    },
    [stopPreviewAudio, timeline.segments, timeline.total],
  );

  // Open native <dialog> and clean up all resources on unmount
  useEffect(() => {
    mountedRef.current = true;
    const dlg = dialogRef.current;
    if (dlg) {
      if (dlg.showModal && !dlg.open) dlg.showModal();
      else dlg.open = true;
    }
    return () => {
      mountedRef.current = false;
      exportAbortRef.current?.abort();
      stopPreviewAudio();
      if (pendingPhotoUrlRef.current) {
        URL.revokeObjectURL(pendingPhotoUrlRef.current);
        pendingPhotoUrlRef.current = null;
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== "closed") {
        void audioCtxRef.current.close();
      }
      dlg?.close?.();
    };
  }, [stopPreviewAudio]);

  // Revoke photo URL on replace/unmount
  useEffect(() => {
    return () => {
      if (photoUrl) URL.revokeObjectURL(photoUrl);
    };
  }, [photoUrl]);

  // Revoke exported video URL on replace/unmount
  useEffect(() => {
    return () => {
      if (exported?.url) URL.revokeObjectURL(exported.url);
    };
  }, [exported]);

  // Invalidate any previously exported file whenever settings, period, or privacy mode change
  useEffect(() => {
    setExported(prev => (prev && prev.configKey !== configKey ? null : prev));
  }, [configKey]);

  // Single effect managing live preview audio playback
  useEffect(() => {
    if (playing && previewSoundOn && audioTrack !== "silent" && !exporting && timeline.total > 0) {
      void startPreviewAudio(audioTrack, timeRef.current);
    } else {
      stopPreviewAudio();
    }
  }, [playing, previewSoundOn, audioTrack, exporting, timeline.total, startPreviewAudio, stopPreviewAudio]);

  const serviceDomain = useMemo(() => resolveServiceDomain(), []);

  const periodLabel = useCallback(
    (p: PeriodOption): string => {
      if (p.kind === "year") return `${p.year} · ${t("videoRecap.periodYear")}`;
      const mName = new Date(Date.UTC(p.year, (p.month ?? 1) - 1, 1)).toLocaleString(lang, {
        month: "long",
        timeZone: "UTC",
      });
      return `${mName[0].toUpperCase() + mName.slice(1)} ${p.year}`;
    },
    [lang, t],
  );

  const formatDist = useCallback(
    (meters: number) => {
      if (meters < 1000) return `${Math.round(meters)} ${t("unit.m", { defaultValue: "м" })}`;
      const km = meters / 1000;
      const digits = km >= 100 ? 0 : km >= 10 ? 1 : 2;
      return `${km.toLocaleString(lang, { maximumFractionDigits: digits })} ${t("unit.km")}`;
    },
    [lang, t],
  );

  const canvasStrings: VideoCanvasStrings = useMemo(() => {
    const isMonth = activePeriod.kind === "month";
    const monthName = isMonth
      ? new Date(Date.UTC(activePeriod.year, (activePeriod.month ?? 1) - 1, 1)).toLocaleString(lang, {
          month: "long",
          timeZone: "UTC",
        })
      : "";
    const monthUpper = monthName.toUpperCase();

    const bucketLabels = isMonth
      ? data.buckets.map((_, i) => t("videoRecap.weekShort", { n: i + 1 }))
      : Array.from({ length: 12 }, (_, i) =>
          new Date(Date.UTC(activePeriod.year, i, 1))
            .toLocaleString(lang, { month: "short", timeZone: "UTC" })
            .replace(".", "")
            .slice(0, 3),
        );

    const peakLabel = isMonth
      ? t("videoRecap.weekShort", { n: data.peakIndex + 1 })
      : new Date(Date.UTC(activePeriod.year, data.peakIndex, 1)).toLocaleString(lang, {
          month: "long",
          timeZone: "UTC",
        });

    const sportLabel = (code: string) =>
      t(`sport.${code}`, { defaultValue: t(`year.${code}`, { defaultValue: code }) });

    const topSports = data.sports.slice(0, 3).map(s => sportLabel(s.sport)).join(" · ");
    const regularityPct =
      data.days === 0 ? 0 : Math.max(1, Math.round((data.days / Math.max(1, data.totalCalendarDays)) * 100));

    return {
      introBadge: t(isMonth ? "videoRecap.canvas.monthBadge" : "videoRecap.canvas.yearBadge"),
      introHeadline: isMonth ? monthUpper : String(activePeriod.year),
      introSubtitle: isMonth
        ? t("videoRecap.canvas.monthSubtitle", { year: activePeriod.year })
        : t("videoRecap.canvas.yearSubtitle"),
      archetype: topSports || t("videoRecap.canvas.defaultArchetype"),
      metricsTitle: t("videoRecap.canvas.metricsTitle"),
      metricsSub: isMonth
        ? t("videoRecap.canvas.metricsSubMonth", { month: monthName })
        : t("videoRecap.canvas.metricsSubYear", { year: activePeriod.year }),
      sessionsLabel: t("year.sessions").toUpperCase(),
      distanceLabel: t("videoRecap.canvas.distanceLabel"),
      hoursLabel: t("videoRecap.canvas.hoursLabel"),
      sportsTitle: t("videoRecap.canvas.sportsTitle"),
      unitKm: t("unit.km"),
      unitHours: t("videoRecap.canvas.unitHours"),
      ringTitle: t(isMonth ? "videoRecap.canvas.monthRingTitle" : "videoRecap.canvas.yearRingTitle"),
      ringSub: t(isMonth ? "videoRecap.canvas.monthRingSub" : "videoRecap.canvas.yearRingSub"),
      activeDaysLabel: t("year.days").toUpperCase(),
      peakLine: t("videoRecap.canvas.peakLine", { label: peakLabel, count: data.peakCount }),
      regularityLine: t("videoRecap.canvas.regularityLine", { pct: regularityPct }),
      peaksTitle: t(isMonth ? "videoRecap.canvas.monthPeaksTitle" : "videoRecap.canvas.yearPeaksTitle"),
      peaksSub: t("videoRecap.canvas.peaksSub"),
      peakBadge: t("videoRecap.canvas.peakBadge", { count: data.peakCount }),
      bucketLabels,
      streakTitle: t("videoRecap.canvas.streakTitle"),
      streakUnit: t("videoRecap.canvas.streakUnit"),
      streakSessionsLabel: t("videoRecap.canvas.streakSessions"),
      streakHoursLabel: t("videoRecap.canvas.streakHours"),
      streakEmpty: t("videoRecap.canvas.streakEmpty"),
      medalsTitle: t("videoRecap.canvas.medalsTitle", { count: selectedMedals.length }),
      medalsSub: t("videoRecap.canvas.medalsSub"),
      medalTitleOf: (item: RecapAchievement) => {
        if (item.isRecord) return t("videoRecap.canvas.recordTitle", { sport: sportLabel(item.kind) });
        if (item.kind === "special") return t(`year.${item.id}`);
        if (["run", "bike", "swim", "totalRun", "totalBike", "totalSwim"].includes(item.kind)) {
          return `${t(`year.${item.kind}`)} · ${formatDist(item.target)}`;
        }
        return `${t(`year.${item.kind}`)} · ${item.target}`;
      },
      medalSubOf: (item: RecapAchievement) => {
        if (item.isRecord) {
          const delta = item.previousMeters ? ` (+${formatDist(item.value - item.previousMeters)})` : "";
          return `${formatDist(item.value)}${delta}`;
        }
        if (item.kind === "special") return t(`year.${item.id}Hint`);
        if (item.kind.startsWith("total")) return t("year.sum");
        if (["run", "bike", "swim"].includes(item.kind)) return t("year.single");
        return t(`year.${item.kind}Hint`, { defaultValue: "" });
      },
      compareTitle: t("videoRecap.canvas.compareTitle"),
      compareSub: t("videoRecap.canvas.compareSub"),
      compareCardOf: (item: RecapComparison) => {
        if (item.id === "marathons") {
          return {
            badge: "42K",
            big: t("videoRecap.canvas.cmpMarathonsBig", { amount: item.value.toLocaleString(lang) }),
            detail: t("videoRecap.canvas.cmpMarathonsDetail", { km: item.detailValue.toLocaleString(lang) }),
          };
        }
        if (item.id === "hours") {
          return {
            badge: "24H",
            big: t("videoRecap.canvas.cmpHoursBig", { days: item.value.toLocaleString(lang) }),
            detail: t("videoRecap.canvas.cmpHoursDetail", { hours: item.detailValue.toLocaleString(lang) }),
          };
        }
        return {
          badge: `${item.value}%`,
          big: t("videoRecap.canvas.cmpDaysBig", { pct: item.value }),
          detail: t("videoRecap.canvas.cmpDaysDetail", { days: item.detailValue }),
        };
      },
      outroSubtitle: isMonth ? t("videoRecap.canvas.outroMonth") : t("videoRecap.canvas.outroYear"),
      outroCta: t("videoRecap.canvas.outroCta"),
      sportLabel,
      partialNote: t("year.partial"),
      emptySceneHint:
        data.count === 0 && safeOnly && data.hasPrivate
          ? t("videoRecap.noPublicWorkouts")
          : t("videoRecap.emptyScenes"),
      serviceDomain,
    };
  }, [activePeriod, data, formatDist, lang, safeOnly, selectedMedals.length, serviceDomain, t]);

  const drawAtTime = useCallback(
    (ctx: CanvasRenderingContext2D, width: number, height: number, timeSec: number) =>
      renderRecapFrame({
        ctx,
        width,
        height,
        time: timeSec,
        format,
        theme,
        signature,
        photo,
        data,
        timeline,
        metricToggles,
        selectedMedals,
        selectedComparisons,
        strings: canvasStrings,
        lang,
      }),
    [canvasStrings, data, format, lang, metricToggles, photo, selectedComparisons, selectedMedals, signature, theme, timeline],
  );

  // Live preview render loop locked to real AudioContext / wall-clock time (no 100ms drift clamping)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.width = 540;
    canvas.height = format === "9x16" ? 960 : 675;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let rafId = 0;
    const mediaStart = timeline.total > 0 ? timeRef.current % timeline.total : 0;
    wallAnchorRef.current = { wallMs: performance.now(), mediaOffset: mediaStart };

    const paint = (tSec: number) => {
      const { segIdx } = drawAtTime(ctx, canvas.width, canvas.height, tSec);
      setActiveSegIdx(segIdx);
    };

    paint(mediaStart);

    if (!playing || exporting || timeline.total <= 0) return;

    const tick = (now: number) => {
      let next: number;
      const anchor = audioClockAnchorRef.current;
      const actx = audioCtxRef.current;
      if (anchor && actx && actx.state === "running") {
        next = (anchor.mediaOffset + (actx.currentTime - anchor.ctxTime)) % timeline.total;
      } else {
        const wall = wallAnchorRef.current;
        next = (wall.mediaOffset + Math.max(0, (now - wall.wallMs) / 1000)) % timeline.total;
      }
      if (next < 0) next += timeline.total;
      timeRef.current = next;
      setCurrentTime(next);
      paint(next);
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(rafId);
  }, [drawAtTime, exporting, format, playing, timeline.total]);

  const jumpTo = useCallback(
    (timeSec: number) => {
      const clamped = timeline.total > 0 ? Math.max(0, Math.min(timeline.total - 0.01, timeSec)) : 0;
      timeRef.current = clamped;
      wallAnchorRef.current = { wallMs: performance.now(), mediaOffset: clamped };
      setCurrentTime(clamped);
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext("2d");
      if (canvas && ctx) {
        const { segIdx } = drawAtTime(ctx, canvas.width, canvas.height, clamped);
        setActiveSegIdx(segIdx);
      }
      if (playing && previewSoundOn && audioTrack !== "silent") {
        void startPreviewAudio(audioTrack, clamped);
      }
    },
    [audioTrack, drawAtTime, playing, previewSoundOn, startPreviewAudio, timeline.total],
  );

  const handlePreset = (preset: VideoPreset) => {
    const res = applyVideoPreset(scenes, preset);
    setScenes(res.scenes);
    setPace(res.pace);
    setActivePreset(preset);
    jumpTo(0);
  };

  const moveScene = (index: number, delta: -1 | 1) => {
    const swap = index + delta;
    if (swap < 0 || swap >= scenes.length) return;
    const next = [...scenes];
    [next[index], next[swap]] = [next[swap], next[index]];
    setScenes(next);
    setActivePreset(null);
  };

  const toggleScene = (id: SceneConfig["id"], enabled: boolean) => {
    setScenes(prev => prev.map(s => (s.id === id ? { ...s, enabled } : s)));
    setActivePreset(null);
  };

  const handlePhotoUpload = (file: File | undefined) => {
    if (!file) return;
    if (pendingPhotoUrlRef.current) {
      URL.revokeObjectURL(pendingPhotoUrlRef.current);
      pendingPhotoUrlRef.current = null;
    }
    const url = URL.createObjectURL(file);
    pendingPhotoUrlRef.current = url;
    const img = new Image();
    img.onload = () => {
      if (!mountedRef.current || pendingPhotoUrlRef.current !== url) {
        URL.revokeObjectURL(url);
        return;
      }
      pendingPhotoUrlRef.current = null;
      setPhotoUrl(url);
      setPhoto(img);
      jumpTo(0.4);
    };
    img.onerror = () => {
      if (pendingPhotoUrlRef.current === url) {
        pendingPhotoUrlRef.current = null;
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const clearPhoto = () => {
    if (pendingPhotoUrlRef.current) {
      URL.revokeObjectURL(pendingPhotoUrlRef.current);
      pendingPhotoUrlRef.current = null;
    }
    setPhoto(null);
    setPhotoUrl(null);
  };

  const handleSelectAudio = (track: VideoAudioTrack) => {
    setAudioTrack(track);
    setPreviewSoundOn(track !== "silent");
  };

  const localOnly = data.hasPrivate && !safeOnly;

  const handleExport = async () => {
    if (!timeline.segments.length || data.count === 0 || exporting) return;
    const controller = new AbortController();
    exportAbortRef.current = controller;
    const exportConfigKey = configKey;
    const exportLocalOnly = localOnly;

    setExporting(true);
    setExportError("");
    setExported(null);
    stopPreviewAudio();

    try {
      await document.fonts?.ready;
      await preloadRecapPatches(selectedMedals);
      if (controller.signal.aborted || !mountedRef.current) return;

      const result = await exportRecapVideo({
        format,
        quality,
        durationSec: timeline.total,
        audioTrack,
        transitionTimes: timeline.segments.map(s => s.start),
        drawFrame: (ctx, w, h, tSec) => {
          drawAtTime(ctx, w, h, tSec);
        },
        onProgress: p => {
          if (mountedRef.current && !controller.signal.aborted) setProgress(p);
        },
        signal: controller.signal,
      });

      if (controller.signal.aborted || !mountedRef.current) return;

      const fileName = `endurance-hunters-${activePeriod.id}-${format}.${result.ext}`;
      const file = new File([result.blob], fileName, { type: result.mime });
      const url = URL.createObjectURL(file);
      if (!mountedRef.current || controller.signal.aborted) {
        URL.revokeObjectURL(url);
        return;
      }
      setExported({ result, url, file, localOnly: exportLocalOnly, configKey: exportConfigKey });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError") && mountedRef.current) {
        setExportError(t("videoRecap.exportError"));
      }
    } finally {
      if (mountedRef.current) {
        setExporting(false);
        setProgress(null);
      }
      exportAbortRef.current = null;
    }
  };

  const handleShareVideo = async () => {
    if (!exported || exported.localOnly || localOnly) return;
    try {
      await navigator.share({ files: [exported.file], title: t("videoRecap.title") });
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) {
        setExportError(t("videoRecap.shareError"));
      }
    }
  };

  const dim = videoDimensions(format, quality);
  const currentSeg = timeline.segments[activeSegIdx];
  const validExport = exported && exported.configKey === configKey ? exported : null;
  const canShareExported = Boolean(validExport && !validExport.localOnly && !localOnly && canShareFile(validExport.file));

  const durationBadgeClass =
    timeline.status === "ideal"
      ? "bg-[var(--eh-blush)] text-[var(--eh-salmon-deep)]"
      : timeline.status === "short"
        ? "bg-[var(--eh-subtle)] text-[var(--eh-ink-2)]"
        : "bg-[var(--eh-warn-soft)] text-[var(--eh-warn)]";

  return (
    <dialog
      ref={dialogRef}
      aria-label={t("videoRecap.title")}
      onCancel={close}
      className="m-auto max-h-[95dvh] w-[min(96vw,72rem)] overflow-auto rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-bg)] p-4 text-left text-[var(--eh-ink)] shadow-2xl backdrop:bg-black/70 sm:p-5"
    >
      {/* Header */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--eh-border)] pb-3">
        <div>
          <h2 className="text-base font-bold sm:text-lg">{t("videoRecap.title")}</h2>
          <p className="text-xs text-[var(--eh-ink-2)]">{t("videoRecap.subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-[var(--eh-border)] bg-[var(--eh-subtle)] px-3 py-1 font-mono text-xs font-semibold">
            {t("videoRecap.durationSummary", {
              count: timeline.segments.length,
              seconds: timeline.total.toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 }),
            })}
          </span>
          <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${durationBadgeClass}`}>
            {t(`videoRecap.durationStatus.${timeline.status}`)}
          </span>
          <button
            type="button"
            className="h-9 w-9 shrink-0 rounded-lg border border-[var(--eh-border)] text-xl leading-none hover:bg-[var(--eh-subtle)]"
            aria-label={t("common.close")}
            onClick={close}
          >
            ×
          </button>
        </div>
      </div>

      {/* Main 2-column studio */}
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(280px,380px)_minmax(0,1fr)]">
        {/* Left column: live player + export */}
        <div className="grid gap-3 lg:sticky lg:top-2">
          <div className="grid gap-2.5 rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-subtle)] p-3">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="rounded-full bg-[var(--eh-blush)] px-2.5 py-0.5 font-semibold text-[var(--eh-ink)]">
                {currentSeg
                  ? `${activeSegIdx + 1}/${timeline.segments.length} · ${t(`videoRecap.scenes.${currentSeg.scene.id}.name`)}`
                  : t("videoRecap.emptyScenes")}
              </span>
              <span className="font-mono text-[var(--eh-ink-2)]">
                {currentTime.toFixed(1)} / {timeline.total.toFixed(1)} {t("videoRecap.secShort")}
              </span>
            </div>

            <div className="flex justify-center rounded-xl bg-black p-2">
              <canvas
                ref={canvasRef}
                role="img"
                aria-label={t("videoRecap.previewAria")}
                onClick={() => setPlaying(p => !p)}
                className="max-h-[460px] w-auto max-w-full cursor-pointer rounded-lg shadow-lg"
              />
            </div>

            {/* Segmented clickable timeline */}
            <div className="flex h-5 items-center gap-1" role="group" aria-label={t("videoRecap.timelineAria")}>
              {timeline.segments.map((seg, i) => {
                const ratio =
                  i < activeSegIdx
                    ? 100
                    : i === activeSegIdx
                      ? Math.max(0, Math.min(100, ((currentTime - seg.start) / Math.max(0.01, seg.dur)) * 100))
                      : 0;
                return (
                  <button
                    key={seg.scene.id}
                    type="button"
                    title={`${t(`videoRecap.scenes.${seg.scene.id}.name`)} (${seg.dur.toFixed(1)} ${t("videoRecap.secShort")})`}
                    style={{ flex: seg.dur / Math.max(0.1, timeline.total), minHeight: 0 }}
                    onClick={() => jumpTo(seg.start + (playing ? 0.02 : seg.dur * 0.58))}
                    className="relative h-2 min-h-0 overflow-hidden rounded-full border-0 bg-[var(--eh-border-strong)] p-0 transition hover:h-2.5"
                  >
                    <span
                      className="absolute inset-y-0 left-0 rounded-full bg-[var(--eh-salmon)]"
                      style={{ width: `${ratio}%` }}
                    />
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <button type="button" className={PRIMARY_BUTTON} onClick={() => setPlaying(p => !p)}>
                  {playing ? t("videoRecap.pause") : t("videoRecap.play")}
                </button>
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  aria-label={t("videoRecap.restart")}
                  onClick={() => {
                    setPlaying(true);
                    jumpTo(0);
                  }}
                >
                  ↺
                </button>
              </div>
              {audioTrack !== "silent" && (
                <button
                  type="button"
                  aria-pressed={previewSoundOn}
                  className={previewSoundOn ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                  onClick={() => setPreviewSoundOn(on => !on)}
                >
                  {previewSoundOn ? t("videoRecap.soundOn") : t("videoRecap.soundPreview")}
                </button>
              )}
            </div>
          </div>

          {/* Export box */}
          <div className="grid gap-2.5 rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-subtle)] p-3">
            <div className="flex gap-2">
              <button
                type="button"
                disabled={exporting || !timeline.segments.length || data.count === 0}
                className={`${PRIMARY_BUTTON} flex-1`}
                onClick={() => void handleExport()}
              >
                {exporting
                  ? t("videoRecap.exporting")
                  : t("videoRecap.exportBtn", { width: dim.width, height: dim.height })}
              </button>
              <select
                aria-label={t("videoRecap.qualityLabel")}
                value={quality}
                disabled={exporting}
                onChange={e => setQuality(e.target.value as VideoQuality)}
                className={`${SECONDARY_BUTTON} px-2.5 text-xs`}
              >
                <option value="720">{t("videoRecap.quality720")}</option>
                <option value="1080">{t("videoRecap.quality1080")}</option>
              </select>
            </div>

            {exporting && progress && (
              <div className="grid gap-1.5">
                <div className="h-2 overflow-hidden rounded-full bg-[var(--eh-border-strong)]">
                  <div className="h-full bg-[var(--eh-salmon)] transition-all" style={{ width: `${progress.percent}%` }} />
                </div>
                <div className="flex items-center justify-between gap-2 font-mono text-xs text-[var(--eh-ink-2)]">
                  <span>
                    {progress.stage === "encoding"
                      ? t("videoRecap.progressFrame", { frame: progress.frame, total: progress.totalFrames })
                      : t(`videoRecap.stage.${progress.stage}`)}
                  </span>
                  <button
                    type="button"
                    className="journal-link text-xs"
                    onClick={() => exportAbortRef.current?.abort()}
                  >
                    {t("common.cancel")}
                  </button>
                </div>
              </div>
            )}

            {exportError && (
              <p role="alert" className="text-xs text-[var(--eh-error)]">
                {exportError}
              </p>
            )}

            {validExport && (
              <div className="grid gap-2 rounded-xl border border-[var(--eh-blush-border)] bg-[var(--eh-blush)] p-2.5">
                <p className="text-xs font-semibold text-[var(--eh-ink)]">
                  {t("videoRecap.exportReady", {
                    ext: validExport.result.ext.toUpperCase(),
                    sec: validExport.result.renderSec,
                    engine: validExport.result.engine,
                  })}
                </p>
                {validExport.result.audioSkipped && (
                  <p role="status" className="text-xs text-[var(--eh-warn)]">
                    {t("videoRecap.audioUnavailableNote")}
                  </p>
                )}
                <video
                  src={validExport.url}
                  controls
                  playsInline
                  loop
                  className="max-h-60 w-full rounded-lg bg-black"
                />
                <div className="flex flex-wrap gap-2">
                  {canShareExported && (
                    <button type="button" className={`${PRIMARY_BUTTON} flex-1`} onClick={() => void handleShareVideo()}>
                      {t("shareCard.share")}
                    </button>
                  )}
                  <a
                    href={validExport.url}
                    download={validExport.file.name}
                    className={`${canShareExported ? SECONDARY_BUTTON : PRIMARY_BUTTON} flex-1`}
                  >
                    {t("videoRecap.downloadVideo", {
                      ext: validExport.result.ext.toUpperCase(),
                      mb: (validExport.result.blob.size / (1024 * 1024)).toFixed(2),
                    })}
                  </a>
                </div>
              </div>
            )}

            <p className="text-xs text-[var(--eh-ink-2)]">
              {data.count === 0 && safeOnly && data.hasPrivate
                ? t("videoRecap.noPublicWorkouts")
                : localOnly
                  ? t("videoRecap.localOnlyHint")
                  : t("videoRecap.localRenderHint", { domain: serviceDomain })}
            </p>
          </div>
        </div>

        {/* Right column: controls + scenes + connect guide */}
        <div className="grid min-w-0 gap-4">
          {/* 1. Settings */}
          <section className="grid gap-3 rounded-2xl border border-[var(--eh-border)] p-4">
            <h3 className="text-sm font-bold">{t("videoRecap.stepSettings")}</h3>

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1 text-xs font-semibold">
                {t("videoRecap.periodLabel")}
                <select
                  className={INPUT}
                  value={activePeriod.id}
                  onChange={e => {
                    setPeriodId(e.target.value);
                    jumpTo(0);
                  }}
                >
                  {periods.map(p => (
                    <option key={p.id} value={p.id}>
                      {periodLabel(p)} ({p.count})
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid gap-1 text-xs font-semibold">
                <span>{t("videoRecap.presetsLabel")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {PRESETS.map(p => (
                    <button
                      key={p}
                      type="button"
                      aria-pressed={activePreset === p}
                      className={activePreset === p ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                      onClick={() => handlePreset(p)}
                    >
                      {t(`videoRecap.preset.${p}`)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid gap-1 text-xs font-semibold">
                <span>{t("videoRecap.formatLabel")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {(["9x16", "4x5"] as const).map(f => (
                    <button
                      key={f}
                      type="button"
                      aria-pressed={format === f}
                      className={format === f ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                      onClick={() => setFormat(f)}
                    >
                      {t(f === "9x16" ? "award.story" : "award.post")}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid gap-1 text-xs font-semibold">
                <span>{t("videoRecap.themeLabel")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {(["sun", "night"] as const).map(th => (
                    <button
                      key={th}
                      type="button"
                      aria-pressed={theme === th}
                      className={theme === th ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                      onClick={() => setTheme(th)}
                    >
                      {t(th === "night" ? "year.night" : "year.sun")}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid gap-1 text-xs font-semibold">
                <span>{t("videoRecap.paceLabel")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {PACES.map(val => (
                    <button
                      key={val}
                      type="button"
                      aria-pressed={pace === val}
                      className={pace === val ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                      onClick={() => {
                        setPace(val);
                        setActivePreset(null);
                      }}
                    >
                      {t(`videoRecap.pace.${String(val).replace(".", "_")}`)}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid gap-1 text-xs font-semibold">
                <span>{t("videoRecap.audioLabel")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {AUDIO_TRACKS.map(track => (
                    <button
                      key={track}
                      type="button"
                      aria-pressed={audioTrack === track}
                      className={audioTrack === track ? PRIMARY_BUTTON : SECONDARY_BUTTON}
                      onClick={() => handleSelectAudio(track)}
                    >
                      {t(`videoRecap.audio.${track}`)}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <label className="grid gap-1 text-xs font-semibold">
                {t("award.signature")}
                <input
                  className={INPUT}
                  maxLength={28}
                  value={signature}
                  placeholder={t("videoRecap.signaturePlaceholder")}
                  onChange={e => setSignature(e.target.value)}
                />
              </label>

              <div className="grid gap-1 text-xs font-semibold">
                <span>{t("videoRecap.coverPhotoLabel")}</span>
                <div className="flex items-center gap-2">
                  <label className={`${SECONDARY_BUTTON} ${FOCUS_RING} cursor-pointer`}>
                    {photo ? t("videoRecap.replacePhoto") : t("videoRecap.uploadPhoto")}
                    <input
                      type="file"
                      accept="image/*"
                      className="sr-only"
                      onChange={e => handlePhotoUpload(e.target.files?.[0])}
                    />
                  </label>
                  {photo && (
                    <button type="button" className={SECONDARY_BUTTON} onClick={clearPhoto}>
                      {t("videoRecap.removePhoto")}
                    </button>
                  )}
                </div>
              </div>
            </div>

            {data.hasPrivate && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--eh-border)] bg-[var(--eh-subtle)] px-3 py-2 text-xs">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={safeOnly}
                    onChange={e => setSafeOnly(e.target.checked)}
                    className="h-4 w-4 accent-[var(--eh-salmon)]"
                  />
                  <span>{t("videoRecap.privacyToggle")}</span>
                </label>
                <span className="text-[var(--eh-ink-2)]">
                  {safeOnly
                    ? t("videoRecap.privacySafeActive", { count: data.publicCount })
                    : t("videoRecap.privacyLocalWarning")}
                </span>
              </div>
            )}
          </section>

          {/* 2. Scene Constructor */}
          <section className="grid gap-2.5 rounded-2xl border border-[var(--eh-border)] p-4">
            <div>
              <h3 className="text-sm font-bold">{t("videoRecap.stepScenes")}</h3>
              <p className="text-xs text-[var(--eh-ink-2)]">{t("videoRecap.stepScenesHint")}</p>
            </div>

            <div className="grid gap-2">
              {scenes.map((scene, idx) => {
                const dur = computeSceneDuration(scene, pace, selectedMedals.length, selectedComparisons.length);
                const isCurrent = currentSeg?.scene.id === scene.id;
                const noSourceData =
                  data.count === 0 ||
                  (scene.id === "medals" && data.achievements.length === 0) ||
                  (scene.id === "compare" && data.comparisons.length === 0) ||
                  (scene.id === "streak" && !data.streak);
                const playable = isScenePlayable(
                  scene.id,
                  data,
                  metricToggles,
                  selectedMedals.length,
                  selectedComparisons.length,
                );
                const activeInTimeline = scene.enabled && playable;

                return (
                  <div
                    key={scene.id}
                    className={
                      "rounded-xl border p-3 transition " +
                      (isCurrent
                        ? "border-[var(--eh-salmon)] bg-[var(--eh-blush)]"
                        : "border-[var(--eh-border)] bg-[var(--eh-subtle)]") +
                      (!activeInTimeline ? " opacity-60" : "")
                    }
                  >
                    <div className="flex items-center gap-2.5">
                      <input
                        type="checkbox"
                        checked={scene.enabled && !noSourceData}
                        disabled={noSourceData}
                        aria-label={t(`videoRecap.scenes.${scene.id}.name`)}
                        onChange={e => toggleScene(scene.id, e.target.checked)}
                        className="h-4 w-4 shrink-0 accent-[var(--eh-salmon)]"
                      />
                      <button
                        type="button"
                        disabled={noSourceData}
                        className="min-w-0 flex-1 text-left"
                        onClick={() => {
                          if (!scene.enabled) toggleScene(scene.id, true);
                          const seg = timeline.segments.find(s => s.scene.id === scene.id);
                          if (seg) jumpTo(seg.start + (playing ? 0.02 : seg.dur * 0.58));
                        }}
                      >
                        <strong className="block text-sm">{t(`videoRecap.scenes.${scene.id}.name`)}</strong>
                        <span className="block text-xs text-[var(--eh-ink-2)]">
                          {noSourceData
                            ? t("videoRecap.sceneNoData")
                            : scene.enabled && !playable
                              ? t("videoRecap.sceneSelectItem")
                              : t(`videoRecap.scenes.${scene.id}.desc`)}
                        </span>
                      </button>

                      <span className="rounded-md border border-[var(--eh-border)] bg-[var(--eh-bg)] px-2 py-0.5 font-mono text-xs">
                        {(activeInTimeline ? dur : 0).toFixed(1)} {t("videoRecap.secShort")}
                      </span>
                      <button
                        type="button"
                        disabled={idx === 0}
                        aria-label={t("videoRecap.moveUp")}
                        onClick={() => moveScene(idx, -1)}
                        className="h-7 w-7 rounded-md border border-[var(--eh-border)] text-xs disabled:opacity-35"
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        disabled={idx === scenes.length - 1}
                        aria-label={t("videoRecap.moveDown")}
                        onClick={() => moveScene(idx, 1)}
                        className="h-7 w-7 rounded-md border border-[var(--eh-border)] text-xs disabled:opacity-35"
                      >
                        ↓
                      </button>
                    </div>

                    {/* Per-scene customization chips */}
                    {scene.enabled && !noSourceData && scene.id === "metrics" && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[var(--eh-border)] pt-2">
                        {(["sessions", "distance", "hours", "sports"] as const).map(key => {
                          const disabled =
                            (key === "distance" && data.meters == null) ||
                            (key === "hours" && data.seconds == null) ||
                            (key === "sports" && data.sports.length === 0);
                          return (
                            <label
                              key={key}
                              className={
                                `inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${FOCUS_RING} ` +
                                (metricToggles[key] && !disabled
                                  ? "border-[var(--eh-salmon)] bg-[var(--eh-blush)] font-semibold"
                                  : "border-[var(--eh-border)]") +
                                (disabled ? " opacity-40" : "")
                              }
                            >
                              <input
                                type="checkbox"
                                disabled={disabled}
                                checked={metricToggles[key] && !disabled}
                                onChange={e => setMetricToggles(prev => ({ ...prev, [key]: e.target.checked }))}
                                className="sr-only"
                              />
                              <span>{metricToggles[key] && !disabled ? "✓" : "+"} {t(`videoRecap.metric.${key}`)}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {scene.enabled && scene.id === "medals" && data.achievements.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[var(--eh-border)] pt-2">
                        {data.achievements.map(m => {
                          const checked = Boolean(medalSelection[m.id]);
                          return (
                            <label
                              key={m.id}
                              className={
                                `inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${FOCUS_RING} ` +
                                (checked ? "border-[var(--eh-salmon)] bg-[var(--eh-blush)] font-semibold" : "border-[var(--eh-border)]")
                              }
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={e => setMedalSelection(prev => ({ ...prev, [m.id]: e.target.checked }))}
                                className="sr-only"
                              />
                              <span>{checked ? "✓" : "+"} {canvasStrings.medalTitleOf(m)}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}

                    {scene.enabled && scene.id === "compare" && data.comparisons.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-[var(--eh-border)] pt-2">
                        {data.comparisons.map(c => {
                          const checked = compareSelection[c.id] ?? true;
                          return (
                            <label
                              key={c.id}
                              className={
                                `inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs ${FOCUS_RING} ` +
                                (checked ? "border-[var(--eh-salmon)] bg-[var(--eh-blush)] font-semibold" : "border-[var(--eh-border)]")
                              }
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={e => setCompareSelection(prev => ({ ...prev, [c.id]: e.target.checked }))}
                                className="sr-only"
                              />
                              <span>{checked ? "✓" : "+"} {canvasStrings.compareCardOf(c).big}</span>
                            </label>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </section>

          {/* 3. Device & Intervals.icu Connect Guide */}
          <DeviceConnectGuide onNavigate={close} />
        </div>
      </div>
    </dialog>
  );
}
