import { useState } from "react";
import { useTranslation } from "react-i18next";
import { apiRequest } from "../../api";
import { BODY, INPUT, PRIMARY_BUTTON } from "../../styles";
import { caption, field, type Run } from "./shared";

export type Point = [number, number];
export type Sample = [number, number, number];

export function SegmentRoute({ route, track = [], preview = false }: {
  route: Point[]; track?: Sample[]; preview?: boolean;
}) {
  const { t } = useTranslation();
  if (route.length < 2) return null;
  const [lat, lon] = route[0];
  const project = ([y, x]: Point | Sample) => [
    (((x - lon + 540) % 360) - 180) * Math.cos(lat * Math.PI / 180), lat - y,
  ];
  const course = route.map(project);
  const samples = track.map(project);
  const points = [...course, ...samples];
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  const left = Math.min(...xs), top = Math.min(...ys);
  const width = Math.max(...xs) - left, height = Math.max(...ys) - top;
  const scale = Math.min(416 / width, 146 / height, 1e9);
  const xy = ([x, y]: number[]) => [220 + (x - left - width / 2) * scale, 85 + (y - top - height / 2) * scale];
  const coords = (path: number[][]) => path.map(p => xy(p).map(v => v.toFixed(2)).join(",")).join(" ");
  const [sx, sy] = xy(course[0]), [fx, fy] = xy(course[course.length - 1]);
  return <figure>
    <svg role="img" aria-label={t(preview ? "segments.preview" : "segments.outline")} viewBox="0 0 440 170"
      className="w-full max-h-52 rounded-xl bg-[var(--eh-subtle)]" fill="none" strokeLinejoin="round">
      <polyline points={coords(course)} stroke="var(--eh-salmon)" strokeWidth="5" />
      {samples.length > 0 && <polyline points={coords(samples)} stroke="var(--eh-ink)" strokeWidth="2" />}
      <circle cx={sx} cy={sy} r="6" fill="var(--eh-bg)" stroke="var(--eh-salmon-deep)" strokeWidth="3" />
      <rect x={fx - 6} y={fy - 6} width="12" height="12" fill="var(--eh-ink)" />
    </svg>
    <figcaption className={caption + " mt-1"}>{t("segments.legend")}{samples.length > 0 && " · " + t("segments.track")}</figcaption>
  </figure>;
}

function parsePoints(value: string): Point[] | null {
  const rows = value.trim().split(/\r?\n/);
  if (rows.length < 2 || rows.length > 500) return null;
  const points: Point[] = [];
  for (const row of rows) {
    const numbers = row.trim().split(/[\s,;]+/);
    if (numbers.length !== 2 || numbers.some(s => !s || !Number.isFinite(Number(s)))) return null;
    const [lat, lon] = numbers.map(Number);
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    points.push([lat, lon]);
  }
  return points;
}

// Extract only a single course. Do not join separate GPX legs or upload the file.
async function readCourse(file: File) {
  if (file.size > 2_000_000) return null;
  const text = await file.text();
  if (/<!DOCTYPE/i.test(text)) return null;
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.documentElement.localName !== "gpx") return null;
  const legs = [...doc.getElementsByTagNameNS("*", "trkseg"), ...doc.getElementsByTagNameNS("*", "rte")];
  if (legs.length !== 1) return null;
  const points = Array.from(legs[0].children).filter(p => ["trkpt", "rtept"].includes(p.localName));
  const value = points.map(p => [p.getAttribute("lat"), p.getAttribute("lon")].join(", ")).join("\n");
  return parsePoints(value) ? value : null;
}

export function NewSegment({ run }: { run: Run }) {
  const { t } = useTranslation();
  const [value, setValue] = useState("");
  const [invalidFile, setInvalidFile] = useState(false);
  const [reading, setReading] = useState(false);
  const route = parsePoints(value);
  return <details className="journal-fold">
    <summary>{t("segments.new")}</summary>
    <form className="grid gap-4" onSubmit={e => {
      e.preventDefault();
      if (!route || reading) return;
      const form = e.currentTarget;
      const data = new FormData(form);
      void run(async () => {
        await apiRequest("/community/segments", { body: {
          name: String(data.get("name")).trim(), sport: data.get("sport"), route,
        } });
        form.reset();
        setValue("");
        form.closest("details")?.removeAttribute("open");
      }, "segments.created", { 422: "segments.invalidRoute", 409: "segments.duplicate" });
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className={field}>{t("segments.name")}<input className={INPUT} name="name" required minLength={2} maxLength={80} /></label>
        <label className={field}>{t("community.sport")}
          <select name="sport" className={INPUT}>
            <option value="running">{t("sport.running")}</option>
            <option value="cycling">{t("sport.cycling")}</option>
          </select>
        </label>
      </div>
      <p className={BODY}>{t("segments.routeHint")}</p>
      <label className={field}>{t("segments.gpx")}
        <input type="file" accept=".gpx" className={INPUT} disabled={reading} onChange={async e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setReading(true);
          const points = await readCourse(file).catch(() => null);
          setInvalidFile(!points);
          setValue(points ?? "");
          setReading(false);
        }} />
      </label>
      {invalidFile && <p role="alert">{t("segments.gpxError")}</p>}
      <label className={field}>{t("segments.coords")}
        <textarea className={INPUT} rows={4} value={value} disabled={reading} required maxLength={30000}
          onChange={e => { setInvalidFile(false); setValue(e.target.value); }} />
      </label>
      {route ? <SegmentRoute route={route} preview /> : value && <p role="alert">{t("segments.invalidRoute")}</p>}
      <p className={BODY}>{t("segments.publishHint")}</p>
      <button disabled={!route || reading} className={PRIMARY_BUTTON + " justify-self-start"}>{t("segments.publish")}</button>
    </form>
  </details>;
}
