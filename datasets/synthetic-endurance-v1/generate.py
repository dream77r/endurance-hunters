"""Deterministic generator for synthetic GPX, TCX and ZWO files from athletes.json."""

import argparse
import json
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def make_gpx(name: str, sport: str, start_iso: str, points: int, step_sec: int, base_lat: float, base_lon: float) -> str:
    start = datetime.fromisoformat(start_iso).replace(tzinfo=timezone.utc)
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<gpx version="1.1" creator="Endurance Hunters Synthetic Dataset" xmlns="http://www.topografix.com/GPX/1/1">',
        f"  <trk><name>{name}</name><type>{sport}</type><trkseg>",
    ]
    for i in range(points):
        lat = base_lat + i * 0.00045
        lon = base_lon + math.sin(i / 8.0) * 0.0003
        ele = 120.0 + math.sin(i / 5.0) * 12.0
        ts = (start + timedelta(seconds=i * step_sec)).strftime("%Y-%m-%dT%H:%M:%SZ")
        lines.append(f'    <trkpt lat="{lat:.7f}" lon="{lon:.7f}"><ele>{ele:.1f}</ele><time>{ts}</time></trkpt>')
    lines.extend(["  </trkseg></trk>", "</gpx>", ""])
    return "\n".join(lines)


def make_tcx(sport: str, start_iso: str, points: int, step_sec: int, hr_base: int | None, power_base: int | None) -> str:
    start = datetime.fromisoformat(start_iso).replace(tzinfo=timezone.utc)
    tcx_sport = "Running" if sport == "Run" else "Biking" if sport == "Bike" else "Other"
    total_sec = max(1, (points - 1) * step_sec)
    lines = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">',
        f'  <Activities><Activity Sport="{tcx_sport}"><Id>{start.strftime("%Y-%m-%dT%H:%M:%SZ")}</Id>',
        f'    <Lap StartTime="{start.strftime("%Y-%m-%dT%H:%M:%SZ")}"><TotalTimeSeconds>{total_sec:.1f}</TotalTimeSeconds>',
        '      <DistanceMeters>5000.0</DistanceMeters><Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod><Track>',
    ]
    for i in range(points):
        ts = (start + timedelta(seconds=i * step_sec)).strftime("%Y-%m-%dT%H:%M:%SZ")
        hr = f"<HeartRateBpm><Value>{hr_base + (i % 7)}</Value></HeartRateBpm>" if hr_base is not None else ""
        pwr = (
            f'<Extensions><TPX xmlns="http://www.garmin.com/xmlschemas/ActivityExtension/v2">'
            f"<Watts>{power_base + (i % 15)}</Watts></TPX></Extensions>"
            if power_base is not None
            else ""
        )
        lines.append(f"        <Trackpoint><Time>{ts}</Time>{hr}{pwr}</Trackpoint>")
    lines.extend(["      </Track></Lap>", "  </Activity></Activities>", "</TrainingCenterDatabase>", ""])
    return "\n".join(lines)


def make_zwo(name: str, steps: list[tuple[int, float]]) -> str:
    body = "\n".join(f'    <SteadyState Duration="{dur}" Power="{pwr:.2f}"/>' for dur, pwr in steps)
    return (
        "<workout_file>\n"
        "  <author>Endurance Hunters Synthetic Dataset</author>\n"
        f"  <name>{name}</name>\n"
        "  <sportType>bike</sportType>\n"
        "  <workout>\n"
        f"{body}\n"
        "  </workout>\n"
        "</workout_file>\n"
    )


def generate(output_dir: Path) -> list[Path]:
    data = json.loads((ROOT / "athletes.json").read_text("utf-8"))
    output_dir.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for idx, athlete in enumerate(data["athletes"]):
        aid = athlete["id"]
        first = athlete["completed_activities"][0]
        gpx_path = output_dir / f"{aid}-sample.gpx"
        gpx_path.write_text(
            make_gpx(f"{aid} sample", athlete["sport"], f"{first['date']}T07:00:00", 20, 30, 50.0 + idx, 10.0 + idx),
            "utf-8",
        )
        tcx_path = output_dir / f"{aid}-sample.tcx"
        tcx_path.write_text(
            make_tcx(
                first["sport"],
                f"{first['date']}T07:00:00",
                20,
                30,
                first.get("avg_hr"),
                first.get("avg_power_w"),
            ),
            "utf-8",
        )
        written.extend([gpx_path, tcx_path])
    zwo_path = output_dir / "cyclist-granfondo-sweetspot.zwo"
    zwo_path.write_text(
        make_zwo("Gran Fondo Sweet Spot", [(600, 0.55), (720, 0.88), (240, 0.55), (720, 0.88), (300, 0.50)]),
        "utf-8",
    )
    written.append(zwo_path)
    return written


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Output directory for generated synthetic files")
    for path in generate(parser.parse_args().output):
        print(path)
