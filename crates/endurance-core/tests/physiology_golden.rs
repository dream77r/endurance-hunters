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

#[test]
fn extended_mmp_curve_covers_1s_to_90m_and_respects_gaps() {
    let mut power = vec![Some(200.); 5400];
    power[10] = Some(900.);
    power[2000] = None;
    let curve = compute_mmp_curve(&power, &EXTENDED_WINDOWS_SEC).unwrap();
    assert_eq!(curve.len(), 13);
    near(curve[0], 900.); // 1s
    near(curve[1], 340.); // 5s: (900 + 4*200) / 5
    near(curve[9], (1199. * 200. + 900.) / 1200.); // 20m includes 900W spike in [0..2000)
    near(curve[10], 200.); // 40m (2400s) fits in [2001..5400)
    assert_eq!(curve[11], None); // 60m broken by gap at 2000
    assert_eq!(curve[12], None); // 90m broken by gap at 2000

    let full = vec![Some(220.); 5400];
    let full_curve = compute_mmp_curve(&full, &EXTENDED_WINDOWS_SEC).unwrap();
    assert_eq!(full_curve, vec![Some(220.); 13]);
    assert!(compute_mmp_curve(&full, &[0, 5]).is_err());
    assert!(compute_mmp_curve(&[Some(-1.)], &[1]).is_err());
}

#[test]
fn cycling_power_zones_7_boundaries_and_missing_inputs() {
    let samples = vec![
        Some(100.), // 50% -> Z1
        None,       // skipped
        Some(110.), // 55% -> Z2
        Some(150.), // 75% -> Z2
        Some(152.), // 76% -> Z3
        Some(180.), // 90% -> Z3
        Some(200.), // 100% -> Z4
        Some(210.), // 105% -> Z4
        Some(230.), // 115% -> Z5
        Some(260.), // 130% -> Z6
        Some(300.), // 150% -> Z6
        Some(310.), // 155% -> Z7
    ];
    let zones = compute_power_zones_7(&samples, Some(200.)).unwrap();
    assert_eq!(zones, Some([1, 2, 2, 2, 1, 2, 1]));
    assert_eq!(compute_power_zones_7(&samples, None).unwrap(), None);
    assert_eq!(compute_power_zones_7(&samples, Some(0.)).unwrap(), None);
    assert_eq!(compute_power_zones_7(&[None, None], Some(200.)).unwrap(), None);
    assert!(compute_power_zones_7(&[Some(-5.)], Some(200.)).is_err());
}

#[test]
fn hr_zones_5_prefer_lthr_and_fallback_to_hrmax() {
    let hr = vec![
        Some(130.), // 76.5% LTHR -> Z1
        None,
        Some(145.), // 85.3% LTHR -> Z2
        Some(155.), // 91.2% LTHR -> Z3
        Some(165.), // 97.1% LTHR -> Z4
        Some(172.), // 101.2% LTHR -> Z5
    ];
    assert_eq!(
        compute_hr_zones_5(&hr, Some(190.), Some(170.)).unwrap(),
        Some([1, 1, 1, 1, 1])
    );
    let hr_max_only = vec![
        Some(110.), // 55% HRmax -> Z1
        Some(130.), // 65% -> Z2
        Some(150.), // 75% -> Z3
        Some(170.), // 85% -> Z4
        Some(190.), // 95% -> Z5
    ];
    assert_eq!(
        compute_hr_zones_5(&hr_max_only, Some(200.), None).unwrap(),
        Some([1, 1, 1, 1, 1])
    );
    assert_eq!(compute_hr_zones_5(&hr, None, None).unwrap(), None);
    assert_eq!(compute_hr_zones_5(&[None], Some(190.), Some(170.)).unwrap(), None);
}

#[test]
fn ef_trend_detects_rising_flat_falling_and_insufficient_data() {
    let rising = vec![
        EfPoint { day_offset: -70, ef: 1.40 },
        EfPoint { day_offset: -60, ef: 1.42 },
        EfPoint { day_offset: -45, ef: 1.44 },
        EfPoint { day_offset: -35, ef: 1.45 },
        EfPoint { day_offset: -15, ef: 1.56 },
        EfPoint { day_offset: -5, ef: 1.60 },
    ];
    let r = compute_ef_trend(&rising).unwrap();
    assert_eq!(r.verdict, EfVerdict::Rising);
    assert_eq!(r.sample_count_4w, 2);
    assert_eq!(r.sample_count_12w, 6);
    assert!(r.band_low.is_some() && r.band_high.is_some());
    assert!(r.delta_pct.unwrap() > 2.0);

    let falling = vec![
        EfPoint { day_offset: -70, ef: 1.60 },
        EfPoint { day_offset: -50, ef: 1.58 },
        EfPoint { day_offset: -35, ef: 1.56 },
        EfPoint { day_offset: -10, ef: 1.40 },
        EfPoint { day_offset: -2, ef: 1.38 },
    ];
    assert_eq!(compute_ef_trend(&falling).unwrap().verdict, EfVerdict::Falling);

    let flat = vec![
        EfPoint { day_offset: -70, ef: 1.50 },
        EfPoint { day_offset: -50, ef: 1.51 },
        EfPoint { day_offset: -30, ef: 1.49 },
        EfPoint { day_offset: -10, ef: 1.50 },
        EfPoint { day_offset: -3, ef: 1.51 },
    ];
    assert_eq!(compute_ef_trend(&flat).unwrap().verdict, EfVerdict::Flat);

    let sparse = vec![EfPoint { day_offset: -5, ef: 1.50 }];
    let s = compute_ef_trend(&sparse).unwrap();
    assert_eq!(s.verdict, EfVerdict::InsufficientData);
    assert_eq!(s.band_low, None);
    assert!(compute_ef_trend(&[EfPoint { day_offset: 0, ef: 0. }]).is_err());
}

#[test]
fn ftp_and_tte_estimate_uses_20m_60m_cp_and_handles_missing() {
    let est = estimate_ftp_tte(
        &[300, 1200, 2400, 3600],
        &[Some(320.), Some(280.), Some(268.), Some(250.)],
        None,
    )
    .unwrap();
    assert_eq!(est.basis, FtpBasis::Peak20m);
    near(est.estimated_ftp_watts, 266.0);
    assert_eq!(est.basis_window_sec, Some(1200));
    near(est.basis_peak_watts, 280.0);
    // 266W sits between 2400s (268W) and 3600s (250W)
    let tte = est.estimated_tte_sec.unwrap();
    assert!((2400..=3600).contains(&tte), "tte={tte}");

    let est_cp = estimate_ftp_tte(&[300, 600], &[Some(320.), Some(290.)], None).unwrap();
    assert_eq!(est_cp.basis, FtpBasis::CpModel);
    near(est_cp.estimated_ftp_watts, 260.0);

    let empty = estimate_ftp_tte(&[300, 1200], &[None, None], None).unwrap();
    assert_eq!(empty.basis, FtpBasis::None);
    assert_eq!(empty.estimated_ftp_watts, None);
    assert_eq!(empty.estimated_tte_sec, None);

    let manual = estimate_ftp_tte(&[300, 1200], &[None, None], Some(250.)).unwrap();
    assert_eq!(manual.basis, FtpBasis::ManualOnly);
    assert_eq!(manual.estimated_ftp_watts, None);
    assert_eq!(manual.estimated_tte_sec, None);
}
