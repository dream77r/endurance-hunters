import endurance_core as core
import pytest


def test_hour_at_ftp_and_missing_threshold() -> None:
    streams: core.Streams = {"power_watts": [250.0] * 3600}
    metrics = core.compute_activity_metrics(streams, {"ftp_watts": 250.0})
    assert metrics["tss"] == 100.0
    assert core.compute_activity_metrics(streams, {})["tss"] is None


def test_missing_samples_preserve_time_and_unknown_loads() -> None:
    assert core.detect_intervals([120, 120, None, 10], 100) == [
        {"start_sec": 0, "end_sec": 2, "work": True},
        {"start_sec": 3, "end_sec": 4, "work": False},
    ]
    days = core.compute_pmc_series([100.0, 0.0, None], initial_ctl=10, initial_atl=5)
    assert days[0]["tsb"] == 5
    assert days[-1]["ctl"] is None
    metrics = core.compute_activity_metrics(
        {"power_watts": [200, None, 50]}, {"cp_watts": 100, "w_prime_j": 200}
    )
    assert metrics["w_bal_j"] == [100, None, None]
    assert metrics["mmp_watts"] == (None,) * 6
    assert metrics["trimp"] is None


def test_unaligned_sensor_streams_are_rejected() -> None:
    with pytest.raises(ValueError, match="lengths"):
        core.compute_activity_metrics({"power_watts": [100, 110], "speed_mps": [4]}, {})
