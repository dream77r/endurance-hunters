import type { StepCompliance } from "./TrainingWeek";

/**
 * Compact visual intensity-profile bar chart parsed from workout DSL lines,
 * optionally tinted per step by plan-vs-actual compliance status.
 */

export type ProfileSegment = {
  weight: number;
  zone: 1 | 2 | 3 | 4 | 5 | null;
  label: string;
};

const ZONE_HEIGHT_PCT: Record<1 | 2 | 3 | 4 | 5, number> = {
  1: 28,
  2: 46,
  3: 64,
  4: 82,
  5: 100,
};

const ZONE_COLOR_VAR: Record<1 | 2 | 3 | 4 | 5, string> = {
  1: "var(--eh-ink-3)",
  2: "var(--eh-zone-2)",
  3: "var(--eh-zone-3)",
  4: "var(--eh-zone-4)",
  5: "var(--eh-zone-5)",
};

function detectZone(target: string): 1 | 2 | 3 | 4 | 5 | null {
  const z = /\bZ([1-5])\b/i.exec(target);
  if (z) return Number(z[1]) as 1 | 2 | 3 | 4 | 5;
  if (/rest|easy|recovery|отдых/i.test(target)) return 1;
  if (/\bCSS\b/i.test(target)) return 4;
  const pct = /(\d{2,3})%/.exec(target);
  if (pct) {
    const val = Number(pct[1]);
    if (val < 60) return 1;
    if (val < 76) return 2;
    if (val < 90) return 3;
    if (val < 105) return 4;
    return 5;
  }
  return null;
}

function parseQuantity(raw: string): number {
  const match = /^(\d+(?:\.\d+)?)\s*(h|m|min|s|km|meters?)\b/i.exec(raw.trim());
  if (!match) return 10;
  const num = Number(match[1]);
  const unit = match[2].toLowerCase();
  if (unit === "h") return num * 60;
  if (unit === "s") return Math.max(0.5, num / 60);
  if (unit === "km") return num * 5;
  if (unit.startsWith("meter") || (unit === "m" && /\bCSS\b/i.test(raw))) {
    return Math.max(0.8, num / 100);
  }
  return Math.max(0.5, num);
}

function splitRepeatSteps(inner: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] !== "/") continue;
    const after = inner.slice(i + 1).trimStart();
    if (/^100m\b/i.test(after) && /\d+:\d{2}\s*$/.test(inner.slice(start, i))) {
      continue;
    }
    if (/^\d/.test(after)) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(inner.slice(start).trim());
  return parts.filter(Boolean);
}

export function parseWorkoutProfile(dsl: string): ProfileSegment[] {
  const segments: ProfileSegment[] = [];
  for (const rawLine of dsl.split("\n")) {
    const line = rawLine.trim();
    if (!line) continue;
    const repeat = /^(\d+)\s*[x×х]\s*\((.+)\)$/i.exec(line);
    if (repeat) {
      const reps = Math.min(20, Math.max(1, Number(repeat[1])));
      const innerSteps = splitRepeatSteps(repeat[2]);
      if (innerSteps.length > 0) {
        const parsedInner: ProfileSegment[] = innerSteps.map(step => ({
          weight: parseQuantity(step),
          zone: detectZone(step),
          label: step,
        }));
        for (let i = 0; i < reps; i++) {
          segments.push(...parsedInner);
        }
        continue;
      }
    }
    const single = /^(\d+(?:\.\d+)?\s*(?:h|m|min|s|km|meters?))\s+(.+)$/i.exec(line);
    if (single) {
      segments.push({
        weight: parseQuantity(single[1]),
        zone: detectZone(single[2]),
        label: line,
      });
    }
  }
  return segments;
}

function stepStatusColor(step: StepCompliance): string {
  const zone = (step.zone && step.zone >= 1 && step.zone <= 5 ? step.zone : 2) as 1 | 2 | 3 | 4 | 5;
  if (step.status === "hit") {
    return step.is_work ? "var(--eh-ok)" : "var(--eh-ok-muted)";
  }
  if (step.status === "partial") {
    return "var(--eh-warn)";
  }
  if (step.status === "missed") {
    return "var(--eh-missed-bar)";
  }
  return ZONE_COLOR_VAR[zone];
}

export function WorkoutProfileBar({
  dsl,
  as = "div",
  complianceSteps,
}: {
  dsl: string;
  as?: "div" | "span";
  complianceSteps?: StepCompliance[] | null;
}) {
  const Tag = as;
  if (complianceSteps && complianceSteps.length > 0 && complianceSteps.some(s => s.status !== "no_data")) {
    const totalSec = complianceSteps.reduce((sum, step) => sum + step.duration_sec, 0);
    if (totalSec > 0) {
      return (
        <Tag className="lib-profile-bars" aria-hidden="true">
          {complianceSteps.map(step => {
            const zone = (step.zone && step.zone >= 1 && step.zone <= 5 ? step.zone : 2) as 1 | 2 | 3 | 4 | 5;
            return (
              <span
                key={step.index}
                className="lib-profile-seg"
                data-step-status={step.status}
                style={{
                  flexGrow: Math.max(1, Math.round((step.duration_sec / totalSec) * 100)),
                  height: `${ZONE_HEIGHT_PCT[zone]}%`,
                  backgroundColor: stepStatusColor(step),
                }}
                title={step.step_score_pct != null ? `${Math.round(step.step_score_pct)}%` : undefined}
              />
            );
          })}
        </Tag>
      );
    }
  }

  const segments = parseWorkoutProfile(dsl);
  if (segments.length === 0) return null;
  const total = segments.reduce((sum, seg) => sum + seg.weight, 0);
  if (total <= 0) return null;

  return (
    <Tag className="lib-profile-bars" aria-hidden="true">
      {segments.map((seg, idx) => (
        <span
          key={idx}
          className="lib-profile-seg"
          style={{
            flexGrow: Math.max(1, Math.round((seg.weight / total) * 100)),
            height: `${seg.zone ? ZONE_HEIGHT_PCT[seg.zone] : 48}%`,
            backgroundColor: seg.zone ? ZONE_COLOR_VAR[seg.zone] : "var(--eh-ink-3)",
            opacity: seg.zone ? undefined : 0.55,
          }}
          title={seg.label}
        />
      ))}
    </Tag>
  );
}
