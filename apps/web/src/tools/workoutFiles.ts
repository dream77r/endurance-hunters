/**
 * Local structured workout parser & converter between Zwift ZWO, ERG and MRC.
 * Zero network calls, safe XML parsing (rejects DOCTYPE), pure deterministic output.
 */

import type { Step } from "../workouts/rides";

export type WorkoutFormat = "zwo" | "erg" | "mrc";

export interface ParsedWorkout {
  name: string;
  sourceFormat: WorkoutFormat;
  steps: Step[]; // [minutes, percentFtp]
  totalSeconds: number;
  avgPercent: number;
  detectedFtp: number | null;
}

function cleanName(raw: string): string {
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, " ").trim();
  return cleaned.slice(0, 80) || "Endurance Hunters Workout";
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function parsePositive(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : null;
}

function summarize(name: string, sourceFormat: WorkoutFormat, steps: Step[], detectedFtp: number | null): ParsedWorkout {
  if (steps.length === 0) throw new Error("Workout has no valid intervals");
  const totalSeconds = steps.reduce((sum, [minutes]) => sum + Math.round(minutes * 60), 0);
  if (totalSeconds <= 0) throw new Error("Workout duration must be positive");
  const weighted = steps.reduce((sum, [minutes, pct]) => sum + Math.round(minutes * 60) * pct, 0);
  return {
    name: cleanName(name),
    sourceFormat,
    steps,
    totalSeconds,
    avgPercent: Math.round(weighted / totalSeconds),
    detectedFtp,
  };
}

export function parseZwoText(source: string): ParsedWorkout {
  if (/<!DOCTYPE/i.test(source)) throw new Error("DOCTYPE is not allowed");
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("Malformed ZWO XML");
  const workoutEl = doc.getElementsByTagName("workout")[0];
  if (!workoutEl) throw new Error("Missing <workout> section in ZWO");

  const name = doc.getElementsByTagName("name")[0]?.textContent ?? "Zwift Workout";
  const steps: Step[] = [];

  for (const child of Array.from(workoutEl.children)) {
    const tag = child.tagName;
    if (tag === "SteadyState") {
      const dur = parsePositive(child.getAttribute("Duration"));
      const power = parsePositive(child.getAttribute("Power"));
      if (dur && power) steps.push([dur / 60, Math.round(power * 100)]);
    } else if (tag === "Warmup" || tag === "Cooldown" || tag === "Ramp") {
      const dur = parsePositive(child.getAttribute("Duration"));
      const low = parsePositive(child.getAttribute("PowerLow"));
      const high = parsePositive(child.getAttribute("PowerHigh"));
      if (dur && low && high) {
        const segments = Math.max(1, Math.min(6, Math.round(dur / 120)));
        const segDur = dur / segments;
        for (let i = 0; i < segments; i++) {
          const frac = segments === 1 ? 0.5 : i / (segments - 1);
          const p = low + (high - low) * frac;
          steps.push([segDur / 60, Math.round(p * 100)]);
        }
      }
    } else if (tag === "IntervalsT") {
      const repeat = parsePositive(child.getAttribute("Repeat"));
      const onDur = parsePositive(child.getAttribute("OnDuration"));
      const offDur = parsePositive(child.getAttribute("OffDuration"));
      const onPwr = parsePositive(child.getAttribute("OnPower"));
      const offPwr = parsePositive(child.getAttribute("OffPower"));
      if (repeat && onDur && offDur && onPwr && offPwr) {
        const count = Math.min(50, Math.round(repeat));
        for (let i = 0; i < count; i++) {
          steps.push([onDur / 60, Math.round(onPwr * 100)]);
          steps.push([offDur / 60, Math.round(offPwr * 100)]);
        }
      }
    } else if (tag === "FreeRide") {
      const dur = parsePositive(child.getAttribute("Duration"));
      if (dur) steps.push([dur / 60, 60]);
    }
  }

  return summarize(name, "zwo", steps, null);
}

export function parseCourseText(source: string, fallbackFtp = 250): ParsedWorkout {
  const lines = source.split(/\r?\n/).map(line => line.trim());
  let name = "Structured Workout";
  let format: "erg" | "mrc" = "mrc";
  let headerFtp: number | null = null;
  let inData = false;
  const points: [number, number][] = [];

  for (const line of lines) {
    if (!line) continue;
    const upper = line.toUpperCase();
    if (upper === "[COURSE DATA]") {
      inData = true;
      continue;
    }
    if (upper === "[END COURSE DATA]") {
      inData = false;
      continue;
    }
    if (!inData) {
      if (upper.startsWith("DESCRIPTION")) {
        const eq = line.indexOf("=");
        if (eq !== -1) name = line.slice(eq + 1).trim() || name;
      } else if (upper.startsWith("FTP")) {
        const eq = line.indexOf("=");
        if (eq !== -1) headerFtp = parsePositive(line.slice(eq + 1));
      } else if (upper.includes("MINUTES") && upper.includes("WATTS")) {
        format = "erg";
      } else if (upper.includes("MINUTES") && upper.includes("PERCENT")) {
        format = "mrc";
      }
      continue;
    }

    const parts = line.split(/\s+/);
    if (parts.length >= 2) {
      const minute = Number(parts[0]);
      const target = Number(parts[1]);
      if (Number.isFinite(minute) && minute >= 0 && Number.isFinite(target) && target >= 0) {
        points.push([minute, target]);
      }
    }
  }

  if (points.length < 2) throw new Error("Course file has fewer than two data points");

  const ftp = format === "erg" ? (headerFtp ?? fallbackFtp) : null;
  if (format === "erg" && (!ftp || ftp <= 0)) throw new Error("Positive FTP is required for ERG");

  const steps: Step[] = [];
  for (let i = 0; i < points.length - 1; i++) {
    const [m1, v1] = points[i];
    const [m2, v2] = points[i + 1];
    const delta = m2 - m1;
    if (delta <= 1e-6) continue;
    const avgVal = (v1 + v2) / 2;
    const pct = format === "erg" ? Math.round((avgVal / ftp!) * 100) : Math.round(avgVal);
    if (pct > 0) steps.push([delta, Math.min(300, pct)]);
  }

  return summarize(name, format, steps, headerFtp);
}

export function parseWorkoutText(source: string, filename = "", fallbackFtp = 250): ParsedWorkout {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".zwo") || source.includes("<workout_file")) {
    return parseZwoText(source);
  }
  if (lower.endsWith(".erg") || lower.endsWith(".mrc") || source.toUpperCase().includes("[COURSE DATA]")) {
    return parseCourseText(source, fallbackFtp);
  }
  throw new Error("Expected a .zwo, .erg or .mrc workout file");
}

export function exportWorkoutZwo(workout: Pick<ParsedWorkout, "name" | "steps">): string {
  const safeName = escapeXml(cleanName(workout.name));
  const body = workout.steps
    .map(([minutes, pct]) => `    <SteadyState Duration="${Math.max(1, Math.round(minutes * 60))}" Power="${(pct / 100).toFixed(2)}"/>`)
    .join("\n");
  return (
    "<workout_file>\n" +
    "  <author>Endurance Hunters</author>\n" +
    `  <name>${safeName}</name>\n` +
    "  <sportType>bike</sportType>\n" +
    "  <workout>\n" +
    body +
    "\n  </workout>\n" +
    "</workout_file>\n"
  );
}

export function exportWorkoutCourse(
  workout: Pick<ParsedWorkout, "name" | "steps">,
  format: "mrc" | "erg",
  ftpWatts = 250,
): string {
  if (format === "erg" && (!Number.isFinite(ftpWatts) || ftpWatts <= 0)) {
    throw new Error("Positive FTP is required for ERG export");
  }
  const safeName = cleanName(workout.name);
  const ext = format;
  const header = [
    "[COURSE HEADER]",
    "VERSION = 2",
    "UNITS = METRIC",
    `DESCRIPTION = ${safeName}`,
    `FILE NAME = workout.${ext}`,
    ...(format === "erg" ? [`FTP = ${Math.round(ftpWatts)}`, "MINUTES WATTS"] : ["MINUTES PERCENT"]),
    "[END COURSE HEADER]",
    "[COURSE DATA]",
  ];
  let seconds = 0;
  for (const [minutes, pct] of workout.steps) {
    const target = format === "erg" ? Math.round((pct * ftpWatts) / 100) : pct;
    header.push(`${Number((seconds / 60).toFixed(6))}\t${target}`);
    seconds += Math.max(1, Math.round(minutes * 60));
    header.push(`${Number((seconds / 60).toFixed(6))}\t${target}`);
  }
  header.push("[END COURSE DATA]");
  return header.join("\r\n") + "\r\n";
}

export const SAMPLE_ZWO = `<workout_file>
  <author>Endurance Hunters</author>
  <name>Sweet Spot 3x10</name>
  <sportType>bike</sportType>
  <workout>
    <Warmup Duration="600" PowerLow="0.50" PowerHigh="0.70"/>
    <IntervalsT Repeat="3" OnDuration="600" OffDuration="240" OnPower="0.88" OffPower="0.55"/>
    <Cooldown Duration="300" PowerLow="0.60" PowerHigh="0.45"/>
  </workout>
</workout_file>`;
