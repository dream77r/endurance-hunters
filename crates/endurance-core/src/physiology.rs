//! Deterministic metrics on aligned one-second samples. An empty channel is unavailable.
use crate::fit_codec::Sport;
use serde::{Deserialize, Serialize};

pub const WINDOWS_SEC: [usize; 6] = [5, 15, 60, 300, 1200, 3600];
pub const EXTENDED_WINDOWS_SEC: [usize; 13] = [
    1, 5, 15, 30, 60, 120, 300, 480, 600, 1200, 2400, 3600, 5400,
];

#[derive(Clone, Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Streams {
    pub sport: Option<Sport>,
    pub power_watts: Vec<Option<f64>>,
    pub speed_mps: Vec<Option<f64>>,
    /// Rise/run, e.g. 0.05 for a five percent incline.
    pub grade: Vec<Option<f64>>,
    pub heart_rate_bpm: Vec<Option<f64>>,
}
#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BanisterModel {
    #[default]
    Male,
    Female,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Thresholds {
    pub ftp_watts: Option<f64>,
    pub threshold_speed_mps: Option<f64>,
    pub css_mps: Option<f64>,
    pub resting_hr_bpm: Option<f64>,
    pub max_hr_bpm: Option<f64>,
    pub threshold_hr_bpm: Option<f64>,
    pub banister_model: BanisterModel,
    pub cp_watts: Option<f64>,
    pub w_prime_j: Option<f64>,
    pub mass_kg: Option<f64>,
    pub durability_kj_kg: Option<f64>,
    pub durability_window_sec: Option<usize>,
}

#[derive(Default, Serialize, Debug)]
pub struct Metrics {
    pub np_watts: Option<f64>,
    pub intensity_factor: Option<f64>,
    pub tss: Option<f64>,
    pub ngp_sec_km: Option<f64>,
    pub rtss: Option<f64>,
    pub stss: Option<f64>,
    pub trimp: Option<f64>,
    pub hrtss: Option<f64>,
    pub mmp_watts: [Option<f64>; 6],
    pub mmp_extended_watts: [Option<f64>; 13],
    pub mmpace_sec_km: [Option<f64>; 6],
    pub power_zones_sec: Option<[u64; 7]>,
    pub hr_zones_sec: Option<[u64; 5]>,
    pub w_bal_j: Option<Vec<Option<f64>>>,
    pub decoupling_pct: Option<f64>,
    pub durability_pct: Option<f64>,
}

fn positive(v: Option<f64>) -> Option<f64> {
    v.filter(|n| n.is_finite() && *n > 0.)
}
fn aligned(streams: &Streams) -> Result<usize, String> {
    let channels = [
        &streams.power_watts,
        &streams.speed_mps,
        &streams.grade,
        &streams.heart_rate_bpm,
    ];
    let n = channels.iter().map(|c| c.len()).max().unwrap_or_default();
    for c in channels {
        if !c.is_empty() && c.len() != n {
            return Err("1 Hz channel lengths differ".into());
        }
        if c.iter().flatten().any(|v| !v.is_finite()) {
            return Err("non-finite sample".into());
        }
    }
    if [
        &streams.power_watts,
        &streams.speed_mps,
        &streams.heart_rate_bpm,
    ]
    .iter()
    .any(|c| c.iter().flatten().any(|v| *v < 0.))
    {
        return Err("negative sensor reading".into());
    }
    Ok(n)
}

// Only complete contiguous windows contribute; a dropout resets the accumulator.
fn rolling(samples: &[Option<f64>], window: usize) -> impl Iterator<Item = f64> + '_ {
    let mut sum = 0.;
    let mut run = 0;
    samples.iter().enumerate().filter_map(move |(i, &value)| {
        let Some(value) = value else {
            sum = 0.;
            run = 0;
            return None;
        };
        sum += value;
        run += 1;
        if run > window {
            sum -= samples[i - window].expect("inside complete run");
        }
        (run >= window).then_some(sum / window as f64)
    })
}
fn peak(s: &[Option<f64>], w: usize) -> Option<f64> {
    rolling(s, w).reduce(f64::max)
}
fn normalized(s: &[Option<f64>]) -> Option<f64> {
    if s.iter().any(Option::is_none) {
        return None;
    }
    let (sum, count) = rolling(s, 30).fold((0., 0usize), |(sum, n), v| (sum + v.powi(4), n + 1));
    (count > 0).then(|| (sum / count as f64).powf(0.25))
}

// Minetti et al. running energy cost (J/kg/m), divided by its flat cost.
// The measured gradient range is ±45%; outside it NGP is unavailable.
fn graded_speed(speed: Option<f64>, grade: Option<f64>) -> Option<f64> {
    let g = grade.filter(|v| v.abs() <= 0.45)?;
    let cost = (((((155.4 * g - 30.4) * g - 43.3) * g + 46.3) * g + 19.5) * g) + 3.6;
    Some(speed? * cost / 3.6)
}

fn swim_score(speed: &[Option<f64>], css: Option<f64>) -> Option<f64> {
    let css = positive(css)?;
    let mut active = 0;
    let mut distance = 0.;
    for v in speed {
        let v = (*v)?;
        if v > 0. {
            active += 1;
            distance += v;
        }
    }
    if speed.is_empty() {
        return None;
    }
    if active == 0 {
        return Some(0.);
    }
    Some(active as f64 / 36. * (distance / active as f64 / css).powi(3))
}

fn hr_scores(hr: &[Option<f64>], t: &Thresholds) -> (Option<f64>, Option<f64>) {
    let (Some(rest), Some(max)) = (positive(t.resting_hr_bpm), positive(t.max_hr_bpm)) else {
        return (None, None);
    };
    if hr.is_empty() || max <= rest {
        return (None, None);
    }
    let (a, b) = match t.banister_model {
        BanisterModel::Male => (0.64, 1.92),
        BanisterModel::Female => (0.86, 1.67),
    };
    let impulse = |hr: f64| {
        let fraction = ((hr - rest) / (max - rest)).clamp(0., 1.);
        fraction * a * (b * fraction).exp()
    };
    let seconds = hr.len() as f64;
    let trimp = hr
        .iter()
        .copied()
        .sum::<Option<f64>>()
        .map(|total| seconds / 60. * impulse(total / seconds));
    let reference = t
        .threshold_hr_bpm
        .filter(|h| *h > rest && *h <= max)
        .map(|h| 60. * impulse(h));
    (trimp, trimp.zip(reference).map(|(load, r)| 100. * load / r))
}

fn balance(power: &[Option<f64>], t: &Thresholds) -> Option<Vec<Option<f64>>> {
    let cp = positive(t.cp_watts)?;
    let capacity = positive(t.w_prime_j)?;
    if power.is_empty() {
        return None;
    }
    let mut state = Some(capacity);
    Some(
        power
            .iter()
            .map(|p| {
                state = state.zip(*p).map(|(w, p)| {
                    if p >= cp {
                        (w - (p - cp)).max(0.)
                    } else {
                        capacity - (capacity - w) * ((p - cp) / capacity).exp()
                    }
                });
                state
            })
            .collect(),
    )
}

fn decoupling(output: &[Option<f64>], hr: &[Option<f64>]) -> Option<f64> {
    if output.len() != hr.len() || output.len() < 60 {
        return None;
    }
    fn efficiency(v: &[Option<f64>], h: &[Option<f64>]) -> Option<f64> {
        let mean_hr = positive(h.iter().copied().sum())? / h.len() as f64;
        Some(normalized(v)? / mean_hr)
    }
    let mid = output.len() / 2;
    let early = positive(efficiency(&output[..mid], &hr[..mid]))?;
    let late = efficiency(&output[mid..], &hr[mid..])?;
    Some(100. * (1. - late / early))
}

fn durability(output: &[Option<f64>], power: &[Option<f64>], t: &Thresholds) -> Option<f64> {
    let threshold = positive(t.mass_kg)? * 1000. * positive(t.durability_kj_kg)?;
    if output.len() != power.len() {
        return None;
    }
    let window = t.durability_window_sec.unwrap_or(5);
    if window == 0 {
        return None;
    }
    let mut work = 0.;
    for (i, p) in power.iter().enumerate() {
        work += (*p)?;
        if work >= threshold {
            let (fresh, tired) = output.split_at(i + 1);
            return Some(100. * peak(tired, window)? / positive(peak(fresh, window))?);
        }
    }
    None
}

/// Compute metrics on equal-length 1 Hz channels. An explicit sport selects sport-specific
/// scores. Without a sport, compute the metrics for which inputs are supplied. NP and the
/// open NGP estimate use the fourth-power mean of 30-second windows; NGP first applies the
/// Minetti grade cost. Whole-activity scores require complete channels, while peaks use
/// contiguous measured windows. MMP and fastest sec/km use WINDOWS_SEC. Swim load uses
/// moving seconds and cubed speed/CSS. hrTSS normalizes mean-HR Banister TRIMP to one
/// threshold hour (male coefficients by default, female coefficients selectable).
/// Decoupling compares normalized power or normalized grade-adjusted speed per mean
/// heartbeat in each half. Each half needs at least one complete 30-second window.
/// W' uses the Skiba differential model in joules, starting full. Durability is retained
/// peak output in percent after the work threshold (default peak window 5 s).
pub fn compute_activity_metrics(s: &Streams, t: &Thresholds) -> Result<Metrics, String> {
    let n = aligned(s)?;
    let hours = n as f64 / 3600.;
    let mut m = Metrics {
        mmp_watts: WINDOWS_SEC.map(|w| peak(&s.power_watts, w)),
        mmp_extended_watts: EXTENDED_WINDOWS_SEC.map(|w| peak(&s.power_watts, w)),
        mmpace_sec_km: WINDOWS_SEC.map(|w| positive(peak(&s.speed_mps, w)).map(|v| 1000. / v)),
        power_zones_sec: compute_power_zones_7(&s.power_watts, t.ftp_watts)?,
        hr_zones_sec: compute_hr_zones_5(&s.heart_rate_bpm, t.max_hr_bpm, t.threshold_hr_bpm)?,
        w_bal_j: balance(&s.power_watts, t),
        ..Default::default()
    };
    if s.sport.is_none_or(|sport| sport == Sport::Cycling) {
        m.np_watts = normalized(&s.power_watts);
        m.decoupling_pct = decoupling(&s.power_watts, &s.heart_rate_bpm);
        m.intensity_factor = m
            .np_watts
            .zip(positive(t.ftp_watts))
            .map(|(np, ftp)| np / ftp);
        m.tss = m.intensity_factor.map(|i| 100. * hours * i * i);
    }
    if s.sport.is_none_or(|sport| sport == Sport::Running) {
        let graded = s
            .speed_mps
            .iter()
            .zip(&s.grade)
            .map(|(v, g)| graded_speed(*v, *g))
            .collect::<Vec<_>>();
        let speed = normalized(&graded);
        if s.sport == Some(Sport::Running) || s.power_watts.is_empty() {
            m.decoupling_pct = decoupling(&graded, &s.heart_rate_bpm);
        }
        m.ngp_sec_km = positive(speed).map(|v| 1000. / v);
        m.rtss = speed
            .zip(positive(t.threshold_speed_mps))
            .map(|(v, threshold)| 100. * hours * (v / threshold).powi(2));
    }
    if s.sport.is_none_or(|sport| sport == Sport::Swimming) {
        m.stss = swim_score(&s.speed_mps, t.css_mps);
    }
    (m.trimp, m.hrtss) = hr_scores(&s.heart_rate_bpm, t);
    let output = if s.sport == Some(Sport::Running) || s.power_watts.is_empty() {
        &s.speed_mps
    } else {
        &s.power_watts
    };
    m.durability_pct = durability(output, &s.power_watts, t);
    Ok(m)
}

#[derive(Serialize, Debug)]
pub struct PmcDay {
    pub ctl: Option<f64>,
    pub atl: Option<f64>,
    pub tsb: Option<f64>,
}

/// One item per consecutive calendar day, with explicit measured rest days (Some(0)).
/// CTL/ATL are end-of-day exponential averages; TSB uses the previous evening's balance.
/// Unknown loads propagate until a new series is initialized with known prior CTL and ATL.
pub fn compute_pmc_series(
    loads: &[Option<f64>],
    initial_ctl: f64,
    initial_atl: f64,
) -> Result<Vec<PmcDay>, String> {
    if [initial_ctl, initial_atl]
        .iter()
        .chain(loads.iter().flatten())
        .any(|n| !n.is_finite() || *n < 0.)
    {
        return Err("invalid training load".into());
    }
    let mut ctl = Some(initial_ctl);
    let mut atl = Some(initial_atl);
    Ok(loads
        .iter()
        .map(|&load| {
            let tsb = ctl.zip(atl).map(|(c, a)| c - a);
            let update = |last: Option<f64>, tau: f64| {
                last.zip(load)
                    .map(|(last, load)| last + (load - last) * (-(-1. / tau).exp_m1()))
            };
            ctl = update(ctl, 42.);
            atl = update(atl, 7.);
            PmcDay { ctl, atl, tsb }
        })
        .collect())
}

#[derive(Debug, PartialEq, Serialize)]
pub struct Interval {
    pub start_sec: usize,
    pub end_sec: usize,
    pub work: bool,
}

/// Segment a channel at a supplied threshold (inclusive for work). Ranges are half-open
/// seconds from the start. Unknown samples break intervals and belong to neither phase.
pub fn detect_intervals(samples: &[Option<f64>], threshold: f64) -> Result<Vec<Interval>, String> {
    if !threshold.is_finite() || samples.iter().flatten().any(|v| !v.is_finite()) {
        return Err("non-finite interval input".into());
    }
    let mut spans: Vec<Interval> = Vec::new();
    for (i, v) in samples.iter().enumerate() {
        let Some(v) = v else {
            continue;
        };
        let work = *v >= threshold;
        if let Some(last) = spans
            .last_mut()
            .filter(|b| b.end_sec == i && b.work == work)
        {
            last.end_sec += 1;
        } else {
            spans.push(Interval {
                start_sec: i,
                end_sec: i + 1,
                work,
            });
        }
    }
    Ok(spans)
}

fn validate_non_negative_channel(samples: &[Option<f64>]) -> Result<(), String> {
    for &value in samples.iter().flatten() {
        if !value.is_finite() {
            return Err("non-finite sample".into());
        }
        if value < 0. {
            return Err("negative sensor reading".into());
        }
    }
    Ok(())
}

/// Compute peak mean values over every requested contiguous window in seconds on a 1 Hz channel.
/// Dropouts (`None`) break candidate windows and never bridge across gaps.
/// Returns an error if any window is zero or any sample is negative or non-finite.
pub fn compute_mmp_curve(
    samples: &[Option<f64>],
    windows_sec: &[usize],
) -> Result<Vec<Option<f64>>, String> {
    validate_non_negative_channel(samples)?;
    if windows_sec.contains(&0) {
        return Err("window length must be positive".into());
    }
    Ok(windows_sec.iter().map(|&w| peak(samples, w)).collect())
}

/// Time in seconds across the seven Coggan cycling power zones relative to FTP:
/// Z1 `<55%`, Z2 `55–75%`, Z3 `76–90%`, Z4 `91–105%`, Z5 `106–120%`, Z6 `121–150%`, Z7 `>150%`.
/// Missing samples (`None`) are skipped. Returns `Ok(None)` when FTP is unavailable/non-positive
/// or no measured power samples exist.
pub fn compute_power_zones_7(
    power_watts: &[Option<f64>],
    ftp_watts: Option<f64>,
) -> Result<Option<[u64; 7]>, String> {
    validate_non_negative_channel(power_watts)?;
    if let Some(ftp) = ftp_watts {
        if !ftp.is_finite() {
            return Err("non-finite threshold".into());
        }
    }
    let Some(ftp) = positive(ftp_watts) else {
        return Ok(None);
    };
    let mut zones = [0u64; 7];
    let mut counted = 0u64;
    for &watts in power_watts.iter().flatten() {
        let ratio = watts / ftp;
        let idx = if ratio < 0.55 {
            0
        } else if ratio <= 0.75 {
            1
        } else if ratio <= 0.90 {
            2
        } else if ratio <= 1.05 {
            3
        } else if ratio <= 1.20 {
            4
        } else if ratio <= 1.50 {
            5
        } else {
            6
        };
        zones[idx] += 1;
        counted += 1;
    }
    Ok((counted > 0).then_some(zones))
}

/// Time in seconds across five heart-rate zones.
/// Prefers Friel LTHR boundaries (`<81%`, `<=89%`, `<=93%`, `<=99%`, `>=100%` of `threshold_hr_bpm`);
/// falls back to `%HRmax` boundaries (`<60%`, `<=70%`, `<=80%`, `<=90%`, `>90%` of `max_hr_bpm`).
/// Missing samples (`None`) are skipped. Returns `Ok(None)` when neither threshold is valid
/// or no measured heart-rate samples exist.
pub fn compute_hr_zones_5(
    heart_rate_bpm: &[Option<f64>],
    max_hr_bpm: Option<f64>,
    threshold_hr_bpm: Option<f64>,
) -> Result<Option<[u64; 5]>, String> {
    validate_non_negative_channel(heart_rate_bpm)?;
    for threshold in [max_hr_bpm, threshold_hr_bpm].into_iter().flatten() {
        if !threshold.is_finite() {
            return Err("non-finite threshold".into());
        }
    }
    let (anchor, bounds) = if let Some(lthr) = positive(threshold_hr_bpm) {
        (lthr, [0.81, 0.89, 0.93, 0.99])
    } else if let Some(hrmax) = positive(max_hr_bpm) {
        (hrmax, [0.60, 0.70, 0.80, 0.90])
    } else {
        return Ok(None);
    };
    let mut zones = [0u64; 5];
    let mut counted = 0u64;
    for &bpm in heart_rate_bpm.iter().flatten() {
        let ratio = bpm / anchor;
        let idx = if ratio < bounds[0] {
            0
        } else if ratio <= bounds[1] {
            1
        } else if ratio <= bounds[2] {
            2
        } else if ratio <= bounds[3] {
            3
        } else {
            4
        };
        zones[idx] += 1;
        counted += 1;
    }
    Ok((counted > 0).then_some(zones))
}

#[derive(Clone, Copy, Deserialize, Debug)]
#[serde(deny_unknown_fields)]
pub struct EfPoint {
    /// Calendar day offset relative to anchor date (`0` = today, `-27..=0` = 4w, `-83..=0` = 12w).
    pub day_offset: i32,
    /// Efficiency factor (`NP / average_hr`, in W/bpm).
    pub ef: f64,
}

#[derive(Clone, Copy, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EfVerdict {
    Rising,
    Flat,
    Falling,
    InsufficientData,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct EfTrend {
    pub window_4w_median: Option<f64>,
    pub window_12w_median: Option<f64>,
    pub band_low: Option<f64>,
    pub band_high: Option<f64>,
    pub delta_pct: Option<f64>,
    pub sample_count_4w: usize,
    pub sample_count_12w: usize,
    pub verdict: EfVerdict,
}

fn quantile(sorted: &[f64], q: f64) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    if sorted.len() == 1 {
        return Some(sorted[0]);
    }
    let pos = q.clamp(0., 1.) * (sorted.len() - 1) as f64;
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    let frac = pos - lo as f64;
    Some(sorted[lo] + (sorted[hi] - sorted[lo]) * frac)
}

/// Compute 4-week vs 12-week Efficiency Factor (NP/HR) trend and personal interquartile band.
/// Requires at least 4 aerobic rides in 12 weeks and 2 in the last 4 weeks for a verdict;
/// otherwise returns `EfVerdict::InsufficientData` with available medians left honest (`None` if empty).
pub fn compute_ef_trend(points: &[EfPoint]) -> Result<EfTrend, String> {
    for p in points {
        if !p.ef.is_finite() || p.ef <= 0. {
            return Err("invalid efficiency factor".into());
        }
    }
    let mut w12: Vec<f64> = points
        .iter()
        .filter(|p| (-83..=0).contains(&p.day_offset))
        .map(|p| p.ef)
        .collect();
    let mut w4: Vec<f64> = points
        .iter()
        .filter(|p| (-27..=0).contains(&p.day_offset))
        .map(|p| p.ef)
        .collect();
    w12.sort_by(f64::total_cmp);
    w4.sort_by(f64::total_cmp);

    let window_12w_median = quantile(&w12, 0.5);
    let window_4w_median = quantile(&w4, 0.5);
    let (band_low, band_high) = if w12.len() >= 4 {
        (quantile(&w12, 0.25), quantile(&w12, 0.75))
    } else {
        (None, None)
    };
    let delta_pct = match (window_4w_median, window_12w_median) {
        (Some(m4), Some(m12)) if m12 > 0. => Some(100. * (m4 - m12) / m12),
        _ => None,
    };
    let verdict = if w12.len() < 4 || w4.len() < 2 {
        EfVerdict::InsufficientData
    } else if let Some(delta) = delta_pct {
        if delta >= 2.0 {
            EfVerdict::Rising
        } else if delta <= -2.0 {
            EfVerdict::Falling
        } else {
            EfVerdict::Flat
        }
    } else {
        EfVerdict::InsufficientData
    };

    Ok(EfTrend {
        window_4w_median,
        window_12w_median,
        band_low,
        band_high,
        delta_pct,
        sample_count_4w: w4.len(),
        sample_count_12w: w12.len(),
        verdict,
    })
}

#[derive(Clone, Copy, Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum FtpBasis {
    Peak20m,
    Peak60m,
    CpModel,
    ManualOnly,
    None,
}

#[derive(Serialize, Debug, PartialEq)]
pub struct FtpTteEstimate {
    pub estimated_ftp_watts: Option<f64>,
    pub estimated_tte_sec: Option<u64>,
    pub basis: FtpBasis,
    pub basis_window_sec: Option<usize>,
    pub basis_peak_watts: Option<f64>,
}

/// Deterministic open-model estimate of FTP and Time-to-Exhaustion (TTE) from MMP peaks.
/// Uses Allen & Coggan 95% of 20-minute peak (or 60-minute peak when higher), falling back
/// to the 2-parameter Monod & Scherrer CP model from 5-minute and 8–10-minute efforts.
/// TTE is interpolated along the log-time MMP curve against confirmed (or estimated) FTP.
pub fn estimate_ftp_tte(
    windows_sec: &[usize],
    mmp_watts: &[Option<f64>],
    confirmed_ftp_watts: Option<f64>,
) -> Result<FtpTteEstimate, String> {
    if windows_sec.len() != mmp_watts.len() {
        return Err("window and power lengths differ".into());
    }
    if windows_sec.contains(&0) {
        return Err("window length must be positive".into());
    }
    validate_non_negative_channel(mmp_watts)?;
    if let Some(ftp) = confirmed_ftp_watts {
        if !ftp.is_finite() {
            return Err("non-finite threshold".into());
        }
    }

    let mut peaks: Vec<(usize, f64)> = windows_sec
        .iter()
        .copied()
        .zip(mmp_watts.iter().copied())
        .filter_map(|(w, p)| positive(p).map(|watts| (w, watts)))
        .collect();
    peaks.sort_by_key(|&(w, _)| w);

    let peak_at = |target: usize| -> Option<f64> {
        peaks
            .iter()
            .find(|&&(w, _)| w == target)
            .map(|&(_, watts)| watts)
    };

    let p20 = peak_at(1200);
    let p60 = peak_at(3600);
    let (estimated_ftp_watts, basis, basis_window_sec, basis_peak_watts) = match (p20, p60) {
        (Some(w20), Some(w60)) if w60 >= 0.95 * w20 => {
            (Some(w60), FtpBasis::Peak60m, Some(3600), Some(w60))
        }
        (Some(w20), _) => (Some(0.95 * w20), FtpBasis::Peak20m, Some(1200), Some(w20)),
        (None, Some(w60)) => (Some(w60), FtpBasis::Peak60m, Some(3600), Some(w60)),
        (None, None) => {
            let cp_pair = peak_at(300).and_then(|p5| {
                peak_at(600)
                    .map(|p| (600usize, p))
                    .or_else(|| peak_at(480).map(|p| (480usize, p)))
                    .and_then(|(t_long, p_long)| {
                        if p5 > p_long {
                            let cp =
                                (p_long * t_long as f64 - p5 * 300.) / (t_long as f64 - 300.);
                            (cp > 0. && cp < p_long).then_some((cp, t_long, p_long))
                        } else {
                            None
                        }
                    })
            });
            if let Some((cp, t_long, p_long)) = cp_pair {
                (Some(cp), FtpBasis::CpModel, Some(t_long), Some(p_long))
            } else if positive(confirmed_ftp_watts).is_some() {
                (None, FtpBasis::ManualOnly, None, None)
            } else {
                (None, FtpBasis::None, None, None)
            }
        }
    };

    let reference_ftp = positive(confirmed_ftp_watts).or(estimated_ftp_watts);
    let estimated_tte_sec = reference_ftp.and_then(|ftp| {
        let sustained: Vec<(usize, f64)> = peaks
            .iter()
            .copied()
            .filter(|&(w, _)| w >= 300)
            .collect();
        let threshold = ftp * 0.99;
        let last_above = sustained.iter().rposition(|&(_, p)| p >= threshold)?;
        let (w_above, p_above) = sustained[last_above];
        if let Some(&(w_below, p_below)) = sustained.get(last_above + 1) {
            if p_above > p_below && p_above >= ftp && p_below < ftp {
                let frac = (p_above - ftp) / (p_above - p_below);
                let log_t = (w_above as f64).ln()
                    + frac * ((w_below as f64).ln() - (w_above as f64).ln());
                return Some(log_t.exp().round().clamp(w_above as f64, w_below as f64) as u64);
            }
        }
        Some(w_above as u64)
    });

    Ok(FtpTteEstimate {
        estimated_ftp_watts,
        estimated_tte_sec,
        basis,
        basis_window_sec,
        basis_peak_watts,
    })
}
