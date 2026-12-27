"""Exercise the public and local APIs without an EE registry or usage analytics."""
from dataclasses import replace
from datetime import UTC, datetime

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from endurance_api.core.config import Settings
from endurance_api.main import create_app

LOCAL = "/api/v1/community"
HUB = "/api/v1/community-hub"
SERVER = "https://league.example.org"


def test_self_host_is_inert_and_no_hub_by_default(monkeypatch):
    monkeypatch.delenv("COMMUNITY_HUB", raising=False)
    monkeypatch.delenv("COMMUNITY_URL", raising=False)
    with TestClient(create_app()) as client:
        assert client.get(LOCAL + "/status").status_code == 401
        assert client.post(HUB + "/device", json={"label": "Fork"}).status_code == 404
    assert not Settings.from_env().community_url


@pytest.mark.parametrize("bad", [
    "http://league.example.org", "https://a:b@example.org", "https://example.org?q=1",
    "https://example.org/bad", "https://example.org#demo", "https://evil.example.org\\@foo",
])
def test_community_origin_is_https_only(monkeypatch, bad):
    monkeypatch.setenv("COMMUNITY_URL", bad)
    with pytest.raises(ValueError, match="COMMUNITY_URL"):
        Settings.from_env()


class Wire:
    """Only real HTTPS requests to the configured hub are routed to its ASGI test client."""
    def __init__(self, hub: TestClient):
        self.hub = hub
        self.offline = False
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        assert str(request.url).startswith(SERVER + HUB + "/")
        if self.offline:
            raise httpx.ConnectError("offline")
        return self.hub.request(
            request.method, request.url.path, content=request.content,
            headers={k: v for k, v in request.headers.items()
                     if k in ("authorization", "content-type")},
        )


def add_run(database, owner, start, distance: int | None = 5000, merged=None, private=False):
    with database.begin() as conn:
        row = conn.scalar(text("""
            INSERT INTO activities(owner_id, sport, start_at, duration_sec, distance_m,
                                   merged_into_id, name)
            VALUES (:owner, 'run', :start, 1800, :distance, :merged, 'Private diary')
            RETURNING id
        """), dict(owner=owner, start=start, distance=distance, merged=merged))
        if private:
            conn.execute(text("""
                INSERT INTO activity_source_links(activity_id,owner_id,source,private)
                VALUES (:id,:owner,'strava_api',true)
            """), dict(id=row, owner=owner))
        return str(row)


@pytest.fixture
def installations(test_app):
    cfg = test_app.state.settings
    server = create_app(settings=replace(cfg, community_hub=True, community_url=""))
    local = create_app(settings=replace(cfg, community_hub=False, community_url=SERVER))
    with TestClient(server) as hub, TestClient(local) as fork:
        wire = Wire(hub)
        local.state.community_transport = httpx.MockTransport(wire)
        yield hub, fork, wire


def pair(hub, auth, fork, local):
    label = {"label": "Home desktop"}
    reply = fork.post(LOCAL + "/connect", headers=local, json=label)
    assert reply.status_code == 200, reply.text
    assert set(reply.json()) == {"user_code", "expires_in"}
    assert fork.post(LOCAL + "/claim", headers=local).status_code == 409
    code = {"user_code": reply.json()["user_code"]}
    assert hub.post(HUB + "/approve", headers=auth, json=code).status_code == 200
    claim = fork.post(LOCAL + "/claim", headers=local)
    assert claim.status_code == 200 and "access_token" not in claim.text, claim.text
    assert fork.get(LOCAL + "/status", headers=local).json()["connected"]


def board(browser, auth):
    reply = browser.get(LOCAL + "/dashboard", headers=auth)
    assert reply.status_code == 200, reply.text
    assert reply.headers["cache-control"] == "no-store"
    return next(c for c in reply.json()["challenges"] if c["club"] == "Endurance Hunters")


def selected(browser, auth, path):
    response = browser.get(path + "/candidates", headers=auth)
    assert response.status_code == 200, response.text
    return response.json()["activities"]


def consent(choice):
    return {
        "activity_id": choice["id"], "consent": True, "fingerprint": choice["fingerprint"],
        "distance_m": choice["distance_m"], "day": choice["day"],
    }


def test_global_identity_opt_in_retry_duplicates_and_withdrawal(installations, signup, database):
    import json

    hub, fork, wire = installations
    owner, local = signup("community-fork")
    cloud_id, auth = signup("community-cloud")
    _, other = signup("community-other")
    assert not fork.get(LOCAL + "/status", headers=local).json()["connected"]
    assert not wire.requests
    assert hub.post(HUB + "/profile", headers=auth, json={"alias": "Ada"}).is_success
    pair(hub, auth, fork, local)
    assert not fork.get(LOCAL + "/status", headers=other).json()["connected"]
    challenge = board(fork, local)
    path = LOCAL + "/challenges/" + challenge["id"]
    assert fork.post(path + "/join", headers=local).is_success
    assert board(hub, auth)["joined"]
    start = datetime.now(UTC).replace(microsecond=0)
    add_run(database, owner, start)
    add_run(database, cloud_id, start)
    add_run(database, owner, start, distance=None)
    item, = selected(fork, local, path)
    share = consent(item)
    assert fork.post(path + "/share", headers=local,
                     json=share | {"consent": False}).status_code == 422
    assert fork.post(path + "/share", headers=local,
                     json=share | {"distance_m": 9000}).status_code == 409
    assert not any("/contributions" in req.url.path for req in wire.requests)
    wire.offline = True
    assert fork.post(path + "/share", headers=local, json=share).is_success
    assert fork.get(LOCAL + "/status", headers=local).json()["queued"] == 1
    wire.offline = False
    assert fork.post(LOCAL + "/sync", headers=local).is_success
    assert fork.get(LOCAL + "/status", headers=local).json()["queued"] == 0
    event = next(req for req in wire.requests if req.url.path.endswith("/contributions"))
    assert set(json.loads(event.content)) == {"day", "distance_m", "sport", "fingerprint"}
    assert local["Authorization"] != event.headers["Authorization"]
    assert not any("Private diary" in str(req.content) or owner in str(req.content)
                   for req in wire.requests)
    duplicate, = selected(hub, auth, path)
    assert duplicate["fingerprint"] == item["fingerprint"]
    assert hub.post(path + "/share", headers=auth, json=consent(duplicate)).is_success
    assert board(hub, auth)["my_m"] == 5000 and board(fork, local)["earned"]
    wire.offline = True
    assert fork.delete(path + "/contributions/" + item["fingerprint"], headers=local).is_success
    wire.offline = False
    assert fork.post(LOCAL + "/sync", headers=local).is_success
    assert board(hub, auth)["my_m"] == 0 and not board(fork, local)["earned"]
    assert selected(hub, auth, path)[0]["status"] == "withdrawn"
    assert fork.delete(LOCAL + "/connection", headers=local).is_success
    assert board(hub, auth)["joined"]
    assert not hub.get(HUB + "/account", headers=auth).json()["devices"]


def test_merged_private_sources_checked_before_send_and_after(installations, signup, database):
    hub, fork, wire = installations
    owner, local = signup("community-privacy")
    _, auth = signup("community-league")
    assert hub.post(HUB + "/profile", headers=auth, json={"alias": "Atlas"}).is_success
    pair(hub, auth, fork, local)
    path = LOCAL + "/challenges/" + board(fork, local)["id"]
    assert fork.post(path + "/join", headers=local).is_success
    start = datetime.now(UTC).replace(microsecond=0)
    add_run(database, owner, start, private=True)
    second = start.replace(microsecond=1)
    run = add_run(database, owner, second)
    item, = selected(fork, local, path)
    assert item["id"] == run
    assert fork.post(path + "/share", headers=local, json=consent(item)).is_success
    assert board(hub, auth)["earned"]
    add_run(database, owner, second, merged=run, private=True)
    assert fork.post(LOCAL + "/sync", headers=local).is_success
    assert board(hub, auth)["my_m"] == 0
    assert not selected(fork, local, path)
    third = start.replace(microsecond=2)
    run = add_run(database, owner, third)
    item, = selected(fork, local, path)
    wire.offline = True
    assert fork.post(path + "/share", headers=local, json=consent(item)).is_success
    add_run(database, owner, third, merged=run, private=True)
    wire.requests.clear()
    wire.offline = False
    assert fork.post(LOCAL + "/sync", headers=local).is_success
    assert not any(req.method == "POST" for req in wire.requests)
    assert board(hub, auth)["my_m"] == 0


def test_queue_survives_restart_and_cannot_change_profile(
    installations, signup, database, test_app,
):
    from threading import Event

    from endurance_api.services.community_sync import run_due

    hub, fork, wire = installations
    owner, local = signup("community-offline")
    _, auth = signup("community-remote")
    assert hub.post(HUB + "/profile", headers=auth, json={"alias": "Bay"}).is_success
    pair(hub, auth, fork, local)
    path = LOCAL + "/challenges/" + board(fork, local)["id"]
    assert fork.post(path + "/join", headers=local).is_success
    start = datetime.now(UTC).replace(microsecond=0)
    run = add_run(database, owner, start)
    choice, = selected(fork, local, path)
    wire.offline = True
    assert fork.post(path + "/share", headers=local, json=consent(choice)).status_code == 202
    wire.requests.clear()
    wire.offline = False
    changed = replace(test_app.state.settings, community_url="https://different.example.org")
    wrong = create_app(settings=changed)
    wrong.state.community_transport = httpx.MockTransport(wire)
    with TestClient(wrong) as browser:
        assert not browser.get(LOCAL + "/status", headers=local).json()["connected"]
        assert browser.get(LOCAL + "/dashboard", headers=local).status_code == 403
        run_due(wrong, Event())
        assert not wire.requests
    rebooted = create_app(settings=replace(changed, community_url=SERVER))
    rebooted.state.community_transport = httpx.MockTransport(wire)

    def flush():
        with database.begin() as conn:
            conn.execute(text("""
                UPDATE community_outbox SET check_at = now() WHERE owner_id = :owner
            """), {"owner": owner})
        run_due(rebooted, Event())

    with TestClient(rebooted) as browser:
        flush()
        assert board(hub, auth)["my_m"] == 5000
        assert browser.get(LOCAL + "/status", headers=local).json()["queued"] == 0
        with database.begin() as conn:
            conn.execute(text("DELETE FROM activities WHERE id=:id"), {"id": run})
        flush()
        assert board(hub, auth)["my_m"] == 0
        device = hub.get(HUB + "/account", headers=auth).json()["devices"][0]
        assert hub.delete(HUB + "/devices/" + device["id"], headers=auth).is_success
        assert browser.get(LOCAL + "/dashboard", headers=local).status_code == 403
        assert browser.delete(LOCAL + "/connection", headers=local).is_success


def test_changed_distance_is_not_exported(installations, signup, database):
    hub, fork, wire = installations
    owner, local = signup("community-editor")
    _, auth = signup("community-edit-account")
    assert hub.post(HUB + "/profile", headers=auth, json={"alias": "Orion"}).is_success
    pair(hub, auth, fork, local)
    path = LOCAL + "/challenges/" + board(fork, local)["id"]
    assert fork.post(path + "/join", headers=local).is_success
    run = add_run(database, owner, datetime.now(UTC).replace(microsecond=0))
    choice, = selected(fork, local, path)
    wire.offline = True
    assert fork.post(path + "/share", headers=local, json=consent(choice)).status_code == 202
    with database.begin() as conn:
        conn.execute(text("UPDATE activities SET distance_m=6000 WHERE id=:id"), {"id": run})
    wire.offline = False
    wire.requests.clear()
    assert fork.post(LOCAL + "/sync", headers=local).is_success
    assert all(r.method == "DELETE" for r in wire.requests)
    assert board(hub, auth)["my_m"] == 0
    assert selected(fork, local, path)[0]["status"] == "withdrawn"


def test_confirmed_snapshot_matches_and_disconnect_flushes_withdrawals(
    installations, signup, database,
):
    hub, fork, wire = installations
    owner, local = signup("community-disconnect")
    cloud_id, auth = signup("community-disconnect-account")
    assert hub.post(HUB + "/profile", headers=auth, json={"alias": "Terra"}).is_success
    pair(hub, auth, fork, local)
    path = LOCAL + "/challenges/" + board(fork, local)["id"]
    assert fork.post(path + "/join", headers=local).is_success
    start = datetime.now(UTC).replace(microsecond=0)
    add_run(database, owner, start)
    add_run(database, cloud_id, start, distance=5100)
    choice, = selected(fork, local, path)
    assert fork.post(path + "/share", headers=local, json=consent(choice)).is_success
    assert selected(hub, auth, path)[0]["status"] == "rejected"
    wire.offline = True
    withdraw = path + "/contributions/" + choice["fingerprint"]
    assert fork.delete(withdraw, headers=local).status_code == 202
    wire.offline = False
    assert fork.delete(LOCAL + "/connection", headers=local).is_success
    assert board(hub, auth)["my_m"] == 0
    assert board(hub, auth)["joined"]


@pytest.mark.parametrize("proxy_error", [404, 410])
def test_committed_before_send_and_durable_on_proxy_failure(
    installations, signup, database, proxy_error,
):
    hub, fork, wire = installations
    owner, local = signup(f"community-durable-{proxy_error}")
    _, auth = signup(f"community-durable-hub-{proxy_error}")
    alias = f"Nova {proxy_error}"
    assert hub.post(HUB + "/profile", headers=auth, json={"alias": alias}).is_success
    pair(hub, auth, fork, local)
    path = LOCAL + "/challenges/" + board(fork, local)["id"]
    assert fork.post(path + "/join", headers=local).is_success
    add_run(database, owner, datetime.now(UTC).replace(microsecond=0))
    item, = selected(fork, local, path)
    seen = []

    def read_committed(request):
        with database.connect() as conn:
            seen.append(conn.scalar(text("""
                SELECT status FROM community_outbox WHERE owner_id = :owner
            """), {"owner": owner}))
        if request.method == "DELETE":
            return httpx.Response(proxy_error)
        return wire(request)

    fork.app.state.community_transport = httpx.MockTransport(read_committed)
    assert fork.post(path + "/share", headers=local, json=consent(item)).is_success
    assert seen == ["queued"]
    endpoint = path + "/contributions/" + item["fingerprint"]
    assert fork.delete(endpoint, headers=local).status_code == 202
    assert seen == ["queued", "withdrawing"]
    pending, = fork.get(LOCAL + "/status", headers=local).json()["deliveries"]
    assert pending["fingerprint"] == item["fingerprint"]
    assert pending["status"] == "withdrawing"
    assert pending["start_at"] == item["start_at"]
    assert not fork.delete(LOCAL + "/connection", headers=local).is_success
    assert board(hub, auth)["my_m"] == 5000
    fork.app.state.community_transport = httpx.MockTransport(wire)
    assert fork.post(LOCAL + "/sync", headers=local).is_success
    assert board(hub, auth)["my_m"] == 0


def test_withdrawal_survives_device_revocation_and_relink(installations, signup, database):
    hub, fork, wire = installations
    owner, local = signup("community-relink")
    _, auth = signup("community-relink-hub")
    assert hub.post(HUB + "/profile", headers=auth, json={"alias": "Red"}).is_success
    pair(hub, auth, fork, local)
    path = LOCAL + "/challenges/" + board(fork, local)["id"]
    assert fork.post(path + "/join", headers=local).is_success
    add_run(database, owner, datetime.now(UTC).replace(microsecond=0))
    item, = selected(fork, local, path)
    assert fork.post(path + "/share", headers=local, json=consent(item)).is_success
    device = hub.get(HUB + "/account", headers=auth).json()["devices"][0]
    assert hub.delete(HUB + "/devices/" + device["id"], headers=auth).is_success
    endpoint = path + "/contributions/" + item["fingerprint"]
    assert fork.delete(endpoint, headers=local).status_code == 403
    detached = fork.delete(LOCAL + "/connection", headers=local)
    assert detached.json()["manual_withdrawal"]
    pair(hub, auth, fork, local)
    assert fork.post(LOCAL + "/sync", headers=local).is_success
    assert board(hub, auth)["my_m"] == 0


def test_disconnect_rechecks_unconfirmed_upload_without_reposting(installations, signup, database):
    hub, fork, wire = installations
    owner, local = signup("community-lost")
    _, auth = signup("community-lost-hub")
    assert hub.post(HUB + "/profile", headers=auth, json={"alias": "Ridge"}).is_success
    pair(hub, auth, fork, local)
    path = LOCAL + "/challenges/" + board(fork, local)["id"]
    assert fork.post(path + "/join", headers=local).is_success
    run = add_run(database, owner, datetime.now(UTC).replace(microsecond=0))
    item, = selected(fork, local, path)

    def lost_ack(request):
        assert wire(request).is_success
        raise httpx.ReadTimeout("response lost")

    fork.app.state.community_transport = httpx.MockTransport(lost_ack)
    assert fork.post(path + "/share", headers=local, json=consent(item)).status_code == 202
    assert board(hub, auth)["earned"]
    with database.begin() as conn:
        conn.execute(text("UPDATE activities SET auto_share_blocked=true WHERE id=:i"), {"i": run})
    wire.requests.clear()
    fork.app.state.community_transport = httpx.MockTransport(wire)
    assert fork.delete(LOCAL + "/connection", headers=local).is_success
    assert board(hub, auth)["my_m"] == 0
    assert all(req.method == "DELETE" for req in wire.requests)


def test_offline_sent_list_is_local_and_owner_scoped(installations, signup, database):
    hub, fork, wire = installations
    owner, local = signup("offline-sent")
    _, auth = signup("offline-hub")
    _, other = signup("offline-other")
    assert hub.post(HUB + "/profile", headers=auth, json={"alias": "Offline"}).is_success
    pair(hub, auth, fork, local)
    path = LOCAL + "/challenges/" + board(fork, local)["id"]
    assert fork.post(path + "/join", headers=local).is_success
    add_run(database, owner, datetime.now(UTC).replace(microsecond=0))
    item, = selected(fork, local, path)
    assert fork.post(path + "/share", headers=local, json=consent(item)).is_success
    wire.offline = True
    count = len(wire.requests)
    assert fork.get(LOCAL + "/published", headers=other).status_code == 403
    sent, = fork.get(LOCAL + "/published", headers=local).json()
    assert len(wire.requests) == count
    assert sent["fingerprint"] == item["fingerprint"] and sent["status"] == "sent"
    url = path + "/contributions/" + sent["fingerprint"]
    assert fork.delete(url, headers=local).status_code == 202
    assert not fork.get(LOCAL + "/published", headers=local).json()
    wire.offline = False
    assert fork.post(LOCAL + "/sync", headers=local).is_success
    assert board(hub, auth)["my_m"] == 0


def test_one_proxy_error_does_not_block_other_withdrawals(installations, signup, database):
    from datetime import timedelta

    hub, fork, wire = installations
    owner, local = signup("two-withdrawals")
    _, auth = signup("two-withdrawals-hub")
    assert hub.post(HUB + "/profile", headers=auth, json={"alias": "Retries"}).is_success
    pair(hub, auth, fork, local)
    path = LOCAL + "/challenges/" + board(fork, local)["id"]
    assert fork.post(path + "/join", headers=local).is_success
    now = datetime.now(UTC)
    add_run(database, owner, now.replace(hour=0, minute=0, second=0, microsecond=0))
    add_run(database, owner, now - timedelta(microseconds=1))
    items = selected(fork, local, path)
    assert len(items) == 2
    for item in items:
        assert fork.post(path + "/share", headers=local, json=consent(item)).is_success
    wire.offline = True
    for item in items:
        endpoint = path + "/contributions/" + item["fingerprint"]
        assert fork.delete(endpoint, headers=local).status_code == 202
    wire.offline = False

    def proxy(request):
        return httpx.Response(404) if request.url.path.endswith(items[0]["fingerprint"]) else (
            wire(request)
        )

    fork.app.state.community_transport = httpx.MockTransport(proxy)
    assert fork.post(LOCAL + "/sync", headers=local).status_code == 503
    assert board(hub, auth)["my_m"] == 5000
