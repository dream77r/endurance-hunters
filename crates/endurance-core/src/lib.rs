//! Endurance Hunters core — чистые детерминированные расчёты.
//!
//! Жёсткая граница (см. `AGENTS.md`): никакой сети, БД, файловой системы,
//! системных часов и случайности. Только функции `вход → выход`, которые можно
//! проверить unit-тестами. Проприетарный Garmin FIT SDK здесь запрещён:
//! лицензия AGPL-3.0-only, для `.fit` используется `muktihari/rustyfit` (BSD-3).

use pyo3::prelude::*;
use pyo3::{exceptions::PyValueError, types::PyBytes};
use pythonize::{depythonize, pythonize};
use serde::Serialize;
pub mod compliance;
pub mod exporters;
pub mod fit_codec;
pub mod physiology;
pub mod privacy;

/// Версия ядра из `Cargo.toml`.
pub const CORE_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Возвращает версию ядра. Чистая функция без побочных эффектов.
#[must_use]
pub fn core_version() -> &'static str {
    CORE_VERSION
}

#[pyfunction(name = "core_version")]
fn py_core_version() -> &'static str {
    core_version()
}

fn output<T: Serialize>(py: Python<'_>, result: Result<T, String>) -> PyResult<Bound<'_, PyAny>> {
    Ok(pythonize(py, &result.map_err(PyValueError::new_err)?)?)
}

/// Decode activity bytes by extension into a session, legs, laps and 1 Hz samples.
#[pyfunction]
fn decode_activity_bytes<'py>(
    py: Python<'py>,
    data: &[u8],
    format: &str,
) -> PyResult<Bound<'py, PyAny>> {
    output(py, fit_codec::decode_activity_bytes(data, format))
}

/// Encode workout steps with UTC creation time in Unix seconds, or relative FIT time if omitted.
#[pyfunction(signature = (name, sport, steps, *, created_unix_sec=None))]
fn encode_fit_workout<'py>(
    py: Python<'py>,
    name: &str,
    sport: &Bound<'py, PyAny>,
    steps: &Bound<'py, PyAny>,
    created_unix_sec: Option<i64>,
) -> PyResult<Bound<'py, PyBytes>> {
    let steps: Vec<fit_codec::WorkoutStep> = depythonize(steps)?;
    let bytes =
        fit_codec::encode_fit_workout_at(name, depythonize(sport)?, &steps, created_unix_sec)
            .map_err(PyValueError::new_err)?;
    Ok(PyBytes::new(py, &bytes))
}

/// Read a FIT workout and its planned active distance in metres.
#[pyfunction]
fn decode_fit_workout<'py>(py: Python<'py>, data: &[u8]) -> PyResult<Bound<'py, PyAny>> {
    output(py, fit_codec::decode_fit_workout(data))
}

/// Return the great-circle distance in metres between coordinates in degrees.
#[pyfunction]
fn haversine_m(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    privacy::haversine_m(lat1, lon1, lat2, lon2)
}

/// Clip track points against every supplied privacy zone.
#[pyfunction]
fn clip_track_points<'py>(
    py: Python<'py>,
    points: &Bound<'py, PyAny>,
    zones: &Bound<'py, PyAny>,
) -> PyResult<Bound<'py, PyAny>> {
    let points: Vec<fit_codec::TrackPoint> = depythonize(points)?;
    let zones: Vec<privacy::PrivacyZone> = depythonize(zones)?;
    output(py, Ok(privacy::clip_track_points(&points, &zones)))
}

/// Export relative FTP steps to Zwift XML.
#[pyfunction]
fn export_zwo(name: &str, steps: &Bound<'_, PyAny>) -> PyResult<String> {
    exporters::export_zwo(name, &depythonize::<Vec<_>>(steps)?).map_err(PyValueError::new_err)
}
/// Export timed steps to an absolute-watt ERG course.
#[pyfunction]
fn export_erg(name: &str, steps: &Bound<'_, PyAny>, ftp_watts: f64) -> PyResult<String> {
    exporters::export_erg(name, &depythonize::<Vec<_>>(steps)?, ftp_watts)
        .map_err(PyValueError::new_err)
}
/// Export timed steps to a percent-FTP MRC course.
#[pyfunction]
fn export_mrc(name: &str, steps: &Bound<'_, PyAny>) -> PyResult<String> {
    exporters::export_mrc(name, &depythonize::<Vec<_>>(steps)?).map_err(PyValueError::new_err)
}
/// Export a calendar event with caller-supplied UTC start and creation time.
#[pyfunction]
fn export_ics(
    uid: &str,
    name: &str,
    start_unix_sec: i64,
    duration_sec: u32,
    stamp_unix_sec: i64,
) -> PyResult<String> {
    exporters::export_ics(uid, name, start_unix_sec, duration_sec, stamp_unix_sec)
        .map_err(PyValueError::new_err)
}
/// Calculate physiology metrics from aligned, nullable one-second streams and athlete thresholds.
#[pyfunction]
fn compute_activity_metrics<'py>(
    py: Python<'py>,
    streams: &Bound<'py, PyAny>,
    thresholds: &Bound<'py, PyAny>,
) -> PyResult<Bound<'py, PyAny>> {
    output(
        py,
        physiology::compute_activity_metrics(&depythonize(streams)?, &depythonize(thresholds)?),
    )
}
/// Compute one CTL/ATL/TSB row per day; null load denotes an unknown day.
#[pyfunction(signature=(loads,initial_ctl=0.,initial_atl=0.))]
fn compute_pmc_series(
    py: Python<'_>,
    loads: Vec<Option<f64>>,
    initial_ctl: f64,
    initial_atl: f64,
) -> PyResult<Bound<'_, PyAny>> {
    output(
        py,
        physiology::compute_pmc_series(&loads, initial_ctl, initial_atl),
    )
}
/// Detect contiguous work/recovery ranges at the given threshold.
#[pyfunction]
fn detect_intervals(
    py: Python<'_>,
    samples: Vec<Option<f64>>,
    threshold: f64,
) -> PyResult<Bound<'_, PyAny>> {
    output(py, physiology::detect_intervals(&samples, threshold))
}
/// Compute peak mean values across caller-supplied contiguous 1 Hz windows in seconds.
#[pyfunction]
fn compute_mmp_curve(
    py: Python<'_>,
    samples: Vec<Option<f64>>,
    windows_sec: Vec<usize>,
) -> PyResult<Bound<'_, PyAny>> {
    output(py, physiology::compute_mmp_curve(&samples, &windows_sec))
}
/// Compute seconds spent in 7 Coggan cycling power zones relative to FTP.
#[pyfunction]
fn compute_power_zones_7(
    py: Python<'_>,
    power_watts: Vec<Option<f64>>,
    ftp_watts: Option<f64>,
) -> PyResult<Bound<'_, PyAny>> {
    output(
        py,
        physiology::compute_power_zones_7(&power_watts, ftp_watts),
    )
}
/// Compute seconds spent in 5 heart-rate zones from LTHR or HRmax.
#[pyfunction]
fn compute_hr_zones_5(
    py: Python<'_>,
    heart_rate_bpm: Vec<Option<f64>>,
    max_hr_bpm: Option<f64>,
    threshold_hr_bpm: Option<f64>,
) -> PyResult<Bound<'_, PyAny>> {
    output(
        py,
        physiology::compute_hr_zones_5(&heart_rate_bpm, max_hr_bpm, threshold_hr_bpm),
    )
}
/// Compute 4-week vs 12-week Efficiency Factor trend, personal band and verdict.
#[pyfunction]
fn compute_ef_trend<'py>(
    py: Python<'py>,
    points: &Bound<'py, PyAny>,
) -> PyResult<Bound<'py, PyAny>> {
    let points: Vec<physiology::EfPoint> = depythonize(points)?;
    output(py, physiology::compute_ef_trend(&points))
}
/// Deterministic open-model estimate of FTP and Time-to-Exhaustion from MMP peaks.
#[pyfunction(signature=(windows_sec,mmp_watts,confirmed_ftp_watts=None))]
fn estimate_ftp_tte(
    py: Python<'_>,
    windows_sec: Vec<usize>,
    mmp_watts: Vec<Option<f64>>,
    confirmed_ftp_watts: Option<f64>,
) -> PyResult<Bound<'_, PyAny>> {
    output(
        py,
        physiology::estimate_ftp_tte(&windows_sec, &mmp_watts, confirmed_ftp_watts),
    )
}
/// Evaluate step-by-step and overall compliance of a recorded workout against a planned profile.
#[pyfunction(signature=(steps,samples,*,planned_duration_sec=None,actual_duration_sec=None,tolerance_pct=compliance::DEFAULT_TOLERANCE_PCT))]
fn evaluate_workout_compliance<'py>(
    py: Python<'py>,
    steps: &Bound<'py, PyAny>,
    samples: Vec<Option<f64>>,
    planned_duration_sec: Option<u32>,
    actual_duration_sec: Option<u32>,
    tolerance_pct: f64,
) -> PyResult<Bound<'py, PyAny>> {
    let steps: Vec<compliance::PlannedComplianceStep> = depythonize(steps)?;
    output(
        py,
        compliance::evaluate_workout_compliance(
            &steps,
            &samples,
            planned_duration_sec,
            actual_duration_sec,
            tolerance_pct,
        ),
    )
}

/// Python-модуль `endurance_core`.
#[pymodule]
fn endurance_core(m: &Bound<'_, PyModule>) -> PyResult<()> {
    m.add_function(wrap_pyfunction!(py_core_version, m)?)?;
    m.add_function(wrap_pyfunction!(decode_activity_bytes, m)?)?;
    m.add_function(wrap_pyfunction!(encode_fit_workout, m)?)?;
    m.add_function(wrap_pyfunction!(decode_fit_workout, m)?)?;
    m.add_function(wrap_pyfunction!(clip_track_points, m)?)?;
    m.add_function(wrap_pyfunction!(haversine_m, m)?)?;
    m.add_function(wrap_pyfunction!(export_zwo, m)?)?;
    m.add_function(wrap_pyfunction!(export_erg, m)?)?;
    m.add_function(wrap_pyfunction!(export_mrc, m)?)?;
    m.add_function(wrap_pyfunction!(export_ics, m)?)?;
    m.add_function(wrap_pyfunction!(compute_activity_metrics, m)?)?;
    m.add_function(wrap_pyfunction!(compute_pmc_series, m)?)?;
    m.add_function(wrap_pyfunction!(detect_intervals, m)?)?;
    m.add_function(wrap_pyfunction!(compute_mmp_curve, m)?)?;
    m.add_function(wrap_pyfunction!(compute_power_zones_7, m)?)?;
    m.add_function(wrap_pyfunction!(compute_hr_zones_5, m)?)?;
    m.add_function(wrap_pyfunction!(compute_ef_trend, m)?)?;
    m.add_function(wrap_pyfunction!(estimate_ftp_tte, m)?)?;
    m.add_function(wrap_pyfunction!(evaluate_workout_compliance, m)?)?;
    m.add("__version__", CORE_VERSION)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn core_version_is_semver() {
        let parts: Vec<&str> = core_version().split('.').collect();
        assert_eq!(parts.len(), 3, "version must look like MAJOR.MINOR.PATCH");
        assert!(parts.iter().all(|part| part.parse::<u32>().is_ok()));
    }

    #[test]
    fn core_version_matches_crate_version() {
        assert_eq!(core_version(), env!("CARGO_PKG_VERSION"));
    }
}
