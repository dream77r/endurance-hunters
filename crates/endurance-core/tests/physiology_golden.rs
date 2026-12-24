use endurance_core::physiology::*;

#[test]
fn steady_hour_at_ftp() {
    let streams = Streams {
        power_watts: vec![Some(250.); 3600],
        ..Default::default()
    };
    let thresholds = Thresholds {
        ftp_watts: Some(250.),
        ..Default::default()
    };
    let metrics = compute_activity_metrics(&streams, &thresholds).unwrap();
    assert_eq!(metrics.np_watts, Some(250.));
    assert_eq!(metrics.intensity_factor, Some(1.));
    assert_eq!(metrics.tss, Some(100.));
    assert_eq!(metrics.mmp_watts, [Some(250.); 6]);
}
fn near(actual: Option<f64>, expected: f64) {
    let actual = actual.expect("expected measured value");
    assert!((actual - expected).abs() < 1e-7, "{actual} != {expected}");
}

#[test]
fn missing_and_zero_are_distinct_and_peaks_never_bridge_a_dropout() {
    let empty = compute_activity_metrics(&Streams::default(), &Thresholds::default()).unwrap();
    assert!(empty.np_watts.is_none() && empty.tss.is_none() && empty.trimp.is_none());
    assert!(empty.ngp_sec_km.is_none() && empty.rtss.is_none() && empty.stss.is_none());
    assert_eq!(empty.mmp_watts, [None; 6]);
    let mut s = Streams {
        power_watts: vec![Some(0.); 30],
        ..Default::default()
    };
    let m = compute_activity_metrics(&s, &Thresholds::default()).unwrap();
    assert_eq!(m.np_watts, Some(0.));
    assert!(m.tss.is_none());
    s.power_watts = vec![
        Some(400.),
        Some(400.),
        None,
        Some(400.),
        Some(400.),
        Some(400.),
    ];
    assert_eq!(
        compute_activity_metrics(&s, &Thresholds::default())
            .unwrap()
            .mmp_watts[0],
        None
    );
    s.heart_rate_bpm = vec![Some(150.)];
    assert!(compute_activity_metrics(&s, &Thresholds::default()).is_err());
}

#[test]
fn variable_power_uses_fourth_power_of_rolling_means() {
    let s = Streams {
        power_watts: [vec![Some(0.); 30], vec![Some(300.); 30]].concat(),
        ..Default::default()
    };
    let m = compute_activity_metrics(&s, &Thresholds::default()).unwrap();
    let expected = ((0..=30).map(|i| (10. * f64::from(i)).powi(4)).sum::<f64>() / 31.).powf(0.25);
    near(m.np_watts, expected);
    assert_eq!(
        m.mmp_watts,
        [Some(300.), Some(300.), Some(150.), None, None, None]
    );
}

#[test]
fn grade_adjusted_running_and_peak_pace() {
    let mut s = Streams {
        sport: Some(endurance_core::fit_codec::Sport::Running),
        speed_mps: vec![Some(4.); 3600],
        grade: vec![Some(0.); 3600],
        ..Default::default()
    };
    let t = Thresholds {
        threshold_speed_mps: Some(4.),
        ..Default::default()
    };
    let flat = compute_activity_metrics(&s, &t).unwrap();
    near(flat.ngp_sec_km, 250.);
    near(flat.rtss, 100.);
    assert_eq!(flat.mmpace_sec_km, [Some(250.); 6]);
    s.grade.fill(Some(0.05));
    let hill = compute_activity_metrics(&s, &t).unwrap();
    near(hill.ngp_sec_km, 192.09441568593905);
    near(hill.rtss, 169.3754795066783);
    s.grade.clear();
    assert!(compute_activity_metrics(&s, &t).unwrap().rtss.is_none());
}

#[test]
fn swim_css_and_banister_scores() {
    let mut s = Streams {
        speed_mps: vec![Some(1.); 3600],
        ..Default::default()
    };
    s.speed_mps.extend([Some(0.); 20]);
    let t = Thresholds {
        css_mps: Some(1.25),
        ..Default::default()
    };
    near(compute_activity_metrics(&s, &t).unwrap().stss, 51.2);
    let hr = Streams {
        heart_rate_bpm: vec![Some(155.); 3600],
        ..Default::default()
    };
    let t = Thresholds {
        resting_hr_bpm: Some(50.),
        max_hr_bpm: Some(190.),
        threshold_hr_bpm: Some(155.),
        ..Default::default()
    };
    let m = compute_activity_metrics(&hr, &t).unwrap();
    near(m.trimp, 121.55603952950071);
    near(m.hrtss, 100.);
    assert!(m.tss.is_none());
}

#[test]
fn skiba_depletion_recovery_and_unknown_propagation() {
    let s = Streams {
        power_watts: vec![Some(350.), Some(350.), Some(150.), None, Some(150.)],
        ..Default::default()
    };
    let t = Thresholds {
        cp_watts: Some(250.),
        w_prime_j: Some(200.),
        ..Default::default()
    };
    let w = compute_activity_metrics(&s, &t).unwrap().w_bal_j.unwrap();
    assert_eq!(&w[..2], &[Some(100.), Some(0.)]);
    near(w[2], 200. * (1. - (-0.5_f64).exp()));
    assert_eq!(&w[3..], &[None, None]);
}

#[test]
fn durability_after_work_and_short_halves_without_decoupling() {
    let mut s = Streams {
        power_watts: [vec![Some(200.); 5], vec![Some(160.); 5]].concat(),
        heart_rate_bpm: vec![Some(150.); 10],
        ..Default::default()
    };
    let t = Thresholds {
        mass_kg: Some(50.),
        durability_kj_kg: Some(0.02),
        ..Default::default()
    };
    let m = compute_activity_metrics(&s, &t).unwrap();
    near(m.durability_pct, 80.);
    assert_eq!(m.decoupling_pct, None);
    s.sport = Some(endurance_core::fit_codec::Sport::Running);
    s.speed_mps = [vec![Some(4.); 5], vec![Some(3.); 5]].concat();
    let m = compute_activity_metrics(&s, &t).unwrap();
    near(m.durability_pct, 75.);
    assert_eq!(m.decoupling_pct, None);
    s.power_watts[2] = None;
    assert!(compute_activity_metrics(&s, &t)
        .unwrap()
        .durability_pct
        .is_none());
}

#[test]
fn cycling_decoupling_normalizes_power_within_each_half() {
    let mut s = Streams {
        sport: Some(endurance_core::fit_codec::Sport::Cycling),
        power_watts: [
            vec![Some(400.); 450],
            vec![Some(0.); 450],
            vec![Some(200.); 900],
        ]
        .concat(),
        heart_rate_bpm: vec![Some(150.); 1800],
        ..Default::default()
    };
    let t = Thresholds::default();
    // Both halves average 200 W. Their 30 s rolling fourth-power means yield NP 334.6093 and 200 W.
    near(
        compute_activity_metrics(&s, &t).unwrap().decoupling_pct,
        40.22880262038634,
    );
    s.power_watts.fill(Some(200.));
    s.heart_rate_bpm[900..].fill(Some(160.));
    near(
        compute_activity_metrics(&s, &t).unwrap().decoupling_pct,
        6.25,
    );
    s.heart_rate_bpm[900] = None;
    assert_eq!(
        compute_activity_metrics(&s, &t).unwrap().decoupling_pct,
        None
    );
}

#[test]
fn running_decoupling_accounts_for_grade_in_each_half() {
    let mut s = Streams {
        sport: Some(endurance_core::fit_codec::Sport::Running),
        speed_mps: vec![Some(4.); 1800],
        grade: [vec![Some(0.05); 900], vec![Some(0.); 900]].concat(),
        heart_rate_bpm: vec![Some(150.); 1800],
        ..Default::default()
    };
    let t = Thresholds::default();
    // The corresponding flat-equivalent paces are 192.0944 and 250 s/km.
    near(
        compute_activity_metrics(&s, &t).unwrap().decoupling_pct,
        23.16223372562438,
    );
    s.grade[0] = None;
    assert_eq!(
        compute_activity_metrics(&s, &t).unwrap().decoupling_pct,
        None
    );
}

#[test]
fn pmc_impulse_rest_day_and_unknown_load() {
    let days = compute_pmc_series(&[Some(100.), Some(0.), None, Some(0.)], 0., 0.).unwrap();
    near(days[0].ctl, 2.3528313347756735);
    near(days[0].atl, 13.312210024981841);
    near(days[0].tsb, 0.);
    near(days[1].tsb, -10.959378690206167);
    near(days[1].ctl, 2.3528313347756735 * (-1_f64 / 42.).exp());
    assert!(days[2].ctl.is_none() && days[2].tsb.is_some() && days[3].tsb.is_none());
}

#[test]
fn intervals_split_on_threshold_and_missing_seconds() {
    let segments = detect_intervals(
        &[
            Some(10.),
            Some(100.),
            Some(110.),
            None,
            Some(120.),
            Some(0.),
        ],
        100.,
    )
    .unwrap();
    assert_eq!(
        segments,
        [
            Interval {
                start_sec: 0,
                end_sec: 1,
                work: false
            },
            Interval {
                start_sec: 1,
                end_sec: 3,
                work: true
            },
            Interval {
                start_sec: 4,
                end_sec: 5,
                work: true
            },
            Interval {
                start_sec: 5,
                end_sec: 6,
                work: false
            },
        ]
    );
}
