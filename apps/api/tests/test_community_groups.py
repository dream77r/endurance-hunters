"""Groups must work the same way from the hub and a linked self-hosted diary."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from sqlalchemy import event, text
from sqlalchemy.orm import Session
from test_community_client import HUB, LOCAL, SERVER, Wire, pair
from test_community_hub import profile

from endurance_api.main import create_app
from endurance_api.services.community_groups import EventIn, overview


def test_meetup_requires_timezone_and_bounded_capacity():
    future = datetime.now(UTC) + timedelta(days=1)
    data = {"sport": "cycling", "starts_at": future.isoformat(), "place": "Gate", "capacity": 4}
    assert EventIn.model_validate(data).starts_at == future
    for bad in (
        {"starts_at": future.replace(tzinfo=None).isoformat()},
        {"starts_at": (future - timedelta(days=2)).isoformat()},
        {"capacity": 0}, {"capacity": 501}, {"capacity": True}, {"place": " "}, {"gps": []},
    ):
        with pytest.raises(ValidationError):
            EventIn.model_validate(data | bad)


@pytest.fixture
def network(test_app):
    cfg = test_app.state.settings
    server = create_app(settings=replace(cfg, community_hub=True, community_url=""))
    local = create_app(settings=replace(cfg, community_hub=False, community_url=SERVER))
    with TestClient(server) as hub, TestClient(local) as fork:
        wire = Wire(hub)
        local.state.community_transport = httpx.MockTransport(wire)
        yield hub, fork, wire


def groups(browser, auth):
    response = browser.get(LOCAL + "/groups", headers=auth)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "no-store"
    assert "example.org" not in response.text
    return response.json()


def club(browser, auth, name):
    return next(g for g in groups(browser, auth)["groups"] if g["name"] == name)


def post(browser, auth, path, data=None, status=200):
    result = browser.post(LOCAL + path, headers=auth, json=data or {})
    assert result.status_code == status, result.text
    if status == 200:
        assert result.json() == {"ok": True}


def test_group_meetup_access_capacity_attendance_and_exit(network, signup, database):
    hub, fork, wire = network
    _, organizer = signup("group-organizer")
    _, runner = signup("group-runner")
    _, local = signup("group-meetup-client")
    profile(hub, organizer, "Meeting organizer")
    identity = profile(hub, runner, "Meeting runner")
    pair(hub, runner, fork, local)
    name = "Riverside"
    post(hub, organizer, "/groups", {"name": name})
    post(fork, local, "/groups", {"name": "RIVERSIDE"}, 409)
    owner_group = club(hub, organizer, name)
    assert owner_group["role"] == "owner" and owner_group["count"] == 1
    path = "/groups/" + owner_group["id"]
    post(hub, organizer, path + "/leave", status=409)
    meeting = {
        "sport": "running", "starts_at": (datetime.now(UTC) + timedelta(days=2)).isoformat(),
        "place": "Private departure point", "capacity": 1,
    }
    post(hub, organizer, path + "/events", meeting)
    event = club(hub, organizer, name)["events"][0]
    eid = event["id"]
    url = "/events/" + eid
    assert meeting["place"] not in str(groups(fork, local))
    post(fork, local, url + "/join", status=403)
    post(fork, local, path + "/join")
    post(fork, local, path + "/join")
    assert club(fork, local, name)["count"] == 2
    post(fork, local, path + "/events", meeting, 403)
    post(fork, local, url + "/cancel", status=403)
    post(fork, local, url + "/join")
    post(fork, local, url + "/join")
    post(hub, organizer, url + "/join", status=409)
    post(fork, local, url + "/leave")
    post(fork, local, url + "/join")
    personal = club(fork, local, name)["events"][0]
    assert personal["joined"] and personal["count"] == 1 and not personal["participants"]
    assert personal["place"] == meeting["place"]
    attendee = club(hub, organizer, name)["events"][0]["participants"][0]
    assert attendee == {**identity, "attended": False}
    mark = {"profile_id": attendee["id"], "attended": True}
    post(hub, organizer, url + "/attendance", mark, 409)
    with database.begin() as conn:
        conn.execute(text("""
            UPDATE community.group_events SET starts_at = now() - interval '1 hour' WHERE id=:id
        """), {"id": eid})
    post(fork, local, url + "/leave", status=409)
    post(hub, organizer, url + "/cancel", status=409)
    post(fork, local, url + "/attendance", mark, 403)
    post(hub, organizer, url + "/attendance", mark | {"profile_id": str(uuid4())}, 404)
    post(hub, organizer, url + "/attendance", mark)
    assert "group_training" in groups(fork, local)["awards"]
    post(hub, organizer, url + "/attendance", mark | {"attended": False})
    assert "group_training" not in groups(fork, local)["awards"]
    post(hub, organizer, url + "/attendance", mark)
    post(fork, local, path + "/leave")
    assert "group_training" not in groups(fork, local)["awards"]
    assert not club(fork, local, name)["events"]
    assert club(hub, organizer, name)["events"][0]["count"] == 0
    post(hub, organizer, path + "/events", meeting)
    new = next(e for e in club(hub, organizer, name)["events"] if e["id"] != eid)
    post(hub, organizer, "/events/" + new["id"] + "/cancel")
    assert len(club(hub, organizer, name)["events"]) == 1
    assert any(r.url.path.endswith(url + "/join") for r in wire.requests)


def test_group_scores_opt_ins_dedup_and_revocation(network, signup):
    hub, fork, wire = network
    _, owner = signup("group-captain")
    _, local = signup("group-fork")
    _, other = signup("group-guest")
    profile(hub, owner, "Group Captain")
    profile(hub, other, "Group Guest")
    pair(hub, owner, fork, local)
    name = "Rolling hills"
    post(fork, local, "/groups", {"name": name})
    group = club(fork, local, name)
    path = "/groups/" + group["id"]
    assert not group["stats_enabled"]
    now = datetime.now(UTC).date()
    rules = {
        "sport": "running", "timezone": "UTC", "target_m": 5000,
        "starts_on": (now - timedelta(days=1)).isoformat(),
        "ends_on": (now + timedelta(days=2)).isoformat(), "name": "Run",
    }
    post(hub, other, path + "/challenges", rules, 403)
    post(fork, local, path + "/challenges", rules)
    post(fork, local, path + "/challenges", rules | {"name": "Run again"})
    board = hub.get(HUB + "/dashboard", headers=owner).json()
    races = [c for c in board["challenges"] if c["club"] == name]
    assert len(races) == 2
    fact = {"fingerprint": "1" * 64, "sport": "running", "day": now.isoformat(),
            "distance_m": 5000}
    paths = [HUB + "/challenges/" + race["id"] for race in races]
    for race in paths:
        assert hub.post(race + "/join", headers=owner).is_success
        assert hub.post(race + "/contributions", headers=owner, json=fact).is_success
    assert "first_5k" in groups(fork, local)["awards"]
    assert "Group Captain" not in str(groups(hub, other))
    post(hub, other, path + "/join")
    assert not club(hub, other, name)["stats"]
    post(fork, local, path + "/stats", {"enabled": True})
    stats, = club(hub, other, name)["stats"]
    assert stats["sport"] == "running" and stats["distance_m"] == 5000
    assert stats["activities"] == 1 and stats["leaderboard"] == [
        {"alias": "Group Captain", "distance_m": 5000, "activities": 1, "me": False}
    ]
    assert "Group Captain" not in str(groups(hub, other)["global_stats"])
    post(fork, local, "/groups/global", {"enabled": True})
    assert groups(fork, local)["global_enabled"]
    worldwide = next(s for s in groups(hub, other)["global_stats"] if s["sport"] == "running")
    captain, = [r for r in worldwide["leaderboard"] if r["alias"] == "Group Captain"]
    assert captain == stats["leaderboard"][0]
    post(fork, local, path + "/stats", {"enabled": False})
    assert not club(hub, other, name)["stats"]
    assert "Group Captain" in str(groups(hub, other)["global_stats"])
    post(fork, local, "/groups/global", {"enabled": False})
    assert "Group Captain" not in str(groups(hub, other)["global_stats"])
    post(fork, local, path + "/stats", {"enabled": True})
    post(fork, local, "/groups/global", {"enabled": True})
    for i, race in enumerate(paths):
        assert hub.delete(race + "/contributions/" + fact["fingerprint"], headers=owner).is_success
        assert ("first_5k" in groups(fork, local)["awards"]) == (i == 0)
        assert bool(club(hub, other, name)["stats"]) == (i == 0)
        assert ("Group Captain" in str(groups(hub, other)["global_stats"])) == (i == 0)
    post(fork, local, "/groups/global", {"enabled": "true"}, 422)
    wire.offline = True
    assert fork.get(LOCAL + "/groups", headers=local).status_code == 503
    assert all(r.headers.get("Authorization") != local["Authorization"] for r in wire.requests)


def test_original_challenge_flow_grants_owner_only_and_keeps_sports_separate(network, signup):
    hub, _, _ = network
    _, owner = signup("groups-creator")
    _, athlete = signup("groups-triathlete")
    profile(hub, owner, "Club Founder")
    profile(hub, athlete, "Club Triathlete")
    name = "Water and wheels"
    day = datetime.now(UTC).date()
    for sport in ("cycling", "swimming"):
        rules = {
            "club": name, "sport": sport, "timezone": "UTC", "target_m": 1000,
            "starts_on": day.isoformat(), "ends_on": (day + timedelta(days=1)).isoformat(),
            "name": sport,
        }
        assert hub.post(HUB + "/challenges", headers=owner, json=rules).is_success
    existing = club(hub, owner, name)
    assert existing["role"] == "owner" and existing["count"] == 1
    path = "/groups/" + existing["id"]
    dashboard = hub.get(HUB + "/dashboard", headers=athlete).json()
    for race in (r for r in dashboard["challenges"] if r["club"] == name):
        route = HUB + "/challenges/" + race["id"]
        assert hub.post(route + "/join", headers=athlete).is_success
        bike = race["sport"] == "cycling"
        fact = {
            "sport": race["sport"], "day": day.isoformat(),
            "distance_m": 100000 if bike else 1000, "fingerprint": ("c" if bike else "d") * 64,
        }
        assert hub.post(route + "/contributions", headers=athlete, json=fact).is_success
    assert not club(hub, athlete, name)["role"]
    assert set(groups(hub, athlete)["awards"]) == {"century_ride", "swim_1k"}
    post(hub, athlete, path + "/stats", {"enabled": True}, 403)
    post(hub, athlete, path + "/join")
    post(hub, athlete, path + "/stats", {"enabled": True})
    visible = club(hub, owner, name)["stats"]
    totals = {stat["sport"]: stat["distance_m"] for stat in visible}
    assert totals == {"cycling": 100000, "swimming": 1000}
    post(hub, athlete, path + "/leave")
    assert not club(hub, owner, name)["stats"]
    post(hub, athlete, path + "/join")
    assert not club(hub, athlete, name)["stats_enabled"]
    assert not club(hub, owner, name)["stats"]


def test_device_revocation_then_relink_has_no_previous_club_access(network, signup):
    hub, fork, wire = network
    _, first = signup("groups-device-first")
    _, second = signup("groups-device-second")
    _, local = signup("groups-device-local")
    profile(hub, first, "Groups first")
    profile(hub, second, "Groups second")
    pair(hub, first, fork, local)
    name = "Device binding"
    post(fork, local, "/groups", {"name": name})
    path = "/groups/" + club(fork, local, name)["id"]
    event_data = {
        "sport": "swimming", "starts_at": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        "place": "Hidden pool", "capacity": 8,
    }
    post(fork, local, path + "/events", event_data)
    post(fork, local, "/groups/global", {"enabled": True})
    account = hub.get(HUB + "/account", headers=first).json()
    device_id = account["devices"][0]["id"]
    assert hub.delete(HUB + "/devices/" + device_id, headers=first).status_code == 200
    response = fork.get(LOCAL + "/groups", headers=local)
    assert response.status_code == 403 and event_data["place"] not in response.text
    post(fork, local, path + "/stats", {"enabled": True}, 403)
    assert fork.delete(LOCAL + "/connection", headers=local).is_success
    pair(hub, second, fork, local)
    assert not groups(fork, local)["global_enabled"]
    assert groups(hub, first)["global_enabled"]
    group = club(fork, local, name)
    assert group["role"] is None and not group["events"] and not group["stats_enabled"]
    post(fork, local, path + "/events", event_data, 403)
    assert any(r.url.path.endswith(path + "/events") for r in wire.requests)


def test_groups_read_has_constant_query_count(network, signup, database):
    hub, _, _ = network
    _, owner = signup("groups-query-count")
    identity = profile(hub, owner, "Clubs query count")

    def queries():
        statements = []
        with Session(database) as db:
            conn = db.connection()

            @event.listens_for(conn, "before_cursor_execute")
            def count(connection, cursor, statement, parameters, context, executemany):
                statements.append(statement)

            overview(db, UUID(identity["id"]))
        return len(statements)

    before = queries()
    for i in range(4):
        name = f"Query count {i}"
        post(hub, owner, "/groups", {"name": name})
        path = "/groups/" + club(hub, owner, name)["id"]
        post(hub, owner, path + "/events", {
            "sport": "running", "place": "Park", "capacity": 4,
            "starts_at": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        })
    assert queries() == before <= 4


def test_offline_stats_withdrawals(network, signup):
    hub, fork, wire = network
    _, auth = signup("group-privacy-account")
    _, local = signup("group-privacy-fork")
    profile(hub, auth, "Hide my results")
    pair(hub, auth, fork, local)
    post(fork, local, "/groups", {"name": "Opt out"})
    key = club(fork, local, "Opt out")["id"]
    paths = ("/groups/global", f"/groups/{key}/stats")
    for path in paths:
        post(fork, local, path, {"enabled": True})
    wire.offline = True
    for path in paths:
        post(fork, local, path, {"enabled": False}, 202)
    status = fork.get(LOCAL + "/status", headers=local).json()
    assert set(status["stats_withdrawals"]) == {None, key}
    assert groups(hub, auth)["global_enabled"]
    wire.offline = False
    assert fork.post(LOCAL + "/sync", headers=local).is_success
    assert not groups(hub, auth)["global_enabled"]
    assert not club(hub, auth, "Opt out")["stats_enabled"]
    assert not fork.get(LOCAL + "/status", headers=local).json()["stats_withdrawals"]
