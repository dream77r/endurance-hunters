"""Deterministic checks for directed GPS segments, shared by diary and community.

These checks establish consistency of a supplied trace, not who recorded it.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from math import asin, ceil, cos, dist, inf, radians, sin

Point = tuple[float, float]  # latitude and longitude in degrees
Sample = tuple[float, float, int]  # plus elapsed or absolute milliseconds
_XYZ = tuple[float, float, float]

_RADIUS = 6_371_000
_MAX_SAMPLES = 100_000
_GATE = 14  # metres from start or finish
_CORRIDOR = 15
_STEP = 8
# Maximum sustained and single-step speeds in m/s. Use the same limits for every client.
_SPEEDS = {"running": (11, 12.5), "cycling": (32, 35)}


@dataclass(frozen=True)
class Match:
    """Inclusive sample indices, wall-clock duration and nominal segment length."""

    elapsed_ms: int
    start: int
    end: int
    distance_m: int


def _xyz(lat: float, lon: float) -> _XYZ:
    # Chord distances in Earth-centred coordinates stay continuous at the date line.
    if (type(lat) not in (float, int) or type(lon) not in (float, int)
            or not -90 <= lat <= 90 or not -180 <= lon <= 180):
        raise ValueError("Invalid GPS coordinate")
    phi, theta = radians(lat), radians(lon)
    r = _RADIUS * cos(phi)
    return r * cos(theta), r * sin(theta), _RADIUS * sin(phi)


def _dense(path: list[_XYZ]) -> Iterator[_XYZ]:
    """Keep every vertex and add points between them to expose corner cuts."""
    first = path[0]
    yield first
    for last in path[1:]:
        count = ceil(dist(first, last) / _STEP)
        x, y, z = first
        for i in range(1, count):
            t = i / count
            yield x + t * (last[0] - x), y + t * (last[1] - y), z + t * (last[2] - z)
        yield last
        first = last


def _route(route: list[Point], sport: str) -> tuple[int, list[_XYZ]]:
    if (not isinstance(sport, str) or sport not in _SPEEDS
            or not isinstance(route, list) or not 2 <= len(route) <= 500
            or any(not isinstance(p, (list, tuple)) for p in route)):
        raise ValueError("Invalid segment sport or point count")
    vertices = [_xyz(lat, lon) for lat, lon in route]
    length = 0.0
    for i, pos in enumerate(vertices[1:], 1):
        chord = dist(vertices[i - 1], pos)
        # At 2 km the chord is at most 8 cm below the spherical surface.
        # Require explicit intermediate waypoints on longer straights.
        if not 0.5 <= chord <= 2000 or (i >= 2 and dist(pos, vertices[i - 2]) < 1):
            raise ValueError("Invalid segment leg")
        length += 2 * _RADIUS * asin(chord / (2 * _RADIUS))
    if not 200 - 1e-6 <= length <= 50_000 + 1e-6 or dist(vertices[0], vertices[-1]) < 40:
        raise ValueError("Invalid segment length or overlapping gates")
    checkpoints = list(_dense(vertices))
    travelled = 0.0
    for a, b in zip(checkpoints, checkpoints[1:], strict=False):
        travelled += dist(a, b)
        if ((travelled > 40 and dist(b, vertices[0]) < _GATE)
                or (length - travelled > 40 and dist(b, vertices[-1]) < _GATE)):
            raise ValueError("Segment crosses its own start or finish")
    return round(length), checkpoints


def route_length(route: list[Point], sport: str) -> int:
    """Validate a 200 m to 50 km open segment and return rounded great-circle metres."""
    return _route(route, sport)[0]


def _gate_distance(pos: _XYZ, gate: _XYZ, inner: _XYZ) -> float:
    """Distance to a possible timing fix, allowing at most 4 m of lost course."""
    distance = dist(pos, gate)
    if distance > _GATE:
        return inf
    # Project onto the first/last leg. Lateral GPS jitter can otherwise hide
    # a late start or an early finish by inflating the total measured distance.
    leg = dist(gate, inner)
    inward = (distance**2 + leg**2 - dist(pos, inner)**2) / (2 * leg)
    return distance if inward <= 4 else inf


def _passes(points: list[_XYZ], route: list[_XYZ]) -> Iterator[tuple[int, int]]:
    """Pair non-overlapping visits. Time from the nearest fixes, not the gate edges."""
    first, last = route[0], route[-1]
    start = finish = None
    at_start = False
    for i, pos in enumerate(points):
        to_start = _gate_distance(pos, first, route[1])
        to_finish = _gate_distance(pos, last, route[-2])
        if start is not None and finish is not None and to_finish > _GATE:
            yield start, finish
            start = finish = None
        if to_start <= _GATE:
            if not at_start or start is None or to_start <= dist(points[start], first):
                start = i
        elif (start is not None and to_finish <= _GATE
              and (finish is None or to_finish < dist(points[finish], last))):
            finish = i
        at_start = to_start <= _GATE
    if start is not None and finish is not None:
        yield start, finish


def _plausible(
    points: list[_XYZ], times: list[int], start: int, end: int, length: int, sport: str,
) -> bool:
    sustained, peak = _SPEEDS[sport]
    if length * 1000 > sustained * (times[end] - times[start]):
        return False
    travelled = 0.0
    left = start
    for i in range(start + 1, end + 1):
        step = dist(points[i - 1], points[i])
        dt = times[i] - times[i - 1]
        if dt > 10_000 or step > 60 or step * 1000 > peak * dt:
            return False
        travelled += step
        # Use displacement over at least six seconds to avoid accumulating GPS noise.
        while times[i] - times[left + 1] >= 6000:
            left += 1
        elapsed = times[i] - times[left]
        if elapsed >= 6000 and dist(points[left], points[i]) > sustained * elapsed / 1000 + 4:
            return False
    return travelled >= length * 0.97


def _follows(route: list[_XYZ], path: list[_XYZ]) -> bool:
    """Discrete Fréchet decision on densified polylines, with a bounded frontier.

    At each fix the trace may stay at a reachable checkpoint or advance to the
    next one. It may then cover contiguous checkpoints inside the same disk.
    Neither a detour by the rider nor a skipped route vertex can be ignored.
    """
    reachable = {0}
    # Candidate windows are disjoint. Bound work linearly even for a malicious
    # course folding thousands of times inside a single GPS tolerance disk.
    budget = 64 * len(path)
    for pos in _dense(path):
        previous, reachable = reachable, set[int]()
        for j in previous:
            if dist(pos, route[j]) <= _CORRIDOR:
                reachable.add(j)
            j += 1
            while j < len(route) and j not in reachable and dist(pos, route[j]) <= _CORRIDOR:
                reachable.add(j)
                j += 1
        budget -= len(reachable)
        if not reachable or budget < 0:
            return False
    return len(route) - 1 in reachable


def match(route: list[Point], samples: list[Sample], sport: str) -> Match:
    """Return the fastest complete pass, preferring the earliest on equal times.

    The exact slice inclusive of start and end is independently replayable with
    timestamps rebased to zero. Bad inputs or no valid passage raise ValueError.
    """
    length, checkpoints = _route(route, sport)
    if (not isinstance(samples, list) or not 2 <= len(samples) <= _MAX_SAMPLES
            or any(not isinstance(sample, (list, tuple)) for sample in samples)):
        raise ValueError("Invalid trace size")
    points: list[_XYZ] = []
    times: list[int] = []
    for lat, lon, timestamp in samples:
        if (type(timestamp) is not int or not 0 <= timestamp < 2**63
                or (times and timestamp <= times[-1])):
            raise ValueError("Invalid trace time")
        times.append(timestamp)
        points.append(_xyz(lat, lon))
    best = None
    for start, end in _passes(points, checkpoints):
        elapsed = times[end] - times[start]
        if best is not None and elapsed >= best.elapsed_ms:
            continue
        if (_plausible(points, times, start, end, length, sport)
                and _follows(checkpoints, points[start:end + 1])):
            best = Match(elapsed, start, end, length)
    if best is None:
        raise ValueError("No complete segment passage")
    return best
