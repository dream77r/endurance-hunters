use chrono::{DateTime, Utc};
use serde::Deserialize;
use std::fmt::Write;

#[derive(Clone, Copy, Debug, Deserialize)]
pub struct PowerStep {
    pub duration_sec: u32,
    /// Relative to the athlete's FTP, e.g. 0.75 = 75%.
    pub fraction_ftp: f64,
}

fn validate(name: &str, steps: &[PowerStep]) -> Result<(), String> {
    if name.chars().any(char::is_control) || name.is_empty() {
        return Err("invalid workout name".into());
    }
    if steps.is_empty()
        || steps
            .iter()
            .any(|s| s.duration_sec == 0 || !s.fraction_ftp.is_finite() || s.fraction_ftp < 0.)
    {
        return Err("expected timed steps with non-negative power".into());
    }
    Ok(())
}

/// Export timed, constant-power cycling steps to Zwift XML, with targets relative to FTP.
pub fn export_zwo(name: &str, steps: &[PowerStep]) -> Result<String, String> {
    validate(name, steps)?;
    let mut out=format!("<workout_file><author>Endurance Hunters</author><name>{}</name><sportType>bike</sportType><workout>\n",quick_xml::escape::escape(name));
    for step in steps {
        writeln!(
            out,
            "<SteadyState Duration=\"{}\" Power=\"{}\"/>",
            step.duration_sec, step.fraction_ftp
        )
        .unwrap();
    }
    out.push_str("</workout></workout_file>\n");
    Ok(out)
}

fn course(
    name: &str,
    steps: &[PowerStep],
    scale: f64,
    unit: &str,
    ext: &str,
) -> Result<String, String> {
    validate(name, steps)?;
    let mut out=format!("[COURSE HEADER]\nVERSION = 2\nUNITS = METRIC\nDESCRIPTION = {name}\nFILE NAME = {name}.{ext}\nMINUTES {unit}\n[END COURSE HEADER]\n[COURSE DATA]\n");
    let mut second = 0u64;
    for s in steps {
        let target = s.fraction_ftp * scale;
        if !target.is_finite() {
            return Err("power target overflow".into());
        }
        writeln!(out, "{:.6}\t{target:.3}", second as f64 / 60.).unwrap();
        second += u64::from(s.duration_sec);
        writeln!(out, "{:.6}\t{target:.3}", second as f64 / 60.).unwrap();
    }
    out.push_str("[END COURSE DATA]\n");
    Ok(out)
}

/// Export an ERG course in absolute watts using the supplied positive FTP in watts.
pub fn export_erg(name: &str, steps: &[PowerStep], ftp_watts: f64) -> Result<String, String> {
    if !ftp_watts.is_finite() || ftp_watts <= 0. {
        return Err("expected positive FTP".into());
    }
    course(name, steps, ftp_watts, "WATTS", "erg")
}
/// Export an MRC course in percent of FTP.
pub fn export_mrc(name: &str, steps: &[PowerStep]) -> Result<String, String> {
    course(name, steps, 100., "PERCENT", "mrc")
}

fn ics_text(s: &str) -> Result<String, String> {
    let s = s.replace("\r\n", "\n").replace('\r', "\n");
    if s.chars().any(|c| c.is_control() && c != '\n') {
        return Err("invalid calendar text".into());
    }
    Ok(s.replace('\\', "\\\\")
        .replace('\n', "\\n")
        .replace(',', "\\,")
        .replace(';', "\\;"))
}
fn calendar_line(out: &mut String, line: &str) {
    let mut len = 0;
    for c in line.chars() {
        if len + c.len_utf8() > 75 {
            out.push_str("\r\n ");
            len = 1;
        }
        out.push(c);
        len += c.len_utf8();
    }
    out.push_str("\r\n");
}
/// Export one RFC 5545 event. UID, UTC creation/start (Unix seconds), and duration
/// are supplied by the caller, so regenerating the calendar produces identical bytes.
pub fn export_ics(
    uid: &str,
    name: &str,
    start_unix_sec: i64,
    duration_sec: u32,
    stamp_unix_sec: i64,
) -> Result<String, String> {
    fn stamp(t: i64) -> Result<String, String> {
        DateTime::<Utc>::from_timestamp(t, 0)
            .map(|v| v.format("%Y%m%dT%H%M%SZ").to_string())
            .filter(|s| s.len() == 16)
            .ok_or_else(|| "invalid calendar time".into())
    }
    if uid.is_empty() || duration_sec == 0 {
        return Err("event needs UID and duration".into());
    }
    let mut out=String::from("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Endurance Hunters//Training//EN\r\nBEGIN:VEVENT\r\n");
    for line in [
        format!("UID:{}", ics_text(uid)?),
        format!("DTSTAMP:{}", stamp(stamp_unix_sec)?),
        format!("DTSTART:{}", stamp(start_unix_sec)?),
        format!("DURATION:PT{duration_sec}S"),
        format!("SUMMARY:{}", ics_text(name)?),
    ] {
        calendar_line(&mut out, &line);
    }
    out.push_str("END:VEVENT\r\nEND:VCALENDAR\r\n");
    Ok(out)
}
