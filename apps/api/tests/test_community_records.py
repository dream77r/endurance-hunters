"""Separate GPS consent, official results and withdrawal across installations."""

import json
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text
from test_community_client import HUB, LOCAL, SERVER, Wire, add_run, pair

from endurance_api.core.config import Settings
from endurance_api.main import create_app

SEG = LOCAL + "/segments"
PUBLIC = HUB + "/segments"
REVIEW = SEG + "/review"
ROUTE = [[0, 0], [0, 0.003]]
APPROVE = {"approve": True, "verified": True, "reason": "Race timing checked",
           "expected_status": "pending"}


def test_reviewer_requires_explicit_hub_configuration(monkeypatch):
    monkeypatch.delenv("COMMUNITY_REVIEWERS", raising=False)
    assert not Settings.from_env().community_reviewers
    monkeypatch.setenv("COMMUNITY_REVIEWERS", "all")
    with pytest.raises(ValueError):
        Settings.from_env()
    monkeypatch.setenv("COMMUNITY_REVIEWERS", str(UUID(int=1)))
    assert Settings.from_env().community_reviewers == {UUID(int=1)}


def record_run(database, owner, start, gap=2):
    run = add_run(database, owner, start)
    with database.begin() as conn:
        conn.execute(text("""
            INSERT INTO activity_samples(activity_id,sampled_at,lat,lon,heart_rate_bpm)
            SELECT :run,cast(:start as timestamptz)+((i+10)*:gap)*interval '1 second',
                   0,i*0.00005,160 FROM generate_series(-10,70) i
        """), {"run": run, "start": start, "gap": gap})
    return run


def attempt(item):
    return {"activity_id": item["id"], "consent": True, "digest": item["digest"],
            "category": "women", "evidence": "Finish line, bib 307"}


@pytest.fixture
def race(test_app, signup, request):
    prefix = request.node.name.replace("_", "-")[-26:]
    reviewer, judge = signup(prefix + "-judge")
    owner, local = signup(prefix + "-diary")
    _, auth = signup(prefix + "-account")
    config = replace(test_app.state.settings, community_hub=True,
                     community_reviewers=frozenset({UUID(reviewer)}))
    diary = replace(config, community_hub=False, community_url=SERVER)
    local_app = create_app(settings=diary)
    with (TestClient(create_app(settings=config)) as hub,
          TestClient(local_app) as app):
        for session, suffix in [(judge, "J"), (auth, "A")]:
            assert hub.post(HUB + "/profile", headers=session,
                            json={"alias": prefix + suffix}).is_success
        body = {"name": prefix, "sport": "running", "route": ROUTE}
        assert hub.post(SEG, headers=auth, json=body).status_code == 403
        assert hub.post(SEG, headers=judge, json=body).is_success
        wire = Wire(hub)
        local_app.state.community_transport = httpx.MockTransport(wire)
        pair(hub, auth, app, local)
        data = app.get(SEG, headers=local).json()
        assert data["reviewer"] is False
        segment = next(s for s in data["segments"] if s["name"] == prefix)
        path = SEG + "/" + segment["id"]
        yield hub, judge, auth, app, owner, local, path, wire


def view(client, auth, path):
    return next(item for item in client.get(SEG, headers=auth).json()["segments"]
                if path.endswith(item["id"]))


def test_official_decision_and_appeal(race, database):
    hub, judge, auth, diary, owner, local, path, wire = race
    now = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=2)
    run = record_run(database, owner, now)
    assert diary.get(REVIEW, headers=local).status_code == 403
    assert hub.get(REVIEW, headers=auth).status_code == 403
    item, = diary.get(path + "/candidates", headers=local).json()["activities"]
    assert item["id"] == run and item["point_count"] < 81
    assert item["elapsed_ms"] == 120000
    post = path + "/attempts"
    consent = attempt(item)
    for change in ({"consent": False}, {"digest": "e" * 64}, {"elapsed_ms": 1}):
        assert diary.post(post, headers=local, json=consent | change).status_code in (409, 422)
    assert not any(req.url.path.endswith("attempts") for req in wire.requests)
    assert diary.post(post, headers=local, json=consent).is_success
    send = next(req for req in wire.requests if req.url.path.endswith("/attempts"))
    payload = json.loads(send.content)
    assert set(payload) == {"category", "evidence", "track", "fingerprint", "day", "consent"}
    assert payload["track"][0][2] == 0 and payload["track"][-1][2] == 120000
    assert len(payload["track"]) < 81 and run not in send.content.decode()
    assert hub.post(send.url.path, headers=auth, json=payload).is_success
    assert not view(hub, auth, path)["leaderboard"]
    assert view(diary, local, path)["attempts"][0]["status"] == "pending"
    assert not view(hub, judge, path)["attempts"]
    review = hub.get(REVIEW, headers=judge).json()["items"]
    case, = [c for c in review if path.endswith(c["segment_id"])]
    assert case["track"] == payload["track"] and case["evidence"] == consent["evidence"]
    action = REVIEW + "/" + case["id"]
    assert hub.post(action, headers=auth, json=APPROVE).status_code == 403
    assert hub.post(action, headers=judge,
                    json=APPROVE | {"verified": False}).status_code == 422
    assert hub.post(action, headers=judge, json=APPROVE).is_success
    result, = view(diary, local, path)["leaderboard"]
    assert result["category"] == "women" and result["me"] and result["elapsed_ms"] == 120000
    assert "bib 307" not in hub.get(REVIEW, headers=judge).text
    stale = APPROVE | {"approve": False}
    assert hub.post(action, headers=judge, json=stale).status_code == 409
    assert view(diary, local, path)["leaderboard"]
    assert hub.post(action, headers=judge,
                    json=stale | {"expected_status": "approved"}).is_success
    assert not view(hub, auth, path)["leaderboard"]
    assert view(diary, local, path)["attempts"][0]["status"] == "rejected"
    assert not hub.post(action, headers=judge, json=APPROVE).is_success


def test_segments_anti_cheat_and_recusal(race):
    hub, judge, auth, _, _, _, path, _ = race
    url = path.replace(LOCAL, HUB) + "/attempts"
    body = {"category": "men", "fingerprint": "7" * 64, "evidence": "Meet 30",
            "day": str(datetime.now(UTC).date()), "consent": True,
            "track": [[0, i * 0.00005, i * 2000] for i in range(61)]}
    for bad in ({"elapsed_ms": 1}, {"consent": False}, {"track": body["track"][::-1]},
                {"track": [[0, 0, 0], [0, 0.003, 1]]}):
        assert hub.post(url, headers=auth, json=body | bad).status_code == 422
    assert hub.post(url, headers=judge, json=body).is_success
    assert hub.post(url, headers=auth, json=body).status_code == 409
    case = next(c for c in hub.get(REVIEW, headers=judge).json()["items"]
                if path.endswith(c["segment_id"]))
    assert case["own"]
    assert hub.post(REVIEW + "/" + case["id"], headers=judge, json=APPROVE).status_code == 403
    assert not view(hub, judge, path)["leaderboard"]


def test_zones_offline_and_replay(race, database):
    hub, judge, auth, diary, owner, local, path, wire = race
    start = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=1)
    record_run(database, owner, start, gap=3)
    item, = diary.get(path + "/candidates", headers=local).json()["activities"]
    wire.offline = True
    post = path + "/attempts"
    assert diary.post(post, headers=local, json=attempt(item)).status_code == 202
    pending, = diary.get(LOCAL + "/status", headers=local).json()["segment_deliveries"]
    assert pending["status"] == "queued"
    wire.offline = False
    assert diary.post(LOCAL + "/sync", headers=local).is_success
    sent = next(r for r in wire.requests if r.url.path.endswith("attempts"))
    case = next(c for c in hub.get(REVIEW, headers=judge).json()["items"]
                if path.endswith(c["segment_id"]))
    assert hub.post(REVIEW + "/" + case["id"], headers=judge, json=APPROVE).is_success
    assert view(hub, auth, path)["leaderboard"]
    with database.begin() as conn:
        conn.execute(text("""
            INSERT INTO privacy_zones(owner_id,label,lat,lon,radius_m)
            VALUES (:owner,'home',0,0.001,50)
        """), {"owner": owner})
    assert not diary.get(path + "/candidates", headers=local).json()["activities"]
    wire.offline = True
    assert diary.post(LOCAL + "/sync", headers=local).status_code == 503
    job, = diary.get(LOCAL + "/status", headers=local).json()["segment_deliveries"]
    assert job["status"] == "withdrawing"
    wire.offline = False
    assert diary.post(LOCAL + "/sync", headers=local).is_success
    assert not view(hub, auth, path)["leaderboard"]
    assert not view(hub, auth, path)["attempts"]
    assert hub.post(sent.url.path, headers=auth, json=json.loads(sent.content)).status_code == 410
    assert not hub.post(REVIEW + "/" + case["id"], headers=judge, json=APPROVE).is_success


def test_offline_revocation_from_another_diary(race):
    hub, judge, auth, diary, _, local, path, wire = race
    url = path.replace(LOCAL, HUB) + "/attempts"
    body = {"category": "men", "fingerprint": "8" * 64, "evidence": "Finish 55",
            "day": str(datetime.now(UTC).date()), "consent": True,
            "track": [[0, i * 0.00005, i * 2000] for i in range(61)]}
    assert hub.post(url, headers=auth, json=body).is_success
    assert view(diary, local, path)["attempts"]
    wire.offline = True
    reply = diary.delete(path + "/attempts/" + body["fingerprint"], headers=local)
    assert reply.status_code == 202
    assert diary.get(LOCAL + "/status", headers=local).json()["queued"] == 1
    wire.offline = False
    assert diary.post(LOCAL + "/sync", headers=local).is_success
    assert not view(hub, auth, path)["attempts"]
    assert not any(path.endswith(c["segment_id"])
                   for c in hub.get(REVIEW, headers=judge).json()["items"])


def test_expired_track_hidden_even_before_cleanup(race, database):
    hub, judge, auth, _, _, _, path, _ = race
    body = {"category": "open", "fingerprint": "9" * 64, "evidence": "Meet 40",
            "day": str(datetime.now(UTC).date()), "consent": True,
            "track": [[0, i * 0.00005, i * 2000] for i in range(61)]}
    assert hub.post(path.replace(LOCAL, HUB) + "/attempts", headers=auth, json=body).is_success
    with database.begin() as conn:
        case = conn.scalar(text("""
            UPDATE community.attempts SET created_at=now()-interval '31 days'
            WHERE segment_id=:sid RETURNING id
        """), {"sid": path.split("/")[-1]})
    assert str(case) not in hub.get(REVIEW, headers=judge).text
    assert hub.post(REVIEW + "/" + str(case), headers=judge, json=APPROVE).status_code == 410
    assert not view(hub, auth, path)["leaderboard"]


def test_revoked_grant_cannot_keep_sending_queued_gps(race, database):
    hub, _, auth, diary, owner, local, path, wire = race
    record_run(database, owner, datetime.now(UTC).replace(microsecond=0) - timedelta(hours=1))
    item, = diary.get(path + "/candidates", headers=local).json()["activities"]
    wire.offline = True
    assert diary.post(path + "/attempts", headers=local, json=attempt(item)).status_code == 202
    device, = hub.get(HUB + "/account", headers=auth).json()["devices"]
    assert hub.delete(HUB + "/devices/" + device["id"], headers=auth).is_success
    wire.offline = False
    assert diary.post(LOCAL + "/sync", headers=local).status_code == 403
    wire.requests.clear()
    assert diary.post(LOCAL + "/sync", headers=local).status_code == 403
    assert all(r.method != "POST" and not r.content for r in wire.requests)
    with database.connect() as conn:
        assert conn.scalar(text("""
            SELECT proof IS NULL FROM community_outbox
            WHERE kind='segment' AND owner_id=:owner
        """), {"owner": owner})


def test_worker_stops_entire_revoked_link_before_second_track(race, database):
    from threading import Event

    from endurance_api.services.community_sync import run_due

    hub, _, auth, diary, owner, local, path, wire = race
    now = datetime.now(UTC).replace(microsecond=0)
    for hours in (1, 2):
        record_run(database, owner, now - timedelta(hours=hours))
    items = diary.get(path + "/candidates", headers=local).json()["activities"]
    assert len(items) == 2
    wire.offline = True
    for item in items:
        assert diary.post(path + "/attempts", headers=local, json=attempt(item)).status_code == 202
    device, = hub.get(HUB + "/account", headers=auth).json()["devices"]
    assert hub.delete(HUB + "/devices/" + device["id"], headers=auth).is_success
    wire.offline = False
    wire.requests.clear()
    for _ in range(2):
        with database.begin() as conn:
            conn.execute(text("UPDATE community_outbox SET check_at=now() WHERE owner_id=:owner"),
                         {"owner": owner})
        run_due(diary.app, Event())
    assert [r.method for r in wire.requests if r.method == "POST"] == ["POST"]
    with database.connect() as conn:
        assert conn.scalar(text("""
            SELECT count(*) FROM community_outbox WHERE owner_id=:owner
            AND status='withdrawing' AND proof IS NULL
        """), {"owner": owner}) == 2
