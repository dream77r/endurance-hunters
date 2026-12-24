//! Align HR-sensor event ticks to the activity clock using the FIT HR anchor.
use super::{ActivityBuilder, FitClock, TrackPoint};
use rustyfit::{
    profile::{mesgdef, typedef},
    proto::FIT,
};
use std::collections::BTreeMap;

pub(super) struct RecordedRates {
    bounds: Option<(i64, i64)>,
    relative: bool,
    by_second: BTreeMap<i64, f64>,
}

impl RecordedRates {
    pub(super) fn new(activity: &ActivityBuilder) -> Self {
        let times = activity.records.iter().map(|(t, _)| *t);
        Self {
            bounds: times.clone().min().zip(times.max()),
            relative: matches!(activity.fit_clock, FitClock::Relative { .. }),
            by_second: BTreeMap::new(),
        }
    }

    pub(super) fn read(&mut self, frame: &FIT) {
        let Some((start, end)) = self.bounds else {
            return;
        };
        // The sensor has a separate 1024 Hz counter. Each file starts a new clock.
        let mut offset = None;
        let mut last_tick: Option<i64> = None;
        for msg in frame
            .messages
            .iter()
            .filter(|m| m.num == typedef::MesgNum::HR)
        {
            let hr = mesgdef::Hr::from(msg);
            if hr.timestamp.0 != u32::MAX {
                offset = None;
                last_tick = None;
                // A single explicit sample associates one unambiguous event with wall time.
                if hr.event_timestamp.len() == 1
                    && hr.event_timestamp[0] != u32::MAX
                    && (hr.timestamp.0 < typedef::DateTime::MIN.0) == self.relative
                {
                    let second = if self.relative {
                        Some(i64::from(hr.timestamp.0))
                    } else {
                        hr.timestamp.unix_timestamp()
                    };
                    let fraction = if hr.fractional_timestamp != u16::MAX {
                        i64::from(hr.fractional_timestamp)
                    } else if hr.time256 != u8::MAX {
                        i64::from(hr.time256) * 128
                    } else {
                        0
                    };
                    offset = second
                        .map(|s| s * 32768 + fraction - i64::from(hr.event_timestamp[0]) * 32);
                    last_tick = Some(i64::from(hr.event_timestamp[0]));
                }
            }
            let Some(origin) = offset else { continue };
            for (index, bpm) in hr.filtered_bpm.iter().copied().enumerate() {
                let tick = if !hr.event_timestamp_12.is_empty() {
                    // Packed little-endian 12-bit events use the previous counter's high bits.
                    let bit = index * 12;
                    let bytes = &hr.event_timestamp_12;
                    let (Some(&low), Some(&high), Some(previous)) =
                        (bytes.get(bit / 8), bytes.get(bit / 8 + 1), last_tick)
                    else {
                        break;
                    };
                    let raw = i64::from((u16::from_le_bytes([low, high]) >> (bit % 8)) & 0xfff);
                    previous + (raw - previous).rem_euclid(4096)
                } else {
                    let Some(&raw) = hr.event_timestamp.get(index) else {
                        break;
                    };
                    if raw == u32::MAX {
                        continue;
                    }
                    i64::from(raw)
                };
                last_tick = Some(tick);
                let second = (origin + tick * 32).div_euclid(32768);
                if bpm != u8::MAX && (start..=end).contains(&second) {
                    self.by_second.insert(second, f64::from(bpm));
                }
            }
        }
    }

    pub(super) fn fill(self, activity: &mut ActivityBuilder) {
        if self.by_second.is_empty() {
            return;
        }
        // finish() merges records in stable chronological order. Prefer native record HR.
        let mut records: Vec<_> = self
            .by_second
            .into_iter()
            .map(|(t, bpm)| {
                (
                    t,
                    TrackPoint {
                        heart_rate_bpm: Some(bpm),
                        ..Default::default()
                    },
                )
            })
            .collect();
        records.append(&mut activity.records);
        activity.records = records;
    }
}
