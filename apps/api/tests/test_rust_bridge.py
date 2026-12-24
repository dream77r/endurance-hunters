import hashlib
import xml.etree.ElementTree as ET

import endurance_core as core
import pytest


def test_gpx_hash_and_sensor_gaps() -> None:
    data = b"""<gpx><trk><type>running</type><trkseg>
      <trkpt lat="51" lon="1"><time>2026-01-02T00:00:00Z</time></trkpt>
      <trkpt lat="52" lon="1"><time>2026-01-02T00:00:02Z</time></trkpt>
      </trkseg></trk></gpx>"""
    activity = core.decode_activity_bytes(data, "gpx")
    assert activity["sha256"] == hashlib.sha256(data).hexdigest()
    assert [point["lat"] for point in activity["points"]] == [51, None, 52]
    assert activity["points"][0]["power_watts"] is None


def test_fit_repeat_roundtrip_and_invalid_file() -> None:
    steps: list[core.WorkoutStep] = [
        {
            "kind": "repeat",
            "count": 8,
            "steps": [
                {"kind": "distance", "meters": 100, "target": {"css_offset_sec": -2}},
                {"kind": "rest", "seconds": 20},
            ],
        }
    ]
    data = core.encode_fit_workout("8x100", "swimming", steps)
    assert data == core.encode_fit_workout("8x100", "swimming", steps)
    dated = core.encode_fit_workout("8x100", "swimming", steps, created_unix_sec=1_700_000_000)
    assert dated != data
    assert core.decode_fit_workout(dated) == core.decode_fit_workout(data)
    with pytest.raises(ValueError, match="creation time"):
        core.encode_fit_workout("8x100", "swimming", steps, created_unix_sec=-1)
    workout = core.decode_fit_workout(data)
    assert workout["name"] == "8x100"
    assert workout["planned_distance_meters"] == 800
    assert workout["steps"] == [{"step": steps[0], "rest_duration_sec": 20}]
    with pytest.raises(ValueError):
        core.decode_fit_workout(data[:-1])


def test_privacy_works_with_imported_track_and_no_invented_times() -> None:
    data = (
        b'<gpx><trk><trkseg><trkpt lat="0" lon="0"/><trkpt lat="0" lon="1"/></trkseg></trk></gpx>'
    )
    activity = core.decode_activity_bytes(data, ".gpx")
    assert activity["session"]["duration_sec"] is None
    assert activity["points"] == []
    retained = core.clip_track_points(
        activity["untimed_points"], [{"lat": 0, "lon": 0, "radius_m": 100}]
    )
    assert len(retained) == 1
    assert retained[0]["timestamp_offset_sec"] is None
    assert retained[0]["lon"] == 1
    assert core.haversine_m(0, 0, 0, 1) == pytest.approx(111195, abs=1)


def test_trainer_and_calendar_exports() -> None:
    steps: list[core.PowerStep] = [{"duration_sec": 90, "fraction_ftp": 0.8}]
    workout = ET.fromstring(core.export_zwo("Test & ride", steps))
    assert workout.findtext("name") == "Test & ride"
    assert workout.find("workout/SteadyState[@Duration='90'][@Power='0.8']") is not None
    assert "1.500000\t200.000" in core.export_erg("Test", steps, 250)
    assert "1.500000\t80.000" in core.export_mrc("Test", steps)
    assert "DTSTART:19700101T000000Z\r\n" in core.export_ics("id", "Test", 0, 90, 0)


def test_xml_rejects_second_root() -> None:
    malformed = b"<gpx><trk><trkseg><trkpt lat='0' lon='0'/></trkseg></trk></gpx><second-root/>"
    with pytest.raises(ValueError):
        core.decode_activity_bytes(malformed, "gpx")


def test_fit_workout_power_range_roundtrip() -> None:
    from endurance_api.services import workout_dsl

    parsed = workout_dsl.parse_workout("45m 150-170W", "cycling")
    steps = workout_dsl.to_core_steps(parsed.steps)
    data = core.encode_fit_workout("Range", "cycling", steps)  # type: ignore[arg-type]
    decoded = core.decode_fit_workout(data)
    assert decoded["steps"] == [{
        "step": {
            "kind": "time",
            "seconds": 2700,
            "power_watts": 150,
            "power_watts_high": 170,
            "notes": "Power 150-170W",
        },
        "rest_duration_sec": None,
    }]
