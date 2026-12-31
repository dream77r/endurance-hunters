//! Pure deterministic plan-vs-actual workout compliance scoring.
//!
//! Compares flattened planned workout steps against a 1 Hz aligned sensor channel
//! (power in watts, heart rate in bpm, or speed in m/s) plus total actual duration.
//! Missing telemetry stays `None` and is never replaced by a synthetic zero.

use serde::{Deserialize, Serialize};

/// Default relative tolerance applied around target bounds (5%).
pub const DEFAULT_TOLERANCE_PCT: f64 = 0.05;
const SHIFT_STEP_SEC: i32 = 15;
const MAX_SHIFT_SEC: i32 = 300;
const MIN_SHIFT_GAIN_PCT: f64 = 3.0;
const STEP_HIT_PCT: f64 = 75.0;
const STEP_PARTIAL_PCT: f64 = 45.0;
const OVERALL_ON_PLAN_PCT: f64 = 85.0;
const OVERALL_PARTIAL_PCT: f64 = 55.0;
const DURATION_WEIGHT: f64 = 0.35;
const TARGET_WEIGHT: f64 = 0.65;

/// Flattened single planned step passed into compliance evaluation.
#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlannedComplianceStep {
    /// Expected step duration in seconds (must be positive).
    pub duration_sec: u32,
    /// Lower target bound in the sensor channel's native unit (optional).
    #[serde(default)]
    pub target_low: Option<f64>,
    /// Upper target bound in the sensor channel's native unit (optional).
    #[serde(default)]
    pub target_high: Option<f64>,
    /// Marks a primary work interval (e.g. threshold/VO2max work reps).
    #[serde(default)]
    pub is_work: bool,
    /// Optional intensity zone (1..=5) echoed back for UI rendering.
    #[serde(default)]
    pub zone: Option<u8>,
}

/// Execution classification for one planned step.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum StepComplianceStatus {
    Hit,
    Partial,
    Missed,
    NoData,
}

/// Overall compliance tier for a completed workout.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ComplianceBand {
    OnPlan,
    Partial,
    OffPlan,
}

/// Per-step compliance breakdown aligned with the flattened input steps.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct StepCompliance {
    pub index: usize,
    pub duration_sec: u32,
    pub measured_sec: u32,
    pub in_target_sec: u32,
    pub in_target_pct: Option<f64>,
    pub step_score_pct: Option<f64>,
    pub mean_value: Option<f64>,
    pub zone: Option<u8>,
    pub is_work: bool,
    pub status: StepComplianceStatus,
}

/// Aggregated plan-vs-actual workout compliance report.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct WorkoutCompliance {
    pub overall_pct: Option<f64>,
    pub duration_pct: Option<f64>,
    pub target_pct: Option<f64>,
    pub planned_duration_sec: Option<u32>,
    pub actual_duration_sec: Option<u32>,
    pub duration_delta_sec: Option<i64>,
    pub work_intervals_total: u32,
    pub work_intervals_hit: Option<u32>,
    pub work_intervals_partial: Option<u32>,
    pub alignment_shift_sec: i32,
    pub band: Option<ComplianceBand>,
    pub steps: Vec<StepCompliance>,
}

fn round1(value: f64) -> f64 {
    (value * 10.0).round() / 10.0
}

fn validate_inputs(
    steps: &[PlannedComplianceStep],
    samples: &[Option<f64>],
    tolerance_pct: f64,
) -> Result<(), String> {
    if !tolerance_pct.is_finite() || !(0.0..=0.5).contains(&tolerance_pct) {
        return Err("tolerance_pct must be finite and within [0, 0.5]".into());
    }
    for step in steps {
        if step.duration_sec == 0 {
            return Err("planned step duration must be positive".into());
        }
        if let Some(lo) = step.target_low {
            if !lo.is_finite() || lo < 0.0 {
                return Err("target_low must be finite and non-negative".into());
            }
        }
        if let Some(hi) = step.target_high {
            if !hi.is_finite() || hi < 0.0 {
                return Err("target_high must be finite and non-negative".into());
            }
        }
        if let (Some(lo), Some(hi)) = (step.target_low, step.target_high) {
            if lo > hi {
                return Err("target_low exceeds target_high".into());
            }
        }
    }
    if samples
        .iter()
        .flatten()
        .any(|v| !v.is_finite() || *v < 0.0)
    {
        return Err("samples must be finite and non-negative".into());
    }
    Ok(())
}

fn in_target(value: f64, low: Option<f64>, high: Option<f64>, tol: f64) -> bool {
    let low_ok = low.is_none_or(|lo| value >= lo * (1.0 - tol));
    let high_ok = high.is_none_or(|hi| value <= hi * (1.0 + tol));
    low_ok && high_ok
}

fn evaluate_at_shift(
    steps: &[PlannedComplianceStep],
    samples: &[Option<f64>],
    shift_sec: i32,
    tolerance_pct: f64,
) -> (Vec<StepCompliance>, Option<f64>, Option<u32>, Option<u32>) {
    let has_stream = samples.iter().any(Option::is_some);
    let stream_len = samples.len() as i64;
    let mut out = Vec::with_capacity(steps.len());
    let mut cursor: i64 = 0;

    let mut weighted_in_target: f64 = 0.0;
    let mut weighted_planned: f64 = 0.0;
    let mut any_targeted_measured = false;

    let mut work_measured_any = false;
    let mut work_hit: u32 = 0;
    let mut work_partial: u32 = 0;

    for (index, step) in steps.iter().enumerate() {
        let dur = i64::from(step.duration_sec);
        let win_start = cursor + i64::from(shift_sec);
        let win_end = win_start + dur;
        cursor += dur;

        let has_target = step.target_low.is_some() || step.target_high.is_some();

        if !has_stream {
            out.push(StepCompliance {
                index,
                duration_sec: step.duration_sec,
                measured_sec: 0,
                in_target_sec: 0,
                in_target_pct: None,
                step_score_pct: None,
                mean_value: None,
                zone: step.zone,
                is_work: step.is_work,
                status: StepComplianceStatus::NoData,
            });
            continue;
        }

        let clamped_start = win_start.clamp(0, stream_len) as usize;
        let clamped_end = win_end.clamp(0, stream_len) as usize;
        let covered_sec = clamped_end.saturating_sub(clamped_start) as u32;

        let mut measured_sec: u32 = 0;
        let mut in_target_sec: u32 = 0;
        let mut sum_val: f64 = 0.0;

        for &sample in &samples[clamped_start..clamped_end] {
            if let Some(v) = sample {
                measured_sec += 1;
                sum_val += v;
                if has_target && in_target(v, step.target_low, step.target_high, tolerance_pct) {
                    in_target_sec += 1;
                }
            }
        }

        let mean_value = (measured_sec > 0).then(|| round1(sum_val / f64::from(measured_sec)));

        let (in_target_pct, step_score_pct, status) = if has_target {
            if covered_sec == 0 {
                // Workout ended before this planned step was reached.
                weighted_planned += f64::from(step.duration_sec);
                (None, Some(0.0), StepComplianceStatus::Missed)
            } else if measured_sec == 0 {
                // Athlete was riding/running through the window, but sensor channel was absent.
                (None, None, StepComplianceStatus::NoData)
            } else {
                any_targeted_measured = true;
                if step.is_work {
                    work_measured_any = true;
                }
                // Scale in-target seconds if there were minor sensor dropouts inside the covered
                // portion, while still penalizing unreached time if the workout ended early.
                let coverage_ratio = f64::from(covered_sec) / f64::from(step.duration_sec);
                let hit_rate = f64::from(in_target_sec) / f64::from(measured_sec);
                let effective_in_target_sec = hit_rate * f64::from(covered_sec);
                let score = hit_rate * coverage_ratio * 100.0;

                weighted_in_target += effective_in_target_sec;
                weighted_planned += f64::from(step.duration_sec);

                let st = if score >= STEP_HIT_PCT {
                    StepComplianceStatus::Hit
                } else if score >= STEP_PARTIAL_PCT {
                    StepComplianceStatus::Partial
                } else {
                    StepComplianceStatus::Missed
                };
                if step.is_work {
                    match st {
                        StepComplianceStatus::Hit => work_hit += 1,
                        StepComplianceStatus::Partial => work_partial += 1,
                        StepComplianceStatus::Missed | StepComplianceStatus::NoData => {}
                    }
                }
                (
                    Some(round1(hit_rate * 100.0)),
                    Some(round1(score)),
                    st,
                )
            }
        } else {
            // Untargeted step (e.g. open recovery/rest): judge only time coverage.
            let cov_pct = f64::from(covered_sec) / f64::from(step.duration_sec) * 100.0;
            let st = if cov_pct >= STEP_HIT_PCT {
                StepComplianceStatus::Hit
            } else if cov_pct >= STEP_PARTIAL_PCT {
                StepComplianceStatus::Partial
            } else {
                StepComplianceStatus::Missed
            };
            (None, Some(round1(cov_pct)), st)
        };

        out.push(StepCompliance {
            index,
            duration_sec: step.duration_sec,
            measured_sec,
            in_target_sec,
            in_target_pct,
            step_score_pct,
            mean_value,
            zone: step.zone,
            is_work: step.is_work,
            status,
        });
    }

    let target_pct = if any_targeted_measured && weighted_planned > 0.0 {
        Some(round1((weighted_in_target / weighted_planned * 100.0).clamp(0.0, 100.0)))
    } else {
        None
    };

    let (work_hit_opt, work_partial_opt) = if work_measured_any {
        (Some(work_hit), Some(work_partial))
    } else {
        (None, None)
    };

    (out, target_pct, work_hit_opt, work_partial_opt)
}

fn choose_best_shift(
    steps: &[PlannedComplianceStep],
    samples: &[Option<f64>],
    tolerance_pct: f64,
) -> i32 {
    if !samples.iter().any(Option::is_some) {
        return 0;
    }
    let has_work_targets = steps
        .iter()
        .any(|s| s.is_work && (s.target_low.is_some() || s.target_high.is_some()));
    if !has_work_targets || steps.len() < 2 {
        return 0;
    }

    let (_, base_target, _, _) = evaluate_at_shift(steps, samples, 0, tolerance_pct);
    let Some(base_score) = base_target else {
        return 0;
    };

    let first_work_offset: i32 = steps
        .iter()
        .take_while(|s| !s.is_work)
        .map(|s| i32::try_from(s.duration_sec).unwrap_or(i32::MAX))
        .fold(0i32, |acc, d| acc.saturating_add(d));
    let planned_total: i32 = steps
        .iter()
        .map(|s| i32::try_from(s.duration_sec).unwrap_or(i32::MAX))
        .fold(0i32, |acc, d| acc.saturating_add(d));
    let stream_len = i32::try_from(samples.len()).unwrap_or(i32::MAX);

    let max_pos = MAX_SHIFT_SEC.min((stream_len - planned_total).abs().max(first_work_offset).min(MAX_SHIFT_SEC));
    let max_neg = MAX_SHIFT_SEC.min(first_work_offset);

    let mut best_shift = 0i32;
    let mut best_score = base_score;

    let mut shift = -max_neg;
    while shift <= max_pos {
        if shift != 0 {
            let (_, candidate, _, _) = evaluate_at_shift(steps, samples, shift, tolerance_pct);
            if let Some(score) = candidate {
                if score >= base_score + MIN_SHIFT_GAIN_PCT
                    && (score > best_score
                        || ((score - best_score).abs() < f64::EPSILON
                            && shift.abs() < best_shift.abs()))
                {
                    best_score = score;
                    best_shift = shift;
                }
            }
        }
        shift += SHIFT_STEP_SEC;
    }
    best_shift
}

/// Evaluate how closely a recorded workout matched a planned step profile.
///
/// * `steps` — flattened planned steps (repeats already expanded).
/// * `samples` — 1 Hz aligned sensor values in the same unit as step targets (may be empty).
/// * `planned_duration_sec` — fallback total planned seconds when `steps` is empty.
/// * `actual_duration_sec` — total recorded duration in seconds (`None` if unknown).
/// * `tolerance_pct` — relative band margin around `[target_low, target_high]`, default `0.05`.
pub fn evaluate_workout_compliance(
    steps: &[PlannedComplianceStep],
    samples: &[Option<f64>],
    planned_duration_sec: Option<u32>,
    actual_duration_sec: Option<u32>,
    tolerance_pct: f64,
) -> Result<WorkoutCompliance, String> {
    validate_inputs(steps, samples, tolerance_pct)?;

    let steps_total_u64: u64 = steps.iter().map(|s| u64::from(s.duration_sec)).sum();
    let planned_total = if steps_total_u64 > 0 {
        u32::try_from(steps_total_u64).ok()
    } else {
        planned_duration_sec.filter(|&d| d > 0)
    };

    let inferred_actual = actual_duration_sec
        .filter(|&d| d > 0)
        .or_else(|| (!samples.is_empty()).then(|| u32::try_from(samples.len()).unwrap_or(u32::MAX)));

    let (duration_pct, duration_delta_sec) = match (planned_total, inferred_actual) {
        (Some(p), Some(a)) if p > 0 => {
            let delta = i64::from(a) - i64::from(p);
            let rel_err = (delta.abs() as f64) / f64::from(p);
            let score = (1.0 - rel_err).clamp(0.0, 1.0) * 100.0;
            (Some(round1(score)), Some(delta))
        }
        _ => (None, None),
    };

    let alignment_shift_sec = choose_best_shift(steps, samples, tolerance_pct);
    let (step_rows, target_pct, work_intervals_hit, work_intervals_partial) =
        evaluate_at_shift(steps, samples, alignment_shift_sec, tolerance_pct);

    let work_intervals_total = steps
        .iter()
        .filter(|s| s.is_work && (s.target_low.is_some() || s.target_high.is_some()))
        .count() as u32;

    let overall_pct = match (duration_pct, target_pct) {
        (Some(d), Some(t)) => Some(round1(DURATION_WEIGHT * d + TARGET_WEIGHT * t)),
        (Some(d), None) => Some(d),
        (None, Some(t)) => Some(t),
        (None, None) => None,
    };

    let band = overall_pct.map(|pct| {
        if pct >= OVERALL_ON_PLAN_PCT {
            ComplianceBand::OnPlan
        } else if pct >= OVERALL_PARTIAL_PCT {
            ComplianceBand::Partial
        } else {
            ComplianceBand::OffPlan
        }
    });

    Ok(WorkoutCompliance {
        overall_pct,
        duration_pct,
        target_pct,
        planned_duration_sec: planned_total,
        actual_duration_sec: inferred_actual,
        duration_delta_sec,
        work_intervals_total,
        work_intervals_hit,
        work_intervals_partial,
        alignment_shift_sec,
        band,
        steps: step_rows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lt2_5x5_steps() -> Vec<PlannedComplianceStep> {
        let mut steps = vec![PlannedComplianceStep {
            duration_sec: 600,
            target_low: Some(150.0),
            target_high: Some(190.0),
            is_work: false,
            zone: Some(2),
        }];
        for _ in 0..5 {
            steps.push(PlannedComplianceStep {
                duration_sec: 300,
                target_low: Some(250.0),
                target_high: Some(275.0),
                is_work: true,
                zone: Some(4),
            });
            steps.push(PlannedComplianceStep {
                duration_sec: 180,
                target_low: Some(120.0),
                target_high: Some(165.0),
                is_work: false,
                zone: Some(1),
            });
        }
        steps.push(PlannedComplianceStep {
            duration_sec: 600,
            target_low: Some(120.0),
            target_high: Some(170.0),
            is_work: false,
            zone: Some(1),
        });
        steps
    }

    #[test]
    fn perfect_interval_execution_scores_100() {
        let steps = lt2_5x5_steps();
        let mut samples = Vec::new();
        samples.extend(std::iter::repeat_n(Some(170.0), 600));
        for _ in 0..5 {
            samples.extend(std::iter::repeat_n(Some(262.0), 300));
            samples.extend(std::iter::repeat_n(Some(140.0), 180));
        }
        samples.extend(std::iter::repeat_n(Some(145.0), 600));

        let report = evaluate_workout_compliance(
            &steps,
            &samples,
            None,
            Some(samples.len() as u32),
            DEFAULT_TOLERANCE_PCT,
        )
        .unwrap();

        assert_eq!(report.duration_pct, Some(100.0));
        assert_eq!(report.target_pct, Some(100.0));
        assert_eq!(report.overall_pct, Some(100.0));
        assert_eq!(report.work_intervals_total, 5);
        assert_eq!(report.work_intervals_hit, Some(5));
        assert_eq!(report.band, Some(ComplianceBand::OnPlan));
        assert_eq!(report.alignment_shift_sec, 0);
        assert!(report.steps.iter().all(|s| s.status == StepComplianceStatus::Hit));
    }

    #[test]
    fn stopping_early_marks_unreached_intervals_missed() {
        let steps = lt2_5x5_steps();
        // Only warmup + 3 work + 3 rest = 600 + 3*480 = 2040s out of 3600s.
        let mut samples = Vec::new();
        samples.extend(std::iter::repeat_n(Some(170.0), 600));
        for _ in 0..3 {
            samples.extend(std::iter::repeat_n(Some(262.0), 300));
            samples.extend(std::iter::repeat_n(Some(140.0), 180));
        }

        let report = evaluate_workout_compliance(
            &steps,
            &samples,
            None,
            Some(samples.len() as u32),
            DEFAULT_TOLERANCE_PCT,
        )
        .unwrap();

        assert_eq!(report.work_intervals_total, 5);
        assert_eq!(report.work_intervals_hit, Some(3));
        assert_eq!(report.duration_delta_sec, Some(-1560));
        assert_eq!(report.band, Some(ComplianceBand::Partial));
        // Work intervals #4 and #5 are at step indices 7 and 9.
        assert_eq!(report.steps[7].status, StepComplianceStatus::Missed);
        assert_eq!(report.steps[9].status, StepComplianceStatus::Missed);
    }

    #[test]
    fn longer_warmup_aligns_intervals_deterministically() {
        let steps = lt2_5x5_steps();
        // Athlete rode 12m warmup (720s, +120s extra), then nailed all 5x5m intervals.
        let mut samples = Vec::new();
        samples.extend(std::iter::repeat_n(Some(170.0), 720));
        for _ in 0..5 {
            samples.extend(std::iter::repeat_n(Some(262.0), 300));
            samples.extend(std::iter::repeat_n(Some(140.0), 180));
        }
        samples.extend(std::iter::repeat_n(Some(145.0), 600));

        let report = evaluate_workout_compliance(
            &steps,
            &samples,
            None,
            Some(samples.len() as u32),
            DEFAULT_TOLERANCE_PCT,
        )
        .unwrap();

        assert_eq!(report.alignment_shift_sec, 120);
        assert_eq!(report.work_intervals_hit, Some(5));
        assert_eq!(report.target_pct, Some(100.0));
        assert_eq!(report.band, Some(ComplianceBand::OnPlan));
    }

    #[test]
    fn missing_telemetry_degrades_honestly_to_duration_only() {
        let steps = lt2_5x5_steps();
        let report = evaluate_workout_compliance(
            &steps,
            &[],
            None,
            Some(3600),
            DEFAULT_TOLERANCE_PCT,
        )
        .unwrap();

        assert_eq!(report.duration_pct, Some(100.0));
        assert_eq!(report.target_pct, None);
        assert_eq!(report.overall_pct, Some(100.0));
        assert_eq!(report.work_intervals_total, 5);
        assert_eq!(report.work_intervals_hit, None);
        assert_eq!(report.work_intervals_partial, None);
        assert!(report.steps.iter().all(|s| s.status == StepComplianceStatus::NoData));
    }

    #[test]
    fn sensor_dropout_inside_step_is_no_data_not_missed() {
        let steps = vec![
            PlannedComplianceStep {
                duration_sec: 60,
                target_low: Some(200.0),
                target_high: Some(220.0),
                is_work: true,
                zone: Some(4),
            },
            PlannedComplianceStep {
                duration_sec: 60,
                target_low: Some(200.0),
                target_high: Some(220.0),
                is_work: true,
                zone: Some(4),
            },
        ];
        // First step measured on target; second step sensor dropped completely.
        let mut samples = vec![Some(210.0); 60];
        samples.extend(vec![None; 60]);

        let report = evaluate_workout_compliance(
            &steps,
            &samples,
            None,
            Some(120),
            DEFAULT_TOLERANCE_PCT,
        )
        .unwrap();

        assert_eq!(report.steps[0].status, StepComplianceStatus::Hit);
        assert_eq!(report.steps[1].status, StepComplianceStatus::NoData);
        assert_eq!(report.target_pct, Some(100.0));
        assert_eq!(report.work_intervals_hit, Some(1));
    }

    #[test]
    fn rejects_invalid_bounds_and_non_finite_samples() {
        let bad_step = vec![PlannedComplianceStep {
            duration_sec: 60,
            target_low: Some(250.0),
            target_high: Some(200.0),
            is_work: true,
            zone: None,
        }];
        assert!(evaluate_workout_compliance(&bad_step, &[], None, Some(60), 0.05).is_err());

        let ok_step = vec![PlannedComplianceStep {
            duration_sec: 60,
            target_low: Some(150.0),
            target_high: Some(200.0),
            is_work: false,
            zone: Some(2),
        }];
        assert!(evaluate_workout_compliance(&ok_step, &[Some(f64::NAN)], None, Some(60), 0.05).is_err());
    }
}
