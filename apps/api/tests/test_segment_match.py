"""Synthetic GPS tracks. Coordinates in these fixtures are in metres near the equator."""

from math import degrees, inf, nan

import pytest

from endurance_api.services.segment_match import Match, Point, Sample, match, route_length


def point(east: float, north: float = 0) -> Point:
    return degrees(north / 6_371_000), degrees(east / 6_371_000)


def track(path: list[Point], step_ms: int = 1_000) -> list[Sample]:
    return [(*pos, i * step_ms) for i, pos in enumerate(path)]


ROAD = [point(0), point(300)]
OUT = [point(i) for i in range(0, 301, 5)]


@pytest.mark.parametrize("sport", ["running", "cycling"])
def test_fastest_directed_pass_and_independent_recheck(sport: str):
    # The return journey has the same end points but is not an attempt.
    slow = track(OUT + OUT[-2::-1], 2000)
    samples = slow[:-1] + [(lat, lon, slow[-1][2] + t) for lat, lon, t in track(OUT)]
    samples.append((*point(305), samples[-1][2] + 1000))
    result = match(ROAD, samples, sport)
    assert result == Match(elapsed_ms=60_000, start=120, end=180, distance_m=300)
    clipped = [(lat, lon, t - samples[result.start][2])
               for lat, lon, t in samples[result.start:result.end + 1]]
    assert match(ROAD, clipped, sport) == Match(60_000, 0, 60, 300)
    assert match(ROAD[::-1], samples, sport) == Match(120_000, 60, 120, 300)
    with pytest.raises(ValueError):
        match(ROAD, track(OUT[::-1]), sport)


def test_track_can_extend_beyond_both_ends_and_pause_within():
    # Noise and stops count towards elapsed time. Distance is the route length.
    noisy = [point(i * 5, -2 if i % 2 else 2) for i in range(-10, 71)]
    samples = track(noisy[:25] + [noisy[25]] * 5 + noisy[25:])
    assert match(ROAD, samples, "running") == Match(65_000, 10, 75, 300)


def test_antimeridian_and_length_limits():
    assert route_length([point(0), point(200)], "running") == 200
    assert route_length([point(2000 * i) for i in range(26)], "cycling") == 50_000
    across = [(0.0, 179.9985 + i / 20_000 - (360 if i >= 30 else 0)) for i in range(61)]
    route = [across[0], across[-1]]
    assert route_length(route, "running") == 334
    assert match(route, track(across), "running") == Match(60_000, 0, 60, 334)


@pytest.mark.parametrize("route", [
    [], [point(0)], [point(0), point(199.9)], [point(0), point(2001)],
    [point(0), point(0), point(300)], [point(0), point(200), point(30)],
    [point(0), point(150), point(0), point(300)],
    [point(i) for i in range(501)],
    [point(2000 * i) for i in range(26)] + [point(50_001)],
    [(91, 1), (91, 1.003)], [(1, 181), (1, 181.003)],
    [point(0), (nan, 0)], [(0, inf), point(0)],
])
def test_reject_unusable_routes(route):
    with pytest.raises(ValueError):
        route_length(route, "running")


def test_reject_unknown_sports_and_excessive_samples():
    with pytest.raises(ValueError):
        route_length(ROAD, "swimming")
    with pytest.raises(ValueError):
        match(ROAD, track(OUT), "car")
    with pytest.raises(ValueError):
        match(ROAD, track([point(0)] * 100_001), "running")


def test_reject_a_shortcut_and_extra_detours_even_matching_distance():
    # Opposite sides of the same rectangle share start, end and path length.
    route = [point(0), point(150), point(150, 150)]
    along = [point(i) for i in range(0, 150, 5)] + [point(150, i) for i in range(0, 151, 5)]
    assert match(route, track(along), "running") == Match(60_000, 0, 60, 300)
    for path in (
        [point(i, i) for i in range(0, 151, 5)],
        [(lon, lat) for lat, lon in along],
        along[:23] + along[23:13:-1] + along[14:],
        along[:23] + along[37:],
    ):
        with pytest.raises(ValueError):
            match(route, track(path, 5000), "running")


def test_reject_out_of_order_visits_to_route_vertices():
    # Swapping two branches does not change the set of locations or total distance.
    first = [point(150, i) for i in range(0, 101, 5)]
    second = [point(150, -i) for i in range(0, 101, 5)]
    north = first + first[-2:0:-1]
    south = second + second[-2:0:-1]
    route = [point(0), point(150), point(150, 100), point(150, -100), point(150), point(300)]
    assert match(route, track(OUT[:30] + north + south + OUT[30:]), "running").distance_m == 700
    with pytest.raises(ValueError):
        match(route, track(OUT[:30] + south + north + OUT[30:]), "running")


@pytest.mark.parametrize("replace", [
    (nan, 0, 30_000), (91, 0, 30_000), (0, -182, 30_000),
    (*point(150), 29_000), (*point(150), 28_000), (*point(150), 30_000.5),
    (*point(150), True), (*point(150), -1), (*point(230), 30_000),
])
def test_reject_invalid_gps_clock_or_jump(replace):
    samples = track(OUT)
    samples[30] = replace
    with pytest.raises(ValueError):
        match(ROAD, samples, "running")


def test_missing_samples_and_unrealistic_speed():
    gap = [(lat, lon, t + (10_000 if t >= 30_000 else 0)) for lat, lon, t in track(OUT)]
    jump = track(OUT[:20] + OUT[32:], 5000)
    for samples in (gap, jump, track(OUT, 100)):
        with pytest.raises(ValueError):
            match(ROAD, samples, "cycling")
    # 12 m/s fits the instantaneous cap, but is excessive for the full running effort.
    fast = track([point(i) for i in range(0, 301, 12)])
    with pytest.raises(ValueError):
        match(ROAD, fast, "running")
    assert match(ROAD, fast, "cycling").elapsed_ms == 25_000
    # A slow opening must not legitimize a sustained over-speed interval.
    varying = track([point(i) for i in range(0, 180, 4)] + [point(i) for i in range(180, 301, 12)])
    with pytest.raises(ValueError):
        match(ROAD, varying, "running")


def test_bad_first_attempt_does_not_disqualify_a_later_pass():
    samples = track(OUT[:20] + OUT[32:] + OUT[-2:0:-1] + OUT)
    assert match(ROAD, samples, "running").elapsed_ms == 60_000


def test_sideways_noise_does_not_allow_trimming_the_start_and_finish():
    # Zig-zag noise can raise the summed distances above 300 m without crossing the gates.
    clipped = [point(10 + 5 * i, (-1) ** i * 2) for i in range(57)]
    with pytest.raises(ValueError):
        match(ROAD, track(clipped), "running")
    # The same lateral uncertainty remains acceptable if the full distance was covered.
    across = [point(-10 + 5 * i, (-1) ** i * 2) for i in range(65)]
    assert match(ROAD, track(across), "running") == Match(60_000, 2, 62, 300)


@pytest.mark.parametrize("bad", [None, "123", [None, None], [{}], [0, 1], [True, False]])
def test_malformed_inputs_always_signal_a_validation_error(bad):
    with pytest.raises(ValueError):
        route_length(bad, "running")
    with pytest.raises(ValueError):
        match(ROAD, bad, "running")
