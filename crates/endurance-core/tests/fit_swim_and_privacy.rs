use endurance_core::fit_codec::*;
use endurance_core::privacy::*;

#[test]
fn swim_workout_8x100_rest_does_not_inflate_total_distance() {
    let steps = [WorkoutStep::repeat(
        8,
        vec![
            WorkoutStep::swim_distance(100, SwimTarget::CssOffsetSec(0)),
            WorkoutStep::rest_duration_sec(20),
        ],
    )];
    let bytes = encode_fit_workout("Swim CSS 8x100", Sport::Swimming, &steps).unwrap();
    assert_eq!(&bytes[8..12], b".FIT");
    let decoded = decode_fit_workout(&bytes).unwrap();
    assert_eq!(decoded.planned_distance_meters, Some(800));
    assert_eq!(decoded.steps[0].rest_duration_sec, Some(20));
    assert_eq!(decoded.steps[0].step, steps[0]);
}

#[test]
fn clip_privacy_zones_removes_home_start_and_finish_points() {
    let zones = [
        PrivacyZone {
            lat: 55.7,
            lon: 37.6,
            radius_m: 300.0,
        },
        PrivacyZone {
            lat: 55.72,
            lon: 37.6,
            radius_m: 100.0,
        },
    ];
    let points: Vec<_> = [55.7, 55.71, 55.7, 55.72, 55.71, 55.7]
        .iter()
        .enumerate()
        .map(|(i, &lat)| TrackPoint {
            lat: Some(lat),
            lon: Some(37.6),
            timestamp_offset_sec: Some(i as u32),
            ..Default::default()
        })
        .collect();
    assert_eq!(
        clip_track_points(&points, &zones),
        [points[1].clone(), points[4].clone()]
    );
    assert!((haversine_m(0., 0., 0., 1.) - 111195.).abs() < 2.);
}
use embedded_io_adapters::std::FromStd;
use rustyfit::{
    profile::{mesgdef, typedef},
    proto::FIT,
    Decoder, Encoder,
};
use std::io::Cursor;

#[test]
fn generated_workouts_have_distinct_reproducible_file_ids() {
    let file_id = |meters| {
        let steps = [WorkoutStep::Distance {
            meters,
            target: None,
            notes: None,
        }];
        let bytes = encode_fit_workout("Pool", Sport::Swimming, &steps).unwrap();
        let fit = Decoder::new().decode(bytes.as_slice()).unwrap().unwrap();
        assert_eq!(fit.messages[0].num, typedef::MesgNum::FILE_ID);
        let id = mesgdef::FileId::from(&fit.messages[0]);
        assert!(id.time_created.unix_timestamp().is_some());
        (id.time_created, id.serial_number)
    };
    assert_eq!(file_id(100), file_id(100));
    assert_ne!(file_id(100), file_id(200));
}

#[test]
fn workout_preserves_supplied_utc_creation_time() {
    let steps = [WorkoutStep::Time {
        seconds: 60,
        power_watts: None,
        power_watts_high: None,
        notes: None,
    }];
    let encode = |timestamp| encode_fit_workout_at("Run", Sport::Running, &steps, Some(timestamp));
    let bytes = encode(1_700_000_000).unwrap();
    let fit = Decoder::new().decode(bytes.as_slice()).unwrap().unwrap();
    let id = mesgdef::FileId::from(&fit.messages[0]);
    assert_eq!(id.time_created.unix_timestamp(), Some(1_700_000_000));
    // Dates which would encode as relative, or as the invalid FIT sentinel, cannot round-trip.
    for seconds in [0, 631_065_601, 631_065_600 + i64::from(u32::MAX)] {
        assert!(encode(seconds).is_err());
    }
}

#[test]
fn fit_profile_units_intensity_and_repeat_reference() {
    let steps = [
        WorkoutStep::Time {
            seconds: 60,
            power_watts: None,
            power_watts_high: None,
            notes: None,
        },
        WorkoutStep::repeat(
            8,
            vec![
                WorkoutStep::swim_distance(100, SwimTarget::CssOffsetSec(-2)),
                WorkoutStep::rest_duration_sec(20),
            ],
        ),
    ];
    let bytes = encode_fit_workout("Pool", Sport::Swimming, &steps).unwrap();
    let fit = Decoder::new().decode(bytes.as_slice()).unwrap().unwrap();
    let raw: Vec<_> = fit
        .messages
        .iter()
        .filter(|m| m.num == typedef::MesgNum::WORKOUT_STEP)
        .map(mesgdef::WorkoutStep::from)
        .collect();
    assert_eq!(
        (raw[1].duration_type, raw[1].duration_value),
        (typedef::WktStepDuration::DISTANCE, 10000)
    );
    assert_eq!(
        (
            raw[2].duration_type,
            raw[2].duration_value,
            raw[2].intensity
        ),
        (
            typedef::WktStepDuration::TIME,
            20000,
            typedef::Intensity::REST
        )
    );
    assert_eq!(
        (
            raw[3].duration_type,
            raw[3].duration_value,
            raw[3].target_value
        ),
        (typedef::WktStepDuration::REPEAT_UNTIL_STEPS_CMPLT, 1, 8)
    );
    assert!(decode_activity_bytes(&bytes, "fit").is_err());
    let mut damaged = bytes;
    *damaged.last_mut().unwrap() ^= 1;
    assert!(decode_fit_workout(&damaged).is_err());
}

#[test]
fn fit_triathlon_sessions_records_and_lap() {
    let mut fit = FIT::default();
    let mut id = mesgdef::FileId::new();
    id.r#type = typedef::File::ACTIVITY;
    fit.messages.push(id.into());
    let start = typedef::DateTime::from_unix_timestamp(1_700_000_000);
    for (i, sport) in [
        typedef::Sport::SWIMMING,
        typedef::Sport::TRANSITION,
        typedef::Sport::CYCLING,
        typedef::Sport::TRANSITION,
        typedef::Sport::RUNNING,
    ]
    .into_iter()
    .enumerate()
    {
        let mut session = mesgdef::Session::new();
        session.start_time = typedef::DateTime(start.0 + 5 * i as u32);
        session.sport = sport;
        session
            .set_total_elapsed_time_scaled(5.)
            .set_total_distance_scaled(20.);
        fit.messages.push(session.into());
    }
    let mut lap = mesgdef::Lap::new();
    lap.start_time = start;
    lap.set_total_elapsed_time_scaled(5.);
    fit.messages.push(lap.into());
    let mut record = mesgdef::Record::new();
    record.timestamp = start;
    record.power = 0;
    record.heart_rate = 160;
    record.temperature = -5;
    record
        .set_position_lat_degrees(55.75)
        .set_position_long_degrees(37.5)
        .set_enhanced_altitude_scaled(121.);
    fit.messages.push(record.into());
    let mut record = mesgdef::Record::new();
    record.timestamp = typedef::DateTime(start.0 + 2);
    record.cadence = 82;
    fit.messages.push(record.into());
    let mut bytes = Vec::new();
    Encoder::new()
        .encode(FromStd::new(Cursor::new(&mut bytes)), &mut fit)
        .unwrap();
    let a = decode_activity_bytes(&bytes, ".FIT").unwrap();
    assert_eq!(a.sport.as_deref(), Some("Multisport"));
    assert_eq!(
        a.legs
            .iter()
            .map(|l| l.sport.as_deref().unwrap())
            .collect::<Vec<_>>(),
        ["Swim", "T1", "Bike", "T2", "Run"]
    );
    assert_eq!(
        (a.session.duration_sec, a.session.distance_m),
        (Some(25.), Some(100.))
    );
    assert_eq!(a.laps.len(), 1);
    assert_eq!(a.points[0].power_watts, Some(0.));
    assert_eq!(a.points[0].temperature_c, Some(-5.));
    assert_eq!(a.points[0].altitude_m, Some(121.));
    assert!((a.points[0].lat.unwrap() - 55.75).abs() < 0.00001);
    assert_eq!(a.points[1].lat, None);
    assert_eq!(a.points[2].cadence_rpm, Some(82.));
}

#[test]
fn tcx_namespaced_sensors_multisport_and_utc_offsets() {
    let xml=br#"<TrainingCenterDatabase xmlns="urn:tcx" xmlns:ae="urn:extensions"><Activities><MultiSportSession>
    <FirstSport><Activity Sport="Other"><Lap StartTime="2026-01-01T03:00:00+03:00"><TotalTimeSeconds>1</TotalTimeSeconds><DistanceMeters>2</DistanceMeters>
    <Track><Trackpoint><Time>2026-01-01T00:00:00Z</Time><Position><LatitudeDegrees>0</LatitudeDegrees><LongitudeDegrees>1</LongitudeDegrees></Position>
    <HeartRateBpm><Value>145</Value></HeartRateBpm><Extensions><ae:TPX><ae:Speed>2</ae:Speed><ae:Watts>201</ae:Watts></ae:TPX></Extensions>
    </Trackpoint></Track></Lap></Activity></FirstSport>
    <NextSport><Transition><TotalTimeSeconds>1</TotalTimeSeconds></Transition><Activity Sport="Biking"><Lap><TotalTimeSeconds>60</TotalTimeSeconds></Lap></Activity></NextSport>
    <NextSport><Transition/><Activity Sport="Running"><Lap/></Activity></NextSport>
    </MultiSportSession></Activities></TrainingCenterDatabase>"#;
    let a = decode_activity_bytes(xml, "tcx").unwrap();
    assert_eq!(
        a.legs
            .iter()
            .map(|l| l.sport.as_deref().unwrap())
            .collect::<Vec<_>>(),
        ["Swim", "T1", "Bike", "T2", "Run"]
    );
    assert_eq!(a.laps.len(), 5);
    assert_eq!(a.session.start_unix_sec, Some(1767225600));
    assert_eq!(a.points[0].power_watts, Some(201.));
    assert_eq!(a.points[0].heart_rate_bpm, Some(145.));
    assert_eq!(a.points[0].lat, Some(0.));
    assert_eq!(a.points[0].speed_mps, Some(2.));
    assert!(a.session.distance_m.is_none());
    assert!(decode_activity_bytes(xml, "gpx").is_err());
}

#[test]
fn tcx_other_keeps_its_label_outside_a_triathlon() {
    let xml = br#"<TrainingCenterDatabase><Activities><Activity Sport="Other"/>
        <MultiSportSession><FirstSport><Activity Sport="Other"/></FirstSport>
        <NextSport><Transition/><Activity Sport="Biking"/></NextSport>
        </MultiSportSession></Activities></TrainingCenterDatabase>"#;
    let activity = decode_activity_bytes(xml, "tcx").unwrap();
    let labels: Vec<_> = activity
        .legs
        .iter()
        .map(|leg| leg.sport.as_deref().unwrap())
        .collect();
    assert_eq!(labels, ["other", "other", "Transition", "Bike"]);
}

#[test]
fn gpx_segments_do_not_add_a_distance_between_tracks() {
    let xml=br#"<gpx xmlns:e="urn:ext"><trk><type>cycling</type><trkseg>
    <trkpt lat="0" lon="0"><time>2025-01-01T00:00:00Z</time><extensions><e:TrackPointExtension><e:hr>101</e:hr><e:atemp>0</e:atemp></e:TrackPointExtension></extensions></trkpt>
    <trkpt lat="0" lon="0.001"><time>2025-01-01T00:00:01Z</time></trkpt></trkseg>
    <trkseg><trkpt lat="1" lon="0"><time>2025-01-01T00:00:03Z</time></trkpt></trkseg></trk></gpx>"#;
    let a = decode_activity_bytes(xml, "gpx").unwrap();
    assert_eq!(a.points.len(), 4);
    assert_eq!(a.points[0].temperature_c, Some(0.));
    assert_eq!(a.points[0].heart_rate_bpm, Some(101.));
    assert!(a.points[2].lat.is_none());
    assert!((a.session.distance_m.unwrap() - 111.195).abs() < 0.01);
    assert_eq!(serde_json::to_value(a).unwrap()["legs"][0]["sport"], "Bike");
}

#[test]
fn exports_have_format_specific_units_and_calendar_escaping() {
    use endurance_core::exporters::*;
    let steps = [
        PowerStep {
            duration_sec: 60,
            fraction_ftp: 0.75,
        },
        PowerStep {
            duration_sec: 30,
            fraction_ftp: 1.,
        },
    ];
    let name = "A&B";
    assert!(export_zwo(name, &steps)
        .unwrap()
        .contains("<name>A&amp;B</name>"));
    assert!(export_erg(name, &steps, 200.)
        .unwrap()
        .contains("1.000000\t150.000\n1.000000\t200.000"));
    assert!(export_mrc(name, &steps)
        .unwrap()
        .contains("1.000000\t75.000\n1.000000\t100.000"));
    assert!(export_erg(name, &steps, 0.).is_err());
    let title = format!("One, two;\n{}", "Ж".repeat(60));
    let text = export_ics("workout-1", &title, 0, 90, 0).unwrap();
    assert!(text.contains("DTSTART:19700101T000000Z\r\nDURATION:PT90S\r\n"));
    assert!(text.contains("SUMMARY:One\\, two\\;\\n"));
    assert!(text.split("\r\n").all(|line| line.len() <= 75));
    assert!(text.ends_with("END:VCALENDAR\r\n"));
}

#[test]
fn fit_relative_timestamps_keep_start_unix_none_and_reject_mixed_clocks() {
    let encode = |session_ts, first_record_ts, second_record_ts| {
        let mut fit = FIT::default();
        let mut id = mesgdef::FileId::new();
        id.r#type = typedef::File::ACTIVITY;
        fit.messages.push(id.into());

        let mut session = mesgdef::Session::new();
        session.sport = typedef::Sport::RUNNING;
        session.start_time = session_ts;
        session.set_total_elapsed_time_scaled(2.0);
        fit.messages.push(session.into());

        let mut lap = mesgdef::Lap::new();
        lap.start_time = session_ts;
        lap.set_total_elapsed_time_scaled(2.0);
        fit.messages.push(lap.into());

        let mut r1 = mesgdef::Record::new();
        r1.timestamp = first_record_ts;
        r1.heart_rate = 140;
        fit.messages.push(r1.into());

        let mut r2 = mesgdef::Record::new();
        r2.timestamp = second_record_ts;
        r2.heart_rate = 142;
        fit.messages.push(r2.into());

        let mut bytes = Vec::new();
        Encoder::new()
            .encode(FromStd::new(Cursor::new(&mut bytes)), &mut fit)
            .unwrap();
        bytes
    };

    let rel_bytes = encode(
        typedef::DateTime(42),
        typedef::DateTime(43),
        typedef::DateTime(45),
    );
    let a = decode_activity_bytes(&rel_bytes, "fit").unwrap();
    assert_eq!(a.session.start_unix_sec, None);
    assert_eq!(a.legs[0].summary.start_unix_sec, None);
    assert_eq!(a.laps[0].start_unix_sec, None);
    assert_eq!(a.points.len(), 4);
    assert_eq!(a.points[0].heart_rate_bpm, None);
    assert_eq!(a.points[1].heart_rate_bpm, Some(140.0));
    assert_eq!(a.points[2].heart_rate_bpm, None);
    assert_eq!(a.points[3].timestamp_offset_sec, Some(3));
    assert_eq!(a.points[3].heart_rate_bpm, Some(142.0));

    let mixed_bytes = encode(
        typedef::DateTime(42),
        typedef::DateTime(43),
        typedef::DateTime::from_unix_timestamp(1_700_000_000),
    );
    assert!(decode_activity_bytes(&mixed_bytes, "fit").is_err());

    let without_start = encode(
        typedef::DateTime::default(),
        typedef::DateTime(43),
        typedef::DateTime(45),
    );
    let a = decode_activity_bytes(&without_start, "fit").unwrap();
    assert_eq!(a.session.start_unix_sec, None);
    assert_eq!(a.points.len(), 3);
    assert_eq!(a.points[0].heart_rate_bpm, Some(140.));

    let absolute = encode(
        typedef::DateTime::MIN,
        typedef::DateTime::MIN,
        typedef::DateTime(typedef::DateTime::MIN.0 + 1),
    );
    let a = decode_activity_bytes(&absolute, "fit").unwrap();
    assert_eq!(
        a.session.start_unix_sec,
        typedef::DateTime::MIN.unix_timestamp()
    );
    assert_eq!(a.points.len(), 2);
}

#[test]
fn xml_rejects_second_root_and_trailing_elements() {
    let gpx = br#"<g:gpx xmlns:g="urn:gpx"><g:trk><g:trkseg><g:trkpt lat="55.7" lon="37.6"/></g:trkseg></g:trk></g:gpx>"#;
    let tcx = br#"<TrainingCenterDatabase><Activities><Activity Sport="Running"><Lap StartTime="2026-01-01T00:00:00Z"><TotalTimeSeconds>1</TotalTimeSeconds></Lap></Activity></Activities></TrainingCenterDatabase>"#;
    for (format, xml) in [("gpx", gpx.as_slice()), ("tcx", tcx.as_slice())] {
        let after_root = |suffix: &[u8]| [xml, suffix].concat();
        let valid = after_root(" \r\n\t<!-- epilog --><?done?><?обработка-1 ok?>".as_bytes());
        assert!(decode_activity_bytes(&valid, format).is_ok(), "{format}");
        for suffix in [
            b"<second-root/>".as_slice(),
            b"<second-root><nested/></second-root>",
            b"trailing text",
            b"<![CDATA[ ]]>",
            b"&#32;",
            b"<?xml version='1.0'?>",
            b"<",
            b"<??>",
            b"<? target?>",
            b"<?1target?>",
            b"<?a:b?>",
            b"<?a/b?>",
            b"<?XmL?>",
            b"<?target \x00?>",
            b"<!--a--b-->",
            b"<!--a--->",
            b"<!--\xff-->",
        ] {
            assert!(
                decode_activity_bytes(&after_root(suffix), format).is_err(),
                "{format} accepted suffix {suffix:?}"
            );
        }
    }
}

#[test]
fn fit_workout_power_target_roundtrips_native_field_and_notes() {
    let steps = [WorkoutStep::Time {
        seconds: 240,
        power_watts: Some(263),
        power_watts_high: None,
        notes: Some("Power 263W (105% FTP)".into()),
    }];
    let bytes = encode_fit_workout("Power Interval", Sport::Cycling, &steps).unwrap();
    let fit = Decoder::new().decode(bytes.as_slice()).unwrap().unwrap();
    let raw: Vec<_> = fit
        .messages
        .iter()
        .filter(|m| m.num == typedef::MesgNum::WORKOUT_STEP)
        .map(mesgdef::WorkoutStep::from)
        .collect();
    assert_eq!(raw.len(), 1);
    assert_eq!(raw[0].target_type, typedef::WktStepTarget::POWER);
    assert_eq!(raw[0].custom_target_value_low, 1263);
    assert_eq!(raw[0].custom_target_value_high, 1263);
    assert_eq!(raw[0].notes.as_ref(), "Power 263W (105% FTP)");

    let decoded = decode_fit_workout(&bytes).unwrap();
    assert_eq!(decoded.steps.len(), 1);
    assert_eq!(decoded.steps[0].step, steps[0]);
}

#[test]
fn chained_hr_uses_its_clock_and_never_combines_two_activities() {
    fn encode(mut fit: FIT) -> Vec<u8> {
        let mut data = Vec::new();
        Encoder::new()
            .encode(FromStd::new(Cursor::new(&mut data)), &mut fit)
            .unwrap();
        data
    }
    let start = typedef::DateTime::from_unix_timestamp(1_700_000_000);
    let mut primary = FIT::default();
    for offset in [0, 3] {
        let mut record = mesgdef::Record::new();
        record.timestamp = typedef::DateTime(start.0 + offset);
        if offset == 0 {
            record.heart_rate = 80;
        }
        primary.messages.push(record.into());
    }
    let mut anchor = mesgdef::Hr::new();
    anchor.timestamp = start;
    anchor.event_timestamp = vec![3072].into_boxed_slice();
    anchor.filtered_bpm = vec![81].into_boxed_slice();
    let mut beats = mesgdef::Hr::new();
    beats.event_timestamp_12 = vec![0, 0, 64].into_boxed_slice();
    beats.filtered_bpm = vec![82, 84].into_boxed_slice();
    let mut companion = FIT::default();
    companion.messages.extend([anchor.into(), beats.into()]);
    let primary = encode(primary);
    let mut data = [primary.clone(), encode(companion)].concat();
    let workout = decode_activity_bytes(&data, "fit").unwrap();
    assert_eq!(
        workout
            .points
            .iter()
            .map(|p| p.heart_rate_bpm)
            .collect::<Vec<_>>(),
        vec![Some(80.), Some(82.), Some(84.), None]
    );
    assert!(decode_activity_bytes(&[primary.clone(), primary].concat(), "fit").is_err());
    *data.last_mut().unwrap() ^= 1;
    assert!(decode_activity_bytes(&data, "fit").is_err());
}
