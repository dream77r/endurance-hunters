"""Private diary responses must stay private when public pages become crawlable."""

from pathlib import Path

from fastapi.testclient import TestClient


def test_private_diary_requires_a_session_even_for_search_bots(client: TestClient, signup):
    _, owner = signup("private-diary-owner")
    activities = "/api/v1/activities"
    track = Path(__file__).parent / "fixtures" / "run_utc.fit"
    uploaded = client.post(
        f"{activities}/upload",
        headers=owner,
        files={"file": (track.name, track.read_bytes(), "application/octet-stream")},
    )
    assert uploaded.status_code == 201
    detail = f"{activities}/{uploaded.json()['id']}"
    weekly = f"{activities}/summary/weekly?start=2026-11-09&end=2026-11-16"

    agents = ("Mozilla/5.0", "Googlebot", "YandexBot", "bingbot", "OAI-SearchBot", "GPTBot")
    for url in ("/api/v1/profile", activities, detail, weekly):
        private = client.get(url, headers=owner)
        assert private.status_code == 200
        assert private.headers["cache-control"] == "no-store"
        for agent in agents:
            guest = client.get(url, headers={"User-Agent": agent}, follow_redirects=False)
            assert guest.status_code == 401
            assert guest.headers["cache-control"] == "no-store"
            assert guest.json() == {"detail": "Invalid or expired credentials"}

    _, other = signup("private-diary-other")
    hidden = client.get(detail, headers=other)
    assert hidden.status_code == 404
    assert hidden.headers["cache-control"] == "no-store"
    assert client.get(activities, headers=other).json()["items"] == []
    assert client.get(weekly, headers=other).json()["weeks"] == []
