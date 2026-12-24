//! FIT, GPX and TCX input share a 1 Hz grid based on their source clock.
mod heart_rate;
mod workout;
mod xml;
pub use workout::*;

use rustyfit::{
    profile::{mesgdef, typedef},
    proto::FIT,
    Decoder,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
pub struct TrackPoint {
    pub timestamp_offset_sec: Option<u32>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub altitude_m: Option<f64>,
    pub heart_rate_bpm: Option<f64>,
    pub power_watts: Option<f64>,
    pub cadence_rpm: Option<f64>,
    pub speed_mps: Option<f64>,
    pub temperature_c: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Summary {
    pub start_unix_sec: Option<i64>,
    pub duration_sec: Option<f64>,
    pub distance_m: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Leg {
    pub sport: Option<String>,
    #[serde(flatten)]
    pub summary: Summary,
}

#[derive(Debug, Default, Serialize)]
pub struct ParsedActivity {
    pub sha256: String,
    pub sport: Option<String>,
    pub session: Summary,
    pub legs: Vec<Leg>,
    pub laps: Vec<Summary>,
    pub points: Vec<TrackPoint>,
    /// Original samples without a timestamp cannot be placed on the 1 Hz grid.
    pub untimed_points: Vec<TrackPoint>,
}

#[derive(Default)]
struct ActivityBuilder {
    legs: Vec<Leg>,
    laps: Vec<Summary>,
    records: Vec<(i64, TrackPoint)>,
    untimed_points: Vec<TrackPoint>,
    fit_clock: FitClock,
}

#[derive(Default)]
enum FitClock {
    #[default]
    Unknown,
    Utc,
    Relative {
        session_start: Option<i64>,
    },
}

impl FitClock {
    fn seconds(&mut self, value: typedef::DateTime) -> Result<Option<i64>, String> {
        if value.0 == u32::MAX {
            return Ok(None);
        }
        let relative = value.0 < typedef::DateTime::MIN.0;
        match (self, relative) {
            (clock @ Self::Unknown, true) => {
                *clock = Self::Relative {
                    session_start: None,
                }
            }
            (clock @ Self::Unknown, false) => *clock = Self::Utc,
            (Self::Utc, true) | (Self::Relative { .. }, false) => {
                return Err("mixed relative and UTC timestamps in FIT activity".into());
            }
            _ => {}
        }
        Ok(if relative {
            Some(i64::from(value.0))
        } else {
            value.unix_timestamp()
        })
    }
}

fn combined(parts: &[Summary]) -> Summary {
    if parts.is_empty() {
        return Summary::default();
    }
    Summary {
        start_unix_sec: parts.iter().filter_map(|s| s.start_unix_sec).min(),
        duration_sec: parts.iter().map(|s| s.duration_sec).sum(),
        distance_m: parts.iter().map(|s| s.distance_m).sum(),
    }
}

impl ActivityBuilder {
    fn record(&mut self, time: Option<i64>, point: TrackPoint) {
        match time {
            Some(t) => self.records.push((t, point)),
            None => self.untimed_points.push(point),
        }
    }

    fn finish(mut self, bytes: &[u8]) -> Result<ParsedActivity, String> {
        if self.records.is_empty()
            && self.untimed_points.is_empty()
            && self.legs.is_empty()
            && self.laps.is_empty()
        {
            return Err("no activity data".into());
        }
        let mut previous = None;
        for leg in &mut self.legs {
            if leg.sport.as_deref() == Some("Transition") {
                leg.sport = match previous {
                    Some("Swim") => Some("T1".into()),
                    Some("Bike") => Some("T2".into()),
                    _ => Some("Transition".into()),
                };
            }
            previous = leg.sport.as_deref();
        }
        let sport = self.legs.iter().find_map(|l| l.sport.clone());
        let sport = if self
            .legs
            .iter()
            .any(|l| l.sport.is_some() && sport.is_some() && l.sport != sport)
        {
            Some("Multisport".into())
        } else {
            sport
        };
        let mut session = combined(
            &self
                .legs
                .iter()
                .map(|l| l.summary.clone())
                .collect::<Vec<_>>(),
        );
        self.records.sort_by_key(|(t, _)| *t);
        let mut points = Vec::new();
        if let (Some((first, _)), Some((last, _))) = (self.records.first(), self.records.last()) {
            let session_start = match self.fit_clock {
                FitClock::Relative { session_start } => session_start,
                _ => session.start_unix_sec,
            };
            let start = session_start.unwrap_or(*first).min(*first);
            // A corrupt timestamp must not turn a tiny upload into years of allocated samples.
            let span = last
                .checked_sub(start)
                .filter(|s| (0..=604800).contains(s))
                .ok_or("1 Hz activity exceeds seven days")? as u32;
            if !matches!(self.fit_clock, FitClock::Relative { .. }) {
                session.start_unix_sec = Some(start);
            }
            if self.legs.is_empty() && span > 0 {
                session.duration_sec.get_or_insert(f64::from(span));
            }
            points = (0..=span)
                .map(|timestamp_offset_sec| TrackPoint {
                    timestamp_offset_sec: Some(timestamp_offset_sec),
                    ..Default::default()
                })
                .collect();
            for (time, p) in self.records {
                let slot = &mut points[(time - start) as usize];
                // Sensors from separate records can share the same second.
                macro_rules! merge { ($($field:ident),+) => {$(
                    if p.$field.is_some() { slot.$field = p.$field; }
                )+}; }
                merge!(
                    lat,
                    lon,
                    altitude_m,
                    heart_rate_bpm,
                    power_watts,
                    cadence_rpm,
                    speed_mps,
                    temperature_c
                );
            }
        }
        Ok(ParsedActivity {
            sha256: format!("{:x}", Sha256::digest(bytes)),
            sport,
            session,
            legs: self.legs,
            laps: self.laps,
            points,
            untimed_points: self.untimed_points,
        })
    }
}

fn read_fit(bytes: &[u8]) -> Result<FIT, String> {
    let mut input = bytes;
    let fit = read_sequence(&mut input)?;
    if !input.is_empty() {
        return Err("unexpected data after FIT sequence".into());
    }
    Ok(fit)
}

fn read_sequence(input: &mut &[u8]) -> Result<FIT, String> {
    Decoder::builder()
        .checksum(true)
        .build()
        .decode(input)
        .map_err(|e| format!("invalid FIT: {e}"))?
        .ok_or_else(|| "empty FIT".into())
}

fn sport_name(sport: &str) -> String {
    match sport.trim().to_ascii_lowercase().as_str() {
        "swimming" | "swim" => "Swim",
        "biking" | "cycling" | "bike" => "Bike",
        "running" | "run" => "Run",
        "transition" => "Transition",
        other => return other.to_owned(),
    }
    .into()
}

fn fit_activity(bytes: &[u8]) -> Result<ActivityBuilder, String> {
    use typedef::MesgNum;
    let mut activity = ActivityBuilder::default();
    let mut remaining = bytes;
    let primary = read_sequence(&mut remaining)?;
    for msg in &primary.messages {
        match msg.num {
            MesgNum::FILE_ID if mesgdef::FileId::from(msg).r#type != typedef::File::ACTIVITY => {
                return Err("not a FIT activity".into())
            }
            MesgNum::SESSION => {
                let s = mesgdef::Session::from(msg);
                let seconds = activity.fit_clock.seconds(s.start_time)?;
                let start_unix_sec = match &mut activity.fit_clock {
                    FitClock::Relative { session_start } => {
                        *session_start = session_start.iter().copied().chain(seconds).min();
                        None
                    }
                    _ => seconds,
                };
                let sport = match s.sub_sport {
                    typedef::SubSport::SWIM_TO_BIKE_TRANSITION => Some("T1".into()),
                    typedef::SubSport::BIKE_TO_RUN_TRANSITION => Some("T2".into()),
                    _ => (s.sport.0 != u8::MAX).then(|| sport_name(&s.sport.to_string())),
                };
                activity.legs.push(Leg {
                    sport,
                    summary: Summary {
                        start_unix_sec,
                        duration_sec: s.total_elapsed_time_scaled(),
                        distance_m: s.total_distance_scaled(),
                    },
                });
            }
            MesgNum::LAP => {
                let l = mesgdef::Lap::from(msg);
                let seconds = activity.fit_clock.seconds(l.start_time)?;
                let start_unix_sec = match activity.fit_clock {
                    FitClock::Relative { .. } => None,
                    _ => seconds,
                };
                activity.laps.push(Summary {
                    start_unix_sec,
                    duration_sec: l.total_elapsed_time_scaled(),
                    distance_m: l.total_distance_scaled(),
                });
            }
            MesgNum::RECORD => {
                let r = mesgdef::Record::from(msg);
                let seconds = activity.fit_clock.seconds(r.timestamp)?;
                activity.record(
                    seconds,
                    TrackPoint {
                        lat: r.position_lat_degrees(),
                        lon: r.position_long_degrees(),
                        speed_mps: r.enhanced_speed_scaled().or_else(|| r.speed_scaled()),
                        altitude_m: r.enhanced_altitude_scaled().or_else(|| r.altitude_scaled()),
                        heart_rate_bpm: (r.heart_rate != u8::MAX).then_some(r.heart_rate.into()),
                        power_watts: (r.power != u16::MAX).then_some(r.power.into()),
                        cadence_rpm: (r.cadence != u8::MAX).then_some(r.cadence.into()),
                        temperature_c: (r.temperature != i8::MAX).then_some(r.temperature.into()),
                        ..Default::default()
                    },
                );
            }
            _ => {}
        }
    }
    let mut heart_rates = heart_rate::RecordedRates::new(&activity);
    heart_rates.read(&primary);
    while !remaining.is_empty() {
        let companion = read_sequence(&mut remaining)?;
        if companion.messages.is_empty() || companion.messages.iter().any(|m| m.num != MesgNum::HR)
        {
            return Err("expected a heart-rate companion after FIT activity".into());
        }
        heart_rates.read(&companion);
    }
    heart_rates.fill(&mut activity);
    Ok(activity)
}

/// Decode the supplied file bytes by extension, verifying FIT CRC and hashing the original bytes.
/// Seconds with no record are empty. FIT activities on a relative clock keep their sample offsets
/// and have no Unix start time. Chained HR-only FIT frames fill missing heart-rate samples
/// within the activity recording. Malformed files and unrepresentable timelines return an error.
pub fn decode_activity_bytes(bytes: &[u8], format: &str) -> Result<ParsedActivity, String> {
    let format = format.trim_start_matches('.').to_ascii_lowercase();
    let activity = match format.as_str() {
        "fit" => fit_activity(bytes)?,
        "gpx" | "tcx" => xml::decode(bytes, &format)?,
        _ => return Err("expected fit, gpx or tcx".into()),
    };
    activity.finish(bytes)
}
