"""Opt-in local browser fixture. Run explicitly with pytest -s, stop with Ctrl+C."""

from datetime import UTC, datetime, time

import uvicorn
from test_dedup_and_multisport import gpx_track
from test_p11_journey import prepare


def test_serve(test_app, client, signup, tmp_path):
    _, headers = signup("p11")
    day = datetime.now(UTC).date()
    prepare(client, headers, day)
    track = tmp_path / "run.gpx"
    track.write_bytes(gpx_track(datetime.combine(day, time(7), UTC), 1800))
    print(f"Upload twice: {track}", flush=True)
    uvicorn.run(test_app, host="127.0.0.1", port=8000, access_log=False)
