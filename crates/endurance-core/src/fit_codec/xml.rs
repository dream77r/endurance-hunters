use super::{combined, sport_name, ActivityBuilder, Leg, Summary, TrackPoint};
use crate::privacy::haversine_m;
use chrono::DateTime;
use quick_xml::{
    events::{BytesPI, Event},
    Reader,
};
use serde::Deserialize;

fn utc(s: &str) -> Result<i64, String> {
    DateTime::parse_from_rfc3339(s.trim())
        .map(|t| t.timestamp())
        .map_err(|e| format!("invalid track time: {e}"))
}

#[derive(Deserialize)]
struct Gpx {
    #[serde(default)]
    trk: Vec<GpxTrack>,
}
#[derive(Deserialize)]
struct GpxTrack {
    r#type: Option<String>,
    #[serde(default)]
    trkseg: Vec<GpxSegment>,
}
#[derive(Deserialize)]
struct GpxSegment {
    #[serde(default)]
    trkpt: Vec<GpxPoint>,
}
#[derive(Deserialize)]
struct GpxPoint {
    #[serde(rename = "@lat")]
    lat: f64,
    #[serde(rename = "@lon")]
    lon: f64,
    time: Option<String>,
    ele: Option<f64>,
    speed: Option<f64>,
    extensions: Option<Extensions>,
}
#[derive(Default, Deserialize)]
struct Extensions {
    #[serde(rename = "TrackPointExtension", alias = "TPX", default)]
    sensors: Sensors,
    #[serde(alias = "PowerInWatts", alias = "Watts")]
    power: Option<f64>,
}
#[derive(Default, Deserialize)]
struct Sensors {
    hr: Option<f64>,
    #[serde(alias = "RunCadence")]
    cad: Option<f64>,
    atemp: Option<f64>,
    #[serde(alias = "Speed")]
    speed: Option<f64>,
    #[serde(alias = "Watts")]
    power: Option<f64>,
}

fn gpx(data: Gpx) -> Result<ActivityBuilder, String> {
    let mut a = ActivityBuilder::default();
    for trk in data.trk {
        let first = a.records.len();
        let first_untimed = a.untimed_points.len();
        let mut distance = None;
        for seg in trk.trkseg {
            let mut previous = None;
            for p in seg.trkpt {
                if !(-90.0..=90.).contains(&p.lat) || !(-180.0..=180.).contains(&p.lon) {
                    return Err("invalid GPX coordinates".into());
                }
                if let Some((lat, lon)) = previous {
                    *distance.get_or_insert(0.) += haversine_m(lat, lon, p.lat, p.lon);
                }
                previous = Some((p.lat, p.lon));
                let ext = p.extensions.unwrap_or_default();
                a.record(
                    p.time.as_deref().map(utc).transpose()?,
                    TrackPoint {
                        lat: Some(p.lat),
                        lon: Some(p.lon),
                        altitude_m: p.ele,
                        speed_mps: p.speed.or(ext.sensors.speed),
                        temperature_c: ext.sensors.atemp,
                        heart_rate_bpm: ext.sensors.hr,
                        cadence_rpm: ext.sensors.cad,
                        power_watts: ext.power.or(ext.sensors.power),
                        ..Default::default()
                    },
                );
            }
        }
        let records = &a.records[first..];
        let all_timed = a.untimed_points.len() == first_untimed;
        if !records.is_empty() || !all_timed {
            let start = records.iter().map(|r| r.0).min();
            let end = records.iter().map(|r| r.0).max();
            a.legs.push(Leg {
                sport: trk.r#type.as_deref().map(sport_name),
                summary: Summary {
                    start_unix_sec: start,
                    duration_sec: start
                        .zip(end)
                        .filter(|_| all_timed && records.len() > 1)
                        .map(|(a, b)| (b - a) as f64),
                    distance_m: distance,
                },
            });
        }
    }
    Ok(a)
}

#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Tcx {
    activities: Activities,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Activities {
    #[serde(default)]
    activity: Vec<Activity>,
    #[serde(default)]
    multi_sport_session: Vec<MultiSport>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct MultiSport {
    first_sport: SportPart,
    #[serde(default)]
    next_sport: Vec<SportPart>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct SportPart {
    transition: Option<Lap>,
    activity: Activity,
}
#[derive(Deserialize)]
struct Activity {
    #[serde(rename = "@Sport")]
    sport: Option<String>,
    #[serde(rename = "Lap", default)]
    laps: Vec<Lap>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Lap {
    #[serde(rename = "@StartTime")]
    start: Option<String>,
    total_time_seconds: Option<f64>,
    distance_meters: Option<f64>,
    #[serde(default)]
    track: Vec<Track>,
}
#[derive(Deserialize)]
struct Track {
    #[serde(rename = "Trackpoint", default)]
    points: Vec<TcxPoint>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct TcxPoint {
    time: String,
    position: Option<Position>,
    altitude_meters: Option<f64>,
    heart_rate_bpm: Option<HeartRate>,
    cadence: Option<f64>,
    extensions: Option<Extensions>,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Position {
    latitude_degrees: Option<f64>,
    longitude_degrees: Option<f64>,
}
#[derive(Deserialize)]
struct HeartRate {
    #[serde(rename = "Value")]
    value: Option<f64>,
}

fn add_laps(a: &mut ActivityBuilder, laps: Vec<Lap>, sport: Option<String>) -> Result<(), String> {
    let first = a.laps.len();
    for lap in laps {
        let first_record = a.records.len();
        for p in lap.track.into_iter().flat_map(|track| track.points) {
            let ext = p.extensions.unwrap_or_default();
            let (lat, lon) = p
                .position
                .map(|p| (p.latitude_degrees, p.longitude_degrees))
                .unwrap_or_default();
            a.records.push((
                utc(&p.time)?,
                TrackPoint {
                    lat,
                    lon,
                    altitude_m: p.altitude_meters,
                    heart_rate_bpm: p.heart_rate_bpm.and_then(|h| h.value),
                    cadence_rpm: p.cadence.or(ext.sensors.cad),
                    speed_mps: ext.sensors.speed,
                    temperature_c: ext.sensors.atemp,
                    power_watts: ext.sensors.power.or(ext.power),
                    ..Default::default()
                },
            ));
        }
        let records = &a.records[first_record..];
        let start = lap
            .start
            .as_deref()
            .map(utc)
            .transpose()?
            .or_else(|| records.first().map(|r| r.0));
        a.laps.push(Summary {
            start_unix_sec: start,
            distance_m: lap.distance_meters,
            duration_sec: lap
                .total_time_seconds
                .or_else(|| Some((records.last()?.0 - start?) as f64)),
        });
    }
    a.legs.push(Leg {
        sport,
        summary: combined(&a.laps[first..]),
    });
    Ok(())
}

fn tcx(data: Tcx) -> Result<ActivityBuilder, String> {
    let mut a = ActivityBuilder::default();
    for act in data.activities.activity {
        add_laps(&mut a, act.laps, act.sport.as_deref().map(sport_name))?;
    }
    for mut multi in data.activities.multi_sport_session {
        // TCX v2 has no swimming sport. Infer it only from this session's triathlon sequence.
        if let [bike, run] = multi.next_sport.as_slice() {
            if multi.first_sport.activity.sport.as_deref() == Some("Other")
                && bike.activity.sport.as_deref() == Some("Biking")
                && run.activity.sport.as_deref() == Some("Running")
            {
                multi.first_sport.activity.sport = Some("Swim".into());
            }
        }
        for part in std::iter::once(multi.first_sport).chain(multi.next_sport) {
            if let Some(lap) = part.transition {
                add_laps(&mut a, vec![lap], Some("Transition".into()))?;
            }
            add_laps(
                &mut a,
                part.activity.laps,
                part.activity.sport.as_deref().map(sport_name),
            )?;
        }
    }
    Ok(a)
}

// XML Namespaces 1.0 requires an NCName for processing instruction targets.
fn is_ncname_start(c: char) -> bool {
    matches!(
        c, '_' | 'A'..='Z' | 'a'..='z' | '\u{C0}'..='\u{D6}' | '\u{D8}'..='\u{F6}'
            | '\u{F8}'..='\u{2FF}' | '\u{370}'..='\u{37D}' | '\u{37F}'..='\u{1FFF}'
            | '\u{200C}'..='\u{200D}' | '\u{2070}'..='\u{218F}' | '\u{2C00}'..='\u{2FEF}'
            | '\u{3001}'..='\u{D7FF}' | '\u{F900}'..='\u{FDCF}' | '\u{FDF0}'..='\u{FFFD}'
            | '\u{10000}'..='\u{EFFFF}'
    )
}

fn valid_xml_chars(bytes: &[u8]) -> bool {
    std::str::from_utf8(bytes).is_ok_and(|text| {
        text.chars().all(|c| {
            matches!(c, '\t' | '\n' | '\r' | '\u{20}'..='\u{D7FF}' | '\u{E000}'..='\u{FFFD}' | '\u{10000}'..='\u{10FFFF}')
        })
    })
}

fn valid_processing_instruction(pi: &BytesPI<'_>) -> bool {
    let Ok(target) = std::str::from_utf8(pi.target()) else {
        return false;
    };
    let mut chars = target.chars();
    !target.eq_ignore_ascii_case("xml")
        && chars.next().is_some_and(is_ncname_start)
        && chars.all(|c| {
            is_ncname_start(c)
                || matches!(c, '-' | '.' | '0'..='9' | '\u{B7}' | '\u{300}'..='\u{36F}' | '\u{203F}'..='\u{2040}')
        })
        && valid_xml_chars(pi.content())
}

pub(super) fn decode(bytes: &[u8], format: &str) -> Result<ActivityBuilder, String> {
    let root = if format == "gpx" {
        b"gpx".as_slice()
    } else {
        b"TrainingCenterDatabase"
    };
    let mut reader = Reader::from_reader(bytes);
    reader.config_mut().check_comments = true;
    let start = loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Start(e) if e.local_name().as_ref() == root => break e,
            Event::Decl(_) | Event::Comment(_) | Event::PI(_) => {}
            Event::Text(t) if t.as_ref().iter().all(u8::is_ascii_whitespace) => {}
            _ => return Err(format!("invalid {format} root")),
        }
    };
    // Serde reads the first element. Check the epilog separately for a second root or text.
    reader
        .read_to_end(start.name())
        .map_err(|e| e.to_string())?;
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            Event::Eof => break,
            Event::Comment(t) if valid_xml_chars(t.as_ref()) => {}
            Event::PI(pi) if valid_processing_instruction(&pi) => {}
            Event::Text(t)
                if t.as_ref()
                    .iter()
                    .all(|b| matches!(b, b' ' | b'\t' | b'\r' | b'\n')) => {}
            _ => return Err(format!("unexpected content after {format} root")),
        }
    }
    if format == "gpx" {
        gpx(quick_xml::de::from_reader(bytes).map_err(|e| e.to_string())?)
    } else {
        tcx(quick_xml::de::from_reader(bytes).map_err(|e| e.to_string())?)
    }
}
