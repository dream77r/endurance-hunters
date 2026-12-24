use super::read_fit;
use embedded_io_adapters::std::FromStd;
use rustyfit::{
    profile::{
        mesgdef,
        typedef::{self, Intensity, MesgNum, WktStepDuration as Duration, WktStepTarget as Target},
    },
    proto::FIT,
    Encoder,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Cursor;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sport {
    Swimming,
    Cycling,
    Running,
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SwimTarget {
    CssOffsetSec(i16),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WorkoutStep {
    Distance {
        meters: u32,
        target: Option<SwimTarget>,
        /// Human-readable target cue stored in the FIT step notes.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        notes: Option<String>,
    },
    Time {
        seconds: u32,
        /// Target power in watts encoded natively in Garmin FIT custom target range.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        power_watts: Option<u16>,
        /// Optional upper bound when the target is an explicit watt range.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        power_watts_high: Option<u16>,
        /// Human-readable target cue stored in the FIT step notes.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        notes: Option<String>,
    },
    Rest {
        seconds: u32,
    },
    Repeat {
        count: u32,
        steps: Vec<WorkoutStep>,
    },
}

impl WorkoutStep {
    /// Build a distance step in metres with a CSS offset in seconds per 100 m.
    pub fn swim_distance(meters: u32, target: SwimTarget) -> Self {
        Self::Distance {
            meters,
            target: Some(target),
            notes: None,
        }
    }
    /// Build a time-based rest in seconds.
    pub fn rest_duration_sec(seconds: u32) -> Self {
        Self::Rest { seconds }
    }
    /// Repeat the enclosed sequence exactly count times.
    pub fn repeat(count: u32, steps: Vec<Self>) -> Self {
        Self::Repeat { count, steps }
    }
}

#[derive(Debug, Serialize)]
pub struct DecodedStep {
    pub step: WorkoutStep,
    /// Common single-rest duration in this block (never multiplied by repeat count).
    pub rest_duration_sec: Option<u32>,
}
#[derive(Debug, Serialize)]
pub struct DecodedWorkout {
    pub name: String,
    pub sport: Sport,
    pub steps: Vec<DecodedStep>,
    pub planned_distance_meters: Option<u32>,
}

fn scale(value: u32, factor: u32) -> Result<u32, String> {
    value
        .checked_mul(factor)
        .filter(|v| *v > 0 && *v < u32::MAX)
        .ok_or_else(|| "invalid FIT step duration".into())
}

fn flatten(
    steps: &[WorkoutStep],
    out: &mut Vec<mesgdef::WorkoutStep>,
    depth: usize,
) -> Result<(), String> {
    if steps.is_empty() || depth > 32 {
        return Err("empty or excessively nested workout".into());
    }
    for step in steps {
        let mut raw = mesgdef::WorkoutStep::new();
        raw.target_type = Target::OPEN;
        raw.target_value = 0;
        match step {
            WorkoutStep::Repeat { count, steps } => {
                if *count == 0 || *count == u32::MAX {
                    return Err("invalid repeat count".into());
                }
                raw.duration_type = Duration::REPEAT_UNTIL_STEPS_CMPLT;
                raw.duration_value = out.len() as u32;
                raw.target_value = *count;
                flatten(steps, out, depth + 1)?;
            }
            WorkoutStep::Distance {
                meters,
                target,
                notes,
            } => {
                raw.intensity = Intensity::ACTIVE;
                raw.duration_type = Duration::DISTANCE;
                raw.duration_value = scale(*meters, 100)?;
                // FIT has no relative CSS pace field. Display it as a workout cue.
                let mut cues: Vec<String> = notes.iter().cloned().collect();
                if let Some(SwimTarget::CssOffsetSec(offset)) = target {
                    cues.push(format!("CSS {offset:+} s/100m"));
                }
                if !cues.is_empty() {
                    raw.notes = cues.join("; ").into();
                }
            }
            WorkoutStep::Rest { seconds } => {
                raw.intensity = Intensity::REST;
                raw.duration_type = Duration::TIME;
                raw.duration_value = scale(*seconds, 1000)?;
            }
            WorkoutStep::Time {
                seconds,
                power_watts,
                power_watts_high,
                notes,
            } => {
                raw.intensity = Intensity::ACTIVE;
                raw.duration_type = Duration::TIME;
                raw.duration_value = scale(*seconds, 1000)?;
                if let Some(watts) = power_watts {
                    let low = u32::from(*watts);
                    let high = power_watts_high.map_or(low, u32::from);
                    if high < low {
                        return Err("invalid FIT power range".into());
                    }
                    raw.target_type = Target::POWER;
                    raw.target_value = 0;
                    raw.custom_target_value_low = low + 1000;
                    raw.custom_target_value_high = high + 1000;
                }
                if let Some(text) = notes {
                    raw.notes = text.clone().into();
                }
            }
        }
        // MessageIndex reserves its high bits for flags.
        if out.len() > 0xfff {
            return Err("too many workout steps".into());
        }
        raw.message_index = typedef::MessageIndex(out.len() as u16);
        out.push(raw);
    }
    Ok(())
}

/// Encode a complete FIT workout into memory. Repeats reference the first child message index.
/// Distance is in metres, rest is in seconds. Relative CSS cues are stored in FIT step notes.
/// Uses FIT relative time with the export itself as the origin.
pub fn encode_fit_workout(
    name: &str,
    sport: Sport,
    steps: &[WorkoutStep],
) -> Result<Vec<u8>, String> {
    encode_fit_workout_at(name, sport, steps, None)
}

/// Encode a workout with an optional UTC creation time in Unix seconds. With no wall-clock
/// input, the file starts at the origin of its relative FIT timeline. Its serial number
/// identifies the workout content independently of the creation time.
pub fn encode_fit_workout_at(
    name: &str,
    sport: Sport,
    steps: &[WorkoutStep],
    created_unix_sec: Option<i64>,
) -> Result<Vec<u8>, String> {
    if name.contains('\0') || name.len() > 254 {
        return Err("invalid workout name".into());
    }
    distance_total(steps, 0)?;
    let mut raw = Vec::new();
    flatten(steps, &mut raw, 0)?;
    let mut id = mesgdef::FileId::new();
    id.r#type = typedef::File::WORKOUT;
    id.manufacturer = typedef::Manufacturer::DEVELOPMENT;
    id.time_created = match created_unix_sec {
        Some(seconds) => {
            let stamp = typedef::DateTime::from_unix_timestamp(seconds);
            if stamp.0 < typedef::DateTime::MIN.0 || stamp.unix_timestamp().is_none() {
                return Err("creation time outside absolute FIT timestamp range".into());
            }
            stamp
        }
        None => typedef::DateTime(0), // elapsed seconds since the start of this export
    };
    let mut digest = Sha256::new();
    serde_json::to_writer(&mut digest, &(name, sport, steps)).map_err(|e| e.to_string())?;
    let hash = digest.finalize();
    id.serial_number = u32::from_be_bytes([hash[0], hash[1], hash[2], hash[3]]).max(1);
    let mut workout = mesgdef::Workout::new();
    workout.wkt_name = name.into();
    workout.sport = match sport {
        Sport::Swimming => typedef::Sport::SWIMMING,
        Sport::Cycling => typedef::Sport::CYCLING,
        Sport::Running => typedef::Sport::RUNNING,
    };
    workout.num_valid_steps = raw.len() as u16;
    let mut fit = FIT {
        messages: vec![id.into(), workout.into()],
        ..Default::default()
    };
    fit.messages
        .extend(raw.into_iter().map(rustyfit::proto::Message::from));
    let mut bytes = Vec::new();
    Encoder::new()
        .encode(FromStd::new(Cursor::new(&mut bytes)), &mut fit)
        .map_err(|e| e.to_string())?;
    Ok(bytes)
}

fn distance_total(steps: &[WorkoutStep], depth: usize) -> Result<Option<u32>, String> {
    if depth > 32 {
        return Err("too many nested repeats".into());
    }
    let mut sum: Option<u32> = None;
    for step in steps {
        let distance = match step {
            WorkoutStep::Distance { meters, .. } => Some(*meters),
            WorkoutStep::Repeat { count, steps } => distance_total(steps, depth + 1)?
                .map(|d| d.checked_mul(*count).ok_or("distance overflow"))
                .transpose()?,
            _ => None,
        };
        if let Some(d) = distance {
            sum = Some(
                sum.unwrap_or_default()
                    .checked_add(d)
                    .ok_or("distance overflow")?,
            );
        }
    }
    Ok(sum)
}

fn rest_seconds(step: &WorkoutStep) -> Option<u32> {
    let mut pending = vec![step];
    let mut duration = None;
    while let Some(step) = pending.pop() {
        match step {
            WorkoutStep::Rest { seconds } => {
                if duration.is_some_and(|d| d != *seconds) {
                    return None;
                }
                duration = Some(*seconds);
            }
            WorkoutStep::Repeat { steps, .. } => pending.extend(steps),
            _ => {}
        }
    }
    duration
}

fn unscale(raw: u32, factor: u32) -> Result<u32, String> {
    if raw == 0 || raw == u32::MAX || !raw.is_multiple_of(factor) {
        return Err("invalid or fractional workout duration".into());
    }
    Ok(raw / factor)
}

/// Read active distance/time steps, rests and repeat blocks. Reject unsupported duration
/// kinds or invalid repeat references. Compute total prescribed metres without expanding repeats.
pub fn decode_fit_workout(bytes: &[u8]) -> Result<DecodedWorkout, String> {
    let mut workout = None;
    // Entries keep the FIT index of the first message in the (possibly nested) step.
    let mut blocks: Vec<(u32, WorkoutStep, usize)> = Vec::new();
    let mut count = 0;
    for msg in &read_fit(bytes)?.messages {
        match msg.num {
            MesgNum::FILE_ID if mesgdef::FileId::from(msg).r#type != typedef::File::WORKOUT => {
                return Err("not a FIT workout".into())
            }
            MesgNum::WORKOUT => {
                if workout.replace(mesgdef::Workout::from(msg)).is_some() {
                    return Err("multiple workouts".into());
                }
            }
            MesgNum::WORKOUT_STEP => {
                let r = mesgdef::WorkoutStep::from(msg);
                let index = u32::from(r.message_index.0);
                if index != count || index > 0xfff {
                    return Err("invalid workout step index".into());
                }
                count += 1;
                let mut start = index;
                let mut depth = 0;
                let step = match r.duration_type {
                    Duration::DISTANCE if r.intensity != Intensity::REST => {
                        let mut css_offset = None;
                        let mut cues: Vec<&str> = Vec::new();
                        for part in r.notes.split("; ") {
                            if let Some(offset) = part
                                .strip_prefix("CSS ")
                                .and_then(|s| s.strip_suffix(" s/100m"))
                                .and_then(|s| s.parse().ok())
                            {
                                css_offset = Some(offset);
                            } else if !part.trim().is_empty() {
                                cues.push(part);
                            }
                        }
                        WorkoutStep::Distance {
                            meters: unscale(r.duration_value, 100)?,
                            target: css_offset.map(SwimTarget::CssOffsetSec),
                            notes: if cues.is_empty() {
                                None
                            } else {
                                Some(cues.join("; "))
                            },
                        }
                    }
                    Duration::TIME => {
                        let seconds = unscale(r.duration_value, 1000)?;
                        if r.intensity == Intensity::REST {
                            WorkoutStep::Rest { seconds }
                        } else {
                            let (power_watts, power_watts_high) = if r.target_type
                                == Target::POWER
                                && r.target_value == 0
                                && r.custom_target_value_low >= 1000
                                && r.custom_target_value_high >= r.custom_target_value_low
                            {
                                let low = u16::try_from(r.custom_target_value_low - 1000).ok();
                                let high = if r.custom_target_value_high
                                    == r.custom_target_value_low
                                {
                                    None
                                } else {
                                    u16::try_from(r.custom_target_value_high - 1000).ok()
                                };
                                (low, high)
                            } else {
                                (None, None)
                            };
                            WorkoutStep::Time {
                                seconds,
                                power_watts,
                                power_watts_high,
                                notes: if r.notes.is_empty() {
                                    None
                                } else {
                                    Some(r.notes.to_string())
                                },
                            }
                        }
                    }
                    Duration::REPEAT_UNTIL_STEPS_CMPLT => {
                        if r.target_value == 0 || r.target_value == u32::MAX {
                            return Err("invalid repeat count".into());
                        }
                        start = r.duration_value;
                        let pos = blocks
                            .binary_search_by_key(&start, |b| b.0)
                            .map_err(|_| "invalid repeat start index")?;
                        depth = 1 + blocks[pos..].iter().map(|b| b.2).max().unwrap_or_default();
                        if depth > 32 {
                            return Err("too many nested repeats".into());
                        }
                        WorkoutStep::Repeat {
                            count: r.target_value,
                            steps: blocks.drain(pos..).map(|b| b.1).collect(),
                        }
                    }
                    _ => return Err("unsupported workout duration".into()),
                };
                blocks.push((start, step, depth));
            }
            _ => {}
        }
    }
    let w = workout.ok_or("missing workout message")?;
    if count == 0 || u32::from(w.num_valid_steps) != count {
        return Err("workout step count mismatch".into());
    }
    let sport = match w.sport {
        typedef::Sport::SWIMMING => Sport::Swimming,
        typedef::Sport::CYCLING => Sport::Cycling,
        typedef::Sport::RUNNING => Sport::Running,
        _ => return Err("unsupported workout sport".into()),
    };
    let steps: Vec<_> = blocks.into_iter().map(|b| b.1).collect();
    Ok(DecodedWorkout {
        name: w.wkt_name.into(),
        sport,
        planned_distance_meters: distance_total(&steps, 0)?,
        steps: steps
            .into_iter()
            .map(|step| DecodedStep {
                rest_duration_sec: rest_seconds(&step),
                step,
            })
            .collect(),
    })
}
