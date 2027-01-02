import type { StepCompliance, WorkoutCompliance } from "../components/TrainingWeek";

export const MIXED_CYCLING_DSL = `5m Z1
10m Z2
3x(30s 215W / 1m 130W)
2x(10m 210-220W / 7m 140-145W)
91m Z2
5m Z1`;

const rawSteps: Array<[number, number | null, boolean, number]> = [
  [300, 1, false, 118],
  [600, 2, false, 172],
  [30, null, true, 214],
  [60, null, true, 129],
  [30, null, true, 216],
  [60, null, true, 131],
  [30, null, true, 213],
  [60, null, true, 130],
  [600, null, true, 214],
  [420, null, true, 142],
  [600, null, true, 216],
  [420, null, true, 143],
  [5460, 2, false, 175],
  [300, 1, false, 121],
];

export const MIXED_CYCLING_STEPS: StepCompliance[] = rawSteps.map(
  ([duration_sec, zone, is_work, mean_value], index) => ({
    index,
    duration_sec,
    measured_sec: duration_sec,
    in_target_sec: Math.round(duration_sec * 0.92),
    in_target_pct: 92,
    step_score_pct: 92,
    mean_value,
    zone,
    is_work,
    status: "hit" as const,
  }),
);

export const MIXED_CYCLING_COMPLIANCE: WorkoutCompliance = {
  overall_pct: 94.2,
  duration_pct: 99.7,
  target_pct: 91.2,
  planned_duration_sec: 8970,
  actual_duration_sec: 8940,
  duration_delta_sec: -30,
  work_intervals_total: 10,
  work_intervals_hit: 10,
  work_intervals_partial: 0,
  alignment_shift_sec: 0,
  band: "on_plan",
  channel: "power",
  steps: MIXED_CYCLING_STEPS,
};
