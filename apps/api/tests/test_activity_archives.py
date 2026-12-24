import gzip
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from fastapi.testclient import TestClient

ARCHIVE = "/api/v1/activities/import-archive"
FIXTURE = Path(__file__).parent / "fixtures" / "run_utc.fit"


def test_strava_zip_replay_keeps_valid_activities_and_reports_errors(client: TestClient, signup):
    _, headers = signup("history-zip")
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        archive.writestr("export/activities/123.fit.gz", gzip.compress(FIXTURE.read_bytes()))
        archive.writestr("export/activities/124.gpx", b"broken")
        archive.writestr("export/activities.csv", b"metadata")
        archive.writestr("export/photos/location.gpx", b"ignored")
    files = {"file": ("export.zip", buffer.getvalue(), "application/zip")}
    for imported, existing in [(1, 0), (0, 1)]:
        response = client.post(ARCHIVE, headers=headers, files=files)
        assert response.status_code == 200, response.text
        report = response.json()
        assert report["imported"] == imported
        assert report["existing"] == existing
        assert report["skipped"] == 2
        assert report["failed"] == ["124.gpx"]
    activities = client.get("/api/v1/activities", headers=headers).json()["items"]
    assert len(activities) == 1
    assert activities[0]["source_links"][0]["attribution"] == "Strava archive"
