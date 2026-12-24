//! Deterministic metrics on aligned one-second samples. An empty channel is unavailable.
use crate::fit_codec::Sport;
use serde::{Deserialize, Serialize};

pub const WINDOWS_SEC: [usize; 6] = [5, 15, 60, 300, 1200, 3600];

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
    pub mmpace_sec_km: [Option<f64>; 6],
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
        mmpace_sec_km: WINDOWS_SEC.map(|w| positive(peak(&s.speed_mps, w)).map(|v| 1000. / v)),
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
