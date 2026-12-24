//! Synthetic FIT activity fixtures shared with the Python ingestion tests.
//!
//! The tests check the committed bytes against the deterministic `rustyfit`
//! encoder and verify the decoded contract.

use embedded_io_adapters::std::FromStd;
use rustyfit::{
    profile::{mesgdef, typedef},
    proto::FIT,
    Decoder, Encoder,
};
use std::io::Cursor;

const RUN: &[u8] = include_bytes!("../../../apps/api/tests/fixtures/run_utc.fit");
const TRIATHLON: &[u8] = include_bytes!("../../../apps/api/tests/fixtures/triathlon_utc.fit");
const RELATIVE_RUN: &[u8] = include_bytes!("../../../apps/api/tests/fixtures/run_relative.fit");

/// 2026-11-10T07:00:00Z
const RUN_START: i64 = 1_794_294_000;
/// 2026-11-12T08:00:00Z
const TRIATHLON_START: i64 = 1_794_470_400;

struct Leg {
    sport: typedef::Sport,
    sub_sport: typedef::SubSport,
    seconds: u32,
    meters: u32,
    power: Option<u16>,
}

fn utc(seconds: i64) -> typedef::DateTime {
    typedef::DateTime::from_unix_timestamp(seconds)
}

fn file_id(created: i64, serial: u32) -> mesgdef::FileId {
    let mut id = mesgdef::FileId::new();
    id.r#type = typedef::File::ACTIVITY;
    id.manufacturer = typedef::Manufacturer::DEVELOPMENT;
    id.serial_number = serial;
    id.time_created = utc(created);
    id
}

fn session(index: u16, leg: &Leg, start: typedef::DateTime) -> mesgdef::Session {
    let mut s = mesgdef::Session::new();
    s.message_index = typedef::MessageIndex(index);
    s.sport = leg.sport;
    s.sub_sport = leg.sub_sport;
    s.start_time = start;
    s.total_elapsed_time = leg.seconds * 1_000;
    s.total_timer_time = leg.seconds * 1_000;
    s.total_distance = leg.meters * 100;
    s
}

fn record(
    at: typedef::DateTime,
    heart_rate: u8,
    speed_mps: f64,
    power: Option<u16>,
) -> mesgdef::Record {
    let mut r = mesgdef::Record::new();
    r.timestamp = at;
    r.heart_rate = heart_rate;
    r.speed = (speed_mps * 1_000.0).round() as u16;
    if let Some(watts) = power {
        r.power = watts;
    }
    r
}

fn encode(id: mesgdef::FileId, legs: &[Leg], start: typedef::DateTime, relative: bool) -> Vec<u8> {
    let mut messages = vec![rustyfit::proto::Message::from(id)];
    let mut offset = 0u32;
    for (index, leg) in legs.iter().enumerate() {
        let leg_start = if relative {
            typedef::DateTime(offset)
        } else {
            typedef::DateTime(start.0 + offset)
        };
        messages.push(session(index as u16, leg, leg_start).into());
        for second in 0..leg.seconds {
            let at = if relative {
                typedef::DateTime(offset + second)
            } else {
                typedef::DateTime(start.0 + offset + second)
            };
            let heart_rate = 130 + (second % 12) as u8;
            let speed = if leg.meters == 0 { 0.5 } else { 4.0 };
            messages.push(record(at, heart_rate, speed, leg.power).into());
        }
        offset += leg.seconds;
    }
    let mut fit = FIT {
        messages,
        ..Default::default()
    };
    let mut bytes = Vec::new();
    Encoder::new()
        .encode(FromStd::new(Cursor::new(&mut bytes)), &mut fit)
        .expect("encode FIT activity");
    bytes
}

fn run_activity() -> Vec<u8> {
    let legs = [Leg {
        sport: typedef::Sport::RUNNING,
        sub_sport: typedef::SubSport::GENERIC,
        seconds: 300,
        meters: 1_500,
        power: None,
    }];
    encode(file_id(RUN_START - 60, 7_001), &legs, utc(RUN_START), false)
}

fn triathlon_activity() -> Vec<u8> {
    let legs = [
        Leg {
            sport: typedef::Sport::SWIMMING,
            sub_sport: typedef::SubSport::GENERIC,
            seconds: 60,
            meters: 400,
            power: None,
        },
        Leg {
            sport: typedef::Sport::SWIMMING,
            sub_sport: typedef::SubSport::SWIM_TO_BIKE_TRANSITION,
            seconds: 60,
            meters: 0,
            power: None,
        },
        Leg {
            sport: typedef::Sport::CYCLING,
            sub_sport: typedef::SubSport::GENERIC,
            seconds: 60,
            meters: 8_000,
            power: Some(210),
        },
        Leg {
            sport: typedef::Sport::CYCLING,
            sub_sport: typedef::SubSport::BIKE_TO_RUN_TRANSITION,
            seconds: 60,
            meters: 0,
            power: None,
        },
        Leg {
            sport: typedef::Sport::RUNNING,
            sub_sport: typedef::SubSport::GENERIC,
            seconds: 60,
            meters: 2_000,
            power: Some(260),
        },
    ];
    encode(
        file_id(TRIATHLON_START - 60, 7_002),
        &legs,
        utc(TRIATHLON_START),
        false,
    )
}

fn relative_activity() -> Vec<u8> {
    let legs = [Leg {
        sport: typedef::Sport::RUNNING,
        sub_sport: typedef::SubSport::GENERIC,
        seconds: 300,
        meters: 1_500,
        power: None,
    }];
    encode(file_id(0, 7_003), &legs, typedef::DateTime(0), true)
}

fn parsed(bytes: &[u8]) -> endurance_core::fit_codec::ParsedActivity {
    endurance_core::fit_codec::decode_activity_bytes(bytes, "fit").expect("decode fixture")
}

#[test]
fn committed_run_fixture_decodes_with_utc_start() {
    let activity = parsed(RUN);
    assert_eq!(activity.sport.as_deref(), Some("Run"));
    assert_eq!(activity.session.start_unix_sec, Some(RUN_START));
    assert_eq!(activity.session.duration_sec, Some(300.));
    assert_eq!(activity.session.distance_m, Some(1_500.));
    assert_eq!(activity.points.len(), 300);
    assert_eq!(activity.points[0].timestamp_offset_sec, Some(0));
    assert_eq!(activity.points[0].power_watts, None);
    assert!(activity.points[0].heart_rate_bpm.is_some());
}

#[test]
fn committed_triathlon_fixture_keeps_five_ordered_legs() {
    let activity = parsed(TRIATHLON);
    let sports: Vec<_> = activity.legs.iter().map(|l| l.sport.clone()).collect();
    assert_eq!(
        sports,
        [
            Some("Swim".to_owned()),
            Some("T1".to_owned()),
            Some("Bike".to_owned()),
            Some("T2".to_owned()),
            Some("Run".to_owned()),
        ]
    );
    assert_eq!(activity.sport.as_deref(), Some("Multisport"));
    assert_eq!(activity.session.duration_sec, Some(300.));
    assert_eq!(activity.session.distance_m, Some(10_400.));
    assert_eq!(activity.legs[2].summary.distance_m, Some(8_000.));
}

#[test]
fn committed_relative_fixture_has_no_invented_utc_start() {
    let activity = parsed(RELATIVE_RUN);
    assert_eq!(activity.session.start_unix_sec, None);
    assert_eq!(activity.legs[0].summary.start_unix_sec, None);
    assert_eq!(activity.session.duration_sec, Some(300.));
    assert_eq!(activity.points.len(), 300);
    assert_eq!(activity.points[299].timestamp_offset_sec, Some(299));
}

#[test]
fn fixtures_are_genuine_fit_files() {
    for (bytes, encoded) in [
        (RUN, run_activity()),
        (TRIATHLON, triathlon_activity()),
        (RELATIVE_RUN, relative_activity()),
    ] {
        assert_eq!(&bytes[8..12], b".FIT");
        assert_eq!(bytes, encoded.as_slice());
        let fit = Decoder::new().decode(bytes).unwrap().unwrap();
        assert!(!fit.messages.is_empty());
    }
}
