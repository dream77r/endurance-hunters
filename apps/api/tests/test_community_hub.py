"""The public protocol only exchanges opt-in facts, never diary records."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from endurance_api.core.config import Settings
from endurance_api.main import create_app

BASE = "/api/v1/community-hub"


def test_hub_is_an_explicit_role() -> None:
    settings = Settings.from_env()
    for enabled in (False, True):
        app = create_app(settings=replace(settings, community_hub=enabled))
        paths = app.openapi()["paths"]
        assert (BASE + "/device" in paths) == enabled
        assert (BASE + "/dashboard" in paths) == enabled


@pytest.fixture
def hub(test_app):
    config = replace(test_app.state.settings, community_hub=True)
    with TestClient(create_app(settings=config)) as web:
        yield web


def profile(hub, auth, alias):
    response = hub.post(BASE + "/profile", json={"alias": alias}, headers=auth)
    assert response.json() == {"ok": True}, response.text
    return hub.get(BASE + "/account", headers=auth).json()["profile"]


def connect(hub, auth, label):
    start = hub.post(BASE + "/device", json={"label": label})
    assert start.status_code == 200, start.text
    assert start.headers["cache-control"] == "no-store"
    codes = start.json()
    assert 0 < codes["expires_in"] <= 600
    secret = {"device_code": codes["device_code"]}
    assert hub.post(BASE + "/token", json=secret).status_code == 409
    code = {"user_code": codes["user_code"]}
    assert hub.post(BASE + "/approve", json=code, headers=auth).status_code == 200
    assert hub.post(BASE + "/approve", json=code, headers=auth).status_code >= 400
    result = hub.post(BASE + "/token", json=secret)
    assert result.status_code == 200, result.text
    assert hub.post(BASE + "/token", json=secret).status_code >= 400
    assert result.json()["profile"] == hub.get(BASE + "/account", headers=auth).json()["profile"]
    return {"Authorization": "Bearer " + result.json()["access_token"]}


def test_hub_bounds_pending_grants_without_storing_client_address(test_app, database):
    config = replace(test_app.state.settings, community_hub=True)
    peer = "1.2.3.4"
    with TestClient(create_app(settings=config), client=(peer, 1111)) as web:
        codes: list[str] = []
        for _ in range(30):
            issued = web.post(BASE + "/device", json={"label": "Rate test"})
            assert issued.status_code == 200
            codes.append(issued.json()["device_code"])
        response = web.post(BASE + "/device", json={"label": "Rate test"})
        assert response.status_code == 429
        with database.begin() as conn:
            records = conn.execute(text("""
                SELECT row_to_json(d)::text FROM community.devices d WHERE label = 'Rate test'
            """)).scalars().all()
            assert len(records) == 30
            assert all(peer not in r and codes[-1] not in r for r in records)
            conn.execute(text("""
                UPDATE community.devices SET expires_at = now() - interval '1 minute'
                WHERE label = 'Rate test'
            """))
        assert web.post(BASE + "/device", json={"label": "New grant"}).status_code == 200


def test_hub_linked_clients_are_revocable_and_not_login_sessions(hub, signup, database):
    actor_id, alice = signup("hub-alice")
    _, bob = signup("hub-bob")
    assert hub.get(BASE + "/account", headers=alice).json() == {"profile": None, "devices": []}
    assert hub.get(BASE + "/dashboard", headers=alice).status_code == 403
    identity = profile(hub, alice, "Alice")
    assert identity["id"] != actor_id
    assert profile(hub, alice, "Alice Runner")["id"] == identity["id"]
    device = connect(hub, alice, "Server")
    other = connect(hub, alice, "Laptop")
    for action, arg in (("profile", {"alias": "Xyz"}), ("approve", {"user_code": "1234567890"})):
        assert hub.post(BASE + "/" + action, json=arg, headers=device).status_code == 401
    assert hub.get(BASE + "/account", headers=device).status_code == 401
    assert hub.get("/api/v1/profile", headers=device).status_code == 401
    assert hub.delete(BASE + "/device", headers=alice).status_code == 401
    account = hub.get(BASE + "/account", headers=alice).json()
    assert len(account["devices"]) == 2
    record = next(d for d in account["devices"] if d["label"] == "Server")
    assert set(record) == {"id", "label", "created_at"}
    endpoint = BASE + "/devices/" + record["id"]
    taken = hub.post(BASE + "/profile", headers=bob, json={"alias": "ALICE runner"})
    assert taken.status_code == 409
    profile(hub, bob, "Bob")
    assert hub.delete(endpoint, headers=bob).status_code == 404
    assert hub.get(BASE + "/dashboard", headers=device).status_code == 200
    assert hub.delete(endpoint, headers=alice).status_code == 200
    assert hub.get(BASE + "/dashboard", headers=device).status_code == 401
    assert hub.delete(BASE + "/device", headers=other).status_code == 200
    assert hub.get(BASE + "/dashboard", headers=other).status_code == 401
    assert hub.get(BASE + "/account", headers=alice).json()["devices"] == []
    expired = hub.post(BASE + "/device", json={"label": "Expired"}).json()
    with database.begin() as conn:
        conn.execute(text("""
            UPDATE community.devices SET expires_at = now() - interval '1 minute'
            WHERE label = 'Expired'
        """))
    approve = {"user_code": expired["user_code"]}
    assert hub.post(BASE + "/approve", json=approve, headers=alice).status_code >= 400


def dashboard(hub, auth):
    response = hub.get(BASE + "/dashboard", headers=auth)
    assert response.status_code == 200, response.text
    assert "example.org" not in response.text
    return response.json()["challenges"]


def test_hub_team_results_survive_duplicate_and_late_submission(hub, signup):
    _, owner = signup("hub-fork")
    _, guest = signup("hub-cloud")
    profile(hub, owner, "Fork")
    profile(hub, guest, "Cloud")
    fork = connect(hub, owner, "Fork")
    cloud = connect(hub, owner, "Cloud")
    default = next(c for c in dashboard(hub, fork) if c["club"] == "Endurance Hunters")
    assert UUID(default["id"])
    assert default["target_m"] == 5000 and default["sport"] == "running"
    today = datetime.now(UTC).date()
    rules = {
        "club": "Five", "name": "My run", "starts_on": (today - timedelta(days=2)).isoformat(),
        "ends_on": (today + timedelta(days=2)).isoformat(), "target_m": 5000,
        "sport": "running", "timezone": "UTC",
    }
    assert hub.post(BASE + "/challenges", headers=cloud, json=rules).status_code == 401
    assert hub.post(BASE + "/challenges", headers=owner, json=rules).status_code == 200

    duplicate_club = rules | {"club": "five", "name": "Imposter"}
    assert hub.post(BASE + "/challenges", headers=guest, json=duplicate_club).status_code == 409
    invalid = rules | {"timezone": "Not/AZone"}
    assert hub.post(BASE + "/challenges", headers=owner, json=invalid).status_code == 422

    def board(auth):
        return next(c for c in dashboard(hub, auth) if c["club"] == "Five")

    url = BASE + "/challenges/" + board(guest)["id"]
    post = url + "/contributions"
    fact = {
        "fingerprint": "a" * 64, "day": today.isoformat(), "distance_m": 5000, "sport": "running"
    }
    assert hub.post(post, headers=fork, json=fact).status_code == 403
    for auth in (fork, cloud):
        assert hub.post(url + "/join", json={}, headers=auth).status_code == 200
    for bad in [
        {"distance_m": 0}, {"sport": "cycling"}, {"day": (today + timedelta(days=1)).isoformat()},
        {"day": (today - timedelta(days=3)).isoformat()}, {"score": 100}, {"gps": [52.1]},
        {"day": datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()},
    ]:
        assert hub.post(post, headers=fork, json=fact | bad).status_code == 422
    for auth in (fork, cloud):
        assert hub.post(post, json=fact, headers=auth).status_code == 200
    # Different keys and clients must not circumvent the athlete's daily budget.
    excessive = fact | {"fingerprint": "f" * 64, "distance_m": 1_080_000}
    assert hub.post(post, json=excessive, headers=cloud).status_code == 422
    assert hub.post(post, json=excessive | {"distance_m": 20_000_000},
                    headers=fork).status_code == 422
    conflict = hub.post(post, json=fact | {"distance_m": 7000}, headers=owner)
    assert conflict.status_code == 409
    assert board(guest)["leaderboard"] == []
    assert board(guest)["total_m"] == 0
    assert hub.post(url + "/join", json={}, headers=guest).status_code == 200
    assert hub.post(post, json=fact | {"distance_m": 19000}, headers=guest).status_code == 200
    own = board(cloud)
    assert own["joined"] and own["earned"]
    assert own["my_m"] == 5000 and own["total_m"] == 24000
    assert own["leaderboard"] == [
        {"alias": "Cloud", "distance_m": 19000, "me": False},
        {"alias": "Fork", "distance_m": 5000, "me": True},
    ]
    assert own["contributions"] == [
        {"fingerprint": fact["fingerprint"], "day": fact["day"], "distance_m": 5000}
    ]
    for key in ("a" * 64, "b" * 64):
        assert hub.delete(post + "/" + key, headers=owner).status_code == 200
        assert hub.delete(post + "/" + key, headers=owner).status_code == 200
        replay = hub.post(post, json=fact | {"fingerprint": key}, headers=fork)
        assert replay.status_code == 410
    updated = board(fork)
    assert updated["total_m"] == 19000 and updated["my_m"] == 0
    assert updated["contributions"] == [] and not updated["earned"]
    assert updated["withdrawn_fingerprints"] == ["a" * 64, "b" * 64]
    assert board(guest)["withdrawn_fingerprints"] == []
    assert updated["leaderboard"] == [{"alias": "Cloud", "distance_m": 19000, "me": False}]


def test_pairing_limit_trusts_only_the_dedicated_edge(test_app, database):
    config = replace(test_app.state.settings, community_hub=True, community_edge=True)
    with TestClient(create_app(settings=config), client=("172.19.0.4", 5050)) as web:
        token = {"device_code": "not-an-active-code" * 3}
        assert web.post(BASE + "/token", json=token).status_code == 403
        headers = {"X-EH-Community-Peer": "192.0.2.15"}
        for _ in range(60):
            assert web.post(BASE + "/token", json=token, headers=headers).status_code == 410
        assert web.post(BASE + "/token", json=token, headers=headers).status_code == 429
        headers["X-EH-Community-Peer"] = "192.0.2.16"
        assert web.post(BASE + "/token", json=token, headers=headers).status_code == 410
        with database.connect() as conn:
            assert conn.scalar(text("""
                SELECT count(*) FROM community.pairing_limits WHERE requests>=60
            """)) >= 1


def test_pairing_throttles_even_if_all_traffic_comes_from_a_private_proxy(test_app):
    config = replace(test_app.state.settings, community_hub=True)
    with TestClient(create_app(settings=config), client=("172.19.0.5", 5050)) as web:
        token = {"device_code": "not-an-active-code" * 3}
        for n in range(61):
            headers = {"X-EH-Community-Peer": f"1.2.3.{n}", "X-Forwarded-For": f"1.2.3.{n}"}
            res = web.post(BASE + "/token", json=token, headers=headers)
            assert res.status_code == (410 if n < 60 else 429)
        assert web.post(BASE + "/device", json={"label": "Phone"}).is_success


def test_lost_exchange_expires_only_an_unused_credential(hub, signup, database):
    _, auth = signup("lost-exchange")
    profile(hub, auth, "First use")
    unused = connect(hub, auth, "Interrupted")
    active = connect(hub, auth, "Connected")
    assert hub.get(BASE + "/dashboard", headers=active).is_success
    with database.begin() as conn:
        conn.execute(text("""
            UPDATE community.devices SET activate_by=now()-interval '1 minute'
            WHERE activate_by IS NOT NULL AND label IN ('Interrupted','Connected')
        """))
    assert hub.get(BASE + "/dashboard", headers=unused).status_code == 401
    assert hub.get(BASE + "/dashboard", headers=active).is_success
    devices = hub.get(BASE + "/account", headers=auth).json()["devices"]
    assert [x["label"] for x in devices] == ["Connected"]


def test_closed_event_keeps_withdrawals_and_idempotent_receipts(hub, signup, database):
    _, auth = signup("race-closes")
    profile(hub, auth, "Finisher")
    start = datetime.now(UTC).date() - timedelta(days=5)
    rules = {"club": "Sun", "name": "Sprint", "timezone": "UTC", "starts_on": str(start),
             "ends_on": str(datetime.now(UTC).date()), "target_m": 5000, "sport": "running"}
    assert hub.post(BASE + "/challenges", headers=auth, json=rules).is_success
    event = next(c for c in dashboard(hub, auth) if c["club"] == "Sun")
    path = BASE + "/challenges/" + event["id"]
    assert hub.post(path + "/join", headers=auth).is_success
    url = path + "/contributions"
    body = {"day": str(start), "distance_m": 5000, "sport": "running", "fingerprint": "a" * 64}
    assert hub.post(url, headers=auth, json=body).is_success
    with database.begin() as db:
        db.execute(text("UPDATE community.challenges SET ends_on=:day WHERE id=:id"),
                   {"day": start, "id": event["id"]})
    assert hub.post(url, headers=auth, json=body).is_success
    second = body | {"fingerprint": "b" * 64}
    assert hub.post(url, headers=auth, json=second).status_code == 422
    assert hub.delete(url + "/" + body["fingerprint"], headers=auth).is_success
    assert hub.post(url, headers=auth, json=body).status_code == 410
