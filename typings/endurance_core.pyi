"""Type surface of the compiled Rust core (PyO3, abi3-py313)."""

from collections.abc import Sequence
from typing import Literal, NotRequired, TypedDict

__version__: str

def core_version() -> str:
    """Return the semantic version of the compiled Rust core."""
    ...

type Sport = Literal["swimming", "cycling", "running"]

class TrackPoint(TypedDict):
    timestamp_offset_sec: int | None
    lat: float | None
    lon: float | None
    altitude_m: float | None
    heart_rate_bpm: float | None
    power_watts: float | None
    cadence_rpm: float | None
    speed_mps: float | None
    temperature_c: float | None

class Summary(TypedDict):
    start_unix_sec: int | None
    duration_sec: float | None
    distance_m: float | None

class Leg(Summary):
    sport: str | None

class ParsedActivity(TypedDict):
    sha256: str
    sport: str | None
    session: Summary
    legs: list[Leg]
    laps: list[Summary]
    points: list[TrackPoint]
    untimed_points: list[TrackPoint]

class PrivacyZone(TypedDict):
    lat: float
    lon: float
    radius_m: float

class SwimTarget(TypedDict):
    css_offset_sec: int

class Distance(TypedDict):
    kind: Literal["distance"]
    meters: int
    target: NotRequired[SwimTarget | None]
    notes: NotRequired[str]

class TimeStep(TypedDict):
    kind: Literal["time"]
    seconds: int
    power_watts: NotRequired[int]
    power_watts_high: NotRequired[int]
    notes: NotRequired[str]

class RestStep(TypedDict):
    kind: Literal["rest"]
    seconds: int

type TimedStep = TimeStep | RestStep

class Repeat(TypedDict):
    kind: Literal["repeat"]
    count: int
    steps: Sequence[WorkoutStep]

type WorkoutStep = Distance | TimeStep | RestStep | Repeat

class DecodedStep(TypedDict):
    step: WorkoutStep
    rest_duration_sec: int | None

class DecodedWorkout(TypedDict):
    name: str
    sport: Sport
    planned_distance_meters: int | None
    steps: list[DecodedStep]

class PowerStep(TypedDict):
    duration_sec: int
    fraction_ftp: float

type Channel = Sequence[float | None]

class Streams(TypedDict, total=False):
    sport: Sport
    power_watts: Channel
    speed_mps: Channel
    grade: Channel
    heart_rate_bpm: Channel

class Thresholds(TypedDict, total=False):
    ftp_watts: float | None
    threshold_speed_mps: float | None
    css_mps: float | None
    resting_hr_bpm: float | None
    max_hr_bpm: float | None
    threshold_hr_bpm: float | None
    banister_model: Literal["male", "female"]
    cp_watts: float | None
    w_prime_j: float | None
    mass_kg: float | None
    durability_kj_kg: float | None
    durability_window_sec: int | None

class Metrics(TypedDict):
    np_watts: float | None
    intensity_factor: float | None
    tss: float | None
    ngp_sec_km: float | None
    rtss: float | None
    stss: float | None
    trimp: float | None
    hrtss: float | None
    mmp_watts: tuple[float | None, ...]
    mmp_extended_watts: tuple[float | None, ...]
    mmpace_sec_km: tuple[float | None, ...]
    power_zones_sec: tuple[int, ...] | None
    hr_zones_sec: tuple[int, ...] | None
    w_bal_j: list[float | None] | None
    decoupling_pct: float | None
    durability_pct: float | None

class EfPoint(TypedDict):
    day_offset: int
    ef: float

class EfTrend(TypedDict):
    window_4w_median: float | None
    window_12w_median: float | None
    band_low: float | None
    band_high: float | None
    delta_pct: float | None
    sample_count_4w: int
    sample_count_12w: int
    verdict: Literal["rising", "flat", "falling", "insufficient_data"]

class FtpTteEstimate(TypedDict):
    estimated_ftp_watts: float | None
    estimated_tte_sec: int | None
    basis: Literal["peak20m", "peak60m", "cp_model", "manual_only", "none"]
    basis_window_sec: int | None
    basis_peak_watts: float | None

class PmcDay(TypedDict):
    ctl: float | None
    atl: float | None
    tsb: float | None

class Interval(TypedDict):
    start_sec: int
    end_sec: int
    work: bool

type StepComplianceStatus = Literal["hit", "partial", "missed", "no_data"]
type ComplianceBand = Literal["on_plan", "partial", "off_plan"]

class PlannedComplianceStep(TypedDict):
    duration_sec: int
    target_low: NotRequired[float | None]
    target_high: NotRequired[float | None]
    is_work: NotRequired[bool]
    zone: NotRequired[int | None]

class StepCompliance(TypedDict):
    index: int
    duration_sec: int
    measured_sec: int
    in_target_sec: int
    in_target_pct: float | None
    step_score_pct: float | None
    mean_value: float | None
    zone: int | None
    is_work: bool
    status: StepComplianceStatus

class WorkoutCompliance(TypedDict):
    overall_pct: float | None
    duration_pct: float | None
    target_pct: float | None
    planned_duration_sec: int | None
    actual_duration_sec: int | None
    duration_delta_sec: int | None
    work_intervals_total: int
    work_intervals_hit: int | None
    work_intervals_partial: int | None
    alignment_shift_sec: int
    band: ComplianceBand | None
    steps: list[StepCompliance]

def decode_activity_bytes(data: bytes, format: str) -> ParsedActivity: ...
def encode_fit_workout(
    name: str, sport: Sport, steps: Sequence[WorkoutStep], *, created_unix_sec: int | None = None
) -> bytes: ...
def decode_fit_workout(data: bytes) -> DecodedWorkout: ...
def haversine_m(lat1: float, lon1: float, lat2: float, lon2: float) -> float: ...
def clip_track_points(
    points: Sequence[TrackPoint], zones: Sequence[PrivacyZone]
) -> list[TrackPoint]: ...
def export_zwo(name: str, steps: Sequence[PowerStep]) -> str: ...
def export_erg(name: str, steps: Sequence[PowerStep], ftp_watts: float) -> str: ...
def export_mrc(name: str, steps: Sequence[PowerStep]) -> str: ...
def export_ics(
    uid: str, name: str, start_unix_sec: int, duration_sec: int, stamp_unix_sec: int
) -> str: ...
def compute_activity_metrics(streams: Streams, thresholds: Thresholds) -> Metrics: ...
def compute_pmc_series(
    loads: Channel, initial_ctl: float = ..., initial_atl: float = ...
) -> list[PmcDay]: ...
def detect_intervals(samples: Channel, threshold: float) -> list[Interval]: ...
def compute_mmp_curve(samples: Channel, windows_sec: Sequence[int]) -> list[float | None]: ...
def compute_power_zones_7(
    power_watts: Channel, ftp_watts: float | None
) -> list[int] | None: ...
def compute_hr_zones_5(
    heart_rate_bpm: Channel, max_hr_bpm: float | None, threshold_hr_bpm: float | None
) -> list[int] | None: ...
def compute_ef_trend(points: Sequence[EfPoint]) -> EfTrend: ...
def estimate_ftp_tte(
    windows_sec: Sequence[int],
    mmp_watts: Sequence[float | None],
    confirmed_ftp_watts: float | None = ...,
) -> FtpTteEstimate: ...
def evaluate_workout_compliance(
    steps: Sequence[PlannedComplianceStep],
    samples: Channel,
    *,
    planned_duration_sec: int | None = ...,
    actual_duration_sec: int | None = ...,
    tolerance_pct: float = ...,
) -> WorkoutCompliance: ...
