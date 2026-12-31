import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { BODY, CARD, INPUT, LABEL, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON, SECTION_TITLE } from "../styles";
import {
  exportTrackToGpx,
  exportTrackToTcx,
  mergeTracks,
  parseActivityFile,
  trimTrackPrivacy,
  type ParsedTrack,
} from "../tools/activityFiles";
import { clock, positive } from "../tools/race";
import {
  exportWorkoutCourse,
  exportWorkoutZwo,
  parseWorkoutText,
  SAMPLE_ZWO,
  type ParsedWorkout,
} from "../tools/workoutFiles";
import { RideChart } from "../workouts/RideChart";

export type FileToolSlug = "fit-converter" | "gps-privacy" | "workout-converter" | "track-merge";

const warning = "text-sm text-[var(--eh-error)]";
const statBox = "rounded-xl bg-[var(--eh-blush)] p-4 tabular-nums";

interface LaunchFileHandle {
  getFile(): Promise<File>;
}

interface LaunchParamsLike {
  files?: LaunchFileHandle[];
}

declare global {
  interface Window {
    launchQueue?: {
      setConsumer(consumer: (params: LaunchParamsLike) => void): void;
    };
  }
}

function useBlobUrl(content: string | null, mime: string) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!content || typeof URL.createObjectURL !== "function") {
      setUrl("");
      return;
    }
    const created = URL.createObjectURL(new Blob([content], { type: mime }));
    setUrl(created);
    return () => {
      if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(created);
    };
  }, [content, mime]);
  return url;
}

function safeDownloadStem(name: string, fallback: string) {
  const stem = name.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  return (stem || fallback).slice(0, 60);
}

function TrackSummary({ track }: { track: ParsedTrack }) {
  const { t, i18n } = useTranslation();
  const fmt = (value: number, digits = 2) => value.toLocaleString(i18n.language, { maximumFractionDigits: digits });
  const located = track.points.filter(p => p.lat !== null && p.lon !== null).length;
  const rows: [string, string][] = [
    [t("fileTools.sport"), track.sport ?? "—"],
    [t("fileTools.duration"), track.durationSec !== null ? clock(Math.round(track.durationSec)) : "—"],
    [t("fileTools.distance"), track.distanceM !== null ? `${fmt(track.distanceM / 1000, 2)} ${t("tools.km")}` : "—"],
    [t("fileTools.gpsPoints"), String(located)],
    [t("fileTools.avgHr"), track.avgHr !== null ? `${track.avgHr} bpm` : "—"],
    [t("fileTools.avgPower"), track.avgPower !== null ? `${track.avgPower} W` : "—"],
    [t("fileTools.elevation"), track.elevationGainM !== null ? `${track.elevationGainM} ${t("tools.m")}` : "—"],
    [t("fileTools.laps"), track.laps > 0 ? String(track.laps) : "—"],
  ];
  return (
    <dl role="status" className={statBox + " grid gap-3 sm:grid-cols-4"}>
      {rows.map(([label, value]) => (
        <div key={label} className="flex flex-wrap justify-between gap-1 sm:block">
          <dt className={MUTED}>{label}</dt>
          <dd className="font-semibold">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function FitConverterTool() {
  const { t } = useTranslation();
  const [track, setTrack] = useState<ParsedTrack | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadFile(file: File) {
    setBusy(true);
    setError(null);
    setTrack(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      setTrack(parseActivityFile(bytes, file.name));
    } catch {
      setError(t("fileTools.activityError"));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    window.launchQueue?.setConsumer(async params => {
      const handle = params.files?.[0];
      if (!handle) return;
      try {
        await loadFile(await handle.getFile());
      } catch {
        setError(t("fileTools.activityError"));
      }
    });
  }, [t]);

  let gpxText: string | null = null;
  let tcxText: string | null = null;
  if (track) {
    try {
      gpxText = exportTrackToGpx(track);
    } catch {
      gpxText = null;
    }
    try {
      tcxText = exportTrackToTcx(track);
    } catch {
      tcxText = null;
    }
  }
  const gpxUrl = useBlobUrl(gpxText, "application/gpx+xml");
  const tcxUrl = useBlobUrl(tcxText, "application/vnd.garmin.tcx+xml");
  const stem = track ? safeDownloadStem(track.name, "activity") : "activity";

  return (
    <section className={CARD + " space-y-4"}>
      <label className={LABEL + " grid gap-2"}>
        {t("fileTools.chooseActivity")}
        <input
          className={INPUT + " min-w-0 file:mr-3 file:cursor-pointer file:font-semibold"}
          type="file"
          accept=".fit,.gpx,.tcx"
          disabled={busy}
          onChange={e => {
            const file = e.target.files?.[0];
            if (file) void loadFile(file);
          }}
        />
      </label>
      <p className={MUTED}>{t("fileTools.localOnly")}</p>
      {busy && <p role="status">{t("tools.busy")}</p>}
      {error && <p role="alert" className={warning}>{error}</p>}
      {track && (
        <div className="space-y-4">
          <TrackSummary track={track} />
          {!gpxUrl && <p className={MUTED}>{t("fileTools.noGpsNote")}</p>}
          <div className="flex flex-wrap gap-3">
            {gpxUrl && (
              <a className={PRIMARY_BUTTON} href={gpxUrl} download={`${stem}.gpx`}>
                {t("fileTools.downloadGpx")}
              </a>
            )}
            {tcxUrl && (
              <a className={SECONDARY_BUTTON} href={tcxUrl} download={`${stem}.tcx`}>
                {t("fileTools.downloadTcx")}
              </a>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function GpsPrivacyTool() {
  const { t } = useTranslation();
  const [track, setTrack] = useState<ParsedTrack | null>(null);
  const [startMeters, setStartMeters] = useState("300");
  const [endMeters, setEndMeters] = useState("300");
  const [error, setError] = useState<string | null>(null);

  async function loadFile(file: File) {
    setError(null);
    setTrack(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      setTrack(parseActivityFile(bytes, file.name));
    } catch {
      setError(t("fileTools.activityError"));
    }
  }

  const startRadius = startMeters.trim() === "0" ? 0 : (positive(startMeters) ?? 0);
  const endRadius = endMeters.trim() === "0" ? 0 : (positive(endMeters) ?? 0);
  const trimmed = track ? trimTrackPrivacy(track.points, startRadius, endRadius) : null;

  let gpxText: string | null = null;
  let tcxText: string | null = null;
  if (track && trimmed && trimmed.points.length > 0) {
    const cleanTrack = { ...track, points: trimmed.points };
    gpxText = exportTrackToGpx(cleanTrack);
    tcxText = exportTrackToTcx(cleanTrack);
  }
  const gpxUrl = useBlobUrl(gpxText, "application/gpx+xml");
  const tcxUrl = useBlobUrl(tcxText, "application/vnd.garmin.tcx+xml");
  const stem = track ? safeDownloadStem(track.name, "trimmed") + "-private" : "trimmed";

  return (
    <section className={CARD + " space-y-4"}>
      <label className={LABEL + " grid gap-2"}>
        {t("fileTools.chooseActivity")}
        <input
          className={INPUT + " min-w-0 file:mr-3 file:cursor-pointer file:font-semibold"}
          type="file"
          accept=".fit,.gpx,.tcx"
          onChange={e => {
            const file = e.target.files?.[0];
            if (file) void loadFile(file);
          }}
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={LABEL + " flex flex-col gap-2"}>
          {t("fileTools.startRadius")}
          <input className={INPUT} inputMode="numeric" value={startMeters} onChange={e => setStartMeters(e.target.value)} />
        </label>
        <label className={LABEL + " flex flex-col gap-2"}>
          {t("fileTools.endRadius")}
          <input className={INPUT} inputMode="numeric" value={endMeters} onChange={e => setEndMeters(e.target.value)} />
        </label>
      </div>
      <div className="flex flex-wrap gap-2">
        {[200, 500, 1000].map(preset => (
          <button
            key={preset}
            type="button"
            className={SECONDARY_BUTTON}
            onClick={() => {
              setStartMeters(String(preset));
              setEndMeters(String(preset));
            }}
          >
            {preset} {t("tools.m")}
          </button>
        ))}
      </div>
      <p className={MUTED}>{t("fileTools.localOnly")}</p>
      {error && <p role="alert" className={warning}>{error}</p>}
      {trimmed && (
        <div className="space-y-4">
          <div role="status" className={statBox + " flex flex-wrap gap-x-6 gap-y-2 font-semibold"}>
            <span>{t("fileTools.removedStart", { count: trimmed.removedStart })}</span>
            <span>{t("fileTools.removedEnd", { count: trimmed.removedEnd })}</span>
            <span>{t("fileTools.remainingPoints", { count: trimmed.totalLocatedAfter })}</span>
          </div>
          {trimmed.totalLocatedAfter === 0 ? (
            <p role="alert" className={warning}>{t("fileTools.trimEmpty")}</p>
          ) : (
            <div className="flex flex-wrap gap-3">
              {gpxUrl && (
                <a className={PRIMARY_BUTTON} href={gpxUrl} download={`${stem}.gpx`}>
                  {t("fileTools.downloadCleanGpx")}
                </a>
              )}
              {tcxUrl && (
                <a className={SECONDARY_BUTTON} href={tcxUrl} download={`${stem}.tcx`}>
                  {t("fileTools.downloadCleanTcx")}
                </a>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function WorkoutConverterTool() {
  const { t } = useTranslation();
  const [sourceText, setSourceText] = useState(SAMPLE_ZWO);
  const [sourceName, setSourceName] = useState("sweet-spot.zwo");
  const [ftp, setFtp] = useState("250");

  useEffect(() => {
    window.launchQueue?.setConsumer(async params => {
      const handle = params.files?.[0];
      if (!handle) return;
      try {
        const file = await handle.getFile();
        setSourceName(file.name);
        setSourceText(await file.text());
      } catch {
        // Keep current content on read failure
      }
    });
  }, []);

  const ftpWatts = positive(ftp) ?? 250;
  let parsed: ParsedWorkout | null = null;
  let parseError = false;
  if (sourceText.trim()) {
    try {
      parsed = parseWorkoutText(sourceText, sourceName, ftpWatts);
    } catch {
      parseError = true;
    }
  }

  const zwoUrl = useBlobUrl(parsed ? exportWorkoutZwo(parsed) : null, "application/xml");
  const mrcUrl = useBlobUrl(parsed ? exportWorkoutCourse(parsed, "mrc") : null, "text/plain");
  const ergUrl = useBlobUrl(parsed ? exportWorkoutCourse(parsed, "erg", ftpWatts) : null, "text/plain");
  const stem = parsed ? safeDownloadStem(parsed.name, "workout") : "workout";

  return (
    <section className={CARD + " space-y-4"}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={LABEL + " grid gap-2"}>
          {t("fileTools.chooseWorkout")}
          <input
            className={INPUT + " min-w-0 file:mr-3 file:cursor-pointer file:font-semibold"}
            type="file"
            accept=".zwo,.erg,.mrc"
            onChange={async e => {
              const file = e.target.files?.[0];
              if (!file) return;
              setSourceName(file.name);
              setSourceText(await file.text());
            }}
          />
        </label>
        <label className={LABEL + " flex flex-col justify-end gap-2"}>
          {t("fileTools.ftpInput")}
          <input className={INPUT} inputMode="numeric" value={ftp} onChange={e => setFtp(e.target.value)} />
        </label>
      </div>
      <label className={LABEL + " grid gap-2"}>
        {t("fileTools.pasteWorkout")}
        <textarea
          className={INPUT + " min-h-36 font-mono text-xs"}
          value={sourceText}
          onChange={e => {
            setSourceName("");
            setSourceText(e.target.value);
          }}
        />
      </label>
      {parseError && <p role="alert" className={warning}>{t("fileTools.workoutError")}</p>}
      {parsed && (
        <div className="space-y-4">
          <div className="space-y-2">
            <h3 className={SECTION_TITLE}>{parsed.name}</h3>
            <RideChart steps={parsed.steps} />
            <div role="status" className={statBox + " flex flex-wrap gap-x-6 gap-y-2 font-semibold"}>
              <span>{t("fileTools.sourceFormat")}: {parsed.sourceFormat.toUpperCase()}</span>
              <span>{t("fileTools.duration")}: {clock(parsed.totalSeconds)}</span>
              <span>{t("builder.average", { value: parsed.avgPercent })}</span>
            </div>
          </div>
          <div className="flex flex-wrap gap-3">
            {zwoUrl && <a className={PRIMARY_BUTTON} href={zwoUrl} download={`${stem}.zwo`}>{t("workouts.download", { format: "ZWO" })}</a>}
            {mrcUrl && <a className={SECONDARY_BUTTON} href={mrcUrl} download={`${stem}.mrc`}>{t("workouts.download", { format: "MRC" })}</a>}
            {ergUrl && <a className={SECONDARY_BUTTON} href={ergUrl} download={`${stem}.erg`}>{t("workouts.download", { format: "ERG" })}</a>}
          </div>
        </div>
      )}
    </section>
  );
}

function TrackMergeTool() {
  const { t, i18n } = useTranslation();
  const [tracks, setTracks] = useState<ParsedTrack[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function addFiles(list: FileList) {
    setError(null);
    const next: ParsedTrack[] = [];
    for (const file of Array.from(list)) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        next.push(parseActivityFile(bytes, file.name));
      } catch {
        setError(t("fileTools.mergeFileError", { name: file.name }));
      }
    }
    if (next.length > 0) setTracks(prev => [...prev, ...next]);
  }

  const merged = tracks.length > 0 ? mergeTracks(tracks) : null;
  let gpxText: string | null = null;
  let tcxText: string | null = null;
  if (merged) {
    try {
      gpxText = exportTrackToGpx(merged);
    } catch {
      gpxText = null;
    }
    try {
      tcxText = exportTrackToTcx(merged);
    } catch {
      tcxText = null;
    }
  }
  const gpxUrl = useBlobUrl(gpxText, "application/gpx+xml");
  const tcxUrl = useBlobUrl(tcxText, "application/vnd.garmin.tcx+xml");

  return (
    <section className={CARD + " space-y-4"}>
      <label className={LABEL + " grid gap-2"}>
        {t("fileTools.chooseMultiple")}
        <input
          className={INPUT + " min-w-0 file:mr-3 file:cursor-pointer file:font-semibold"}
          type="file"
          multiple
          accept=".fit,.gpx,.tcx"
          onChange={e => {
            if (e.target.files?.length) void addFiles(e.target.files);
          }}
        />
      </label>
      <p className={MUTED}>{t("fileTools.localOnly")}</p>
      {error && <p role="alert" className={warning}>{error}</p>}
      {tracks.length > 0 && (
        <ul className="divide-y divide-[var(--eh-border)] text-sm">
          {tracks.map((item, idx) => (
            <li key={`${item.name}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span className={BODY}>
                <strong>{item.name}</strong> · {item.points.length} pts
                {item.distanceM !== null && ` · ${(item.distanceM / 1000).toLocaleString(i18n.language, { maximumFractionDigits: 2 })} ${t("tools.km")}`}
              </span>
              <button
                type="button"
                className={SECONDARY_BUTTON}
                onClick={() => setTracks(prev => prev.filter((_, i) => i !== idx))}
              >
                {t("builder.remove")}
              </button>
            </li>
          ))}
        </ul>
      )}
      {merged && (
        <div className="space-y-4">
          <TrackSummary track={merged} />
          <div className="flex flex-wrap gap-3">
            {gpxUrl && (
              <a className={PRIMARY_BUTTON} href={gpxUrl} download="merged-track.gpx">
                {t("fileTools.downloadMergedGpx")}
              </a>
            )}
            {tcxUrl && (
              <a className={SECONDARY_BUTTON} href={tcxUrl} download="merged-track.tcx">
                {t("fileTools.downloadMergedTcx")}
              </a>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

export function FileToolPanel({ slug }: { slug: FileToolSlug }) {
  switch (slug) {
    case "fit-converter":
      return <FitConverterTool />;
    case "gps-privacy":
      return <GpsPrivacyTool />;
    case "workout-converter":
      return <WorkoutConverterTool />;
    case "track-merge":
      return <TrackMergeTool />;
  }
}
