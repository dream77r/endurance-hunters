"""Loopback HTTPS smoke with two databases, two signing keys and a trusted test CA."""

import os
import secrets
import socket
import ssl
import subprocess
import sys
import threading
import time
from contextlib import contextmanager
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID

import httpx
import uvicorn
from fastapi.testclient import TestClient
from sqlalchemy import text
from test_community_client import HUB, LOCAL, consent, pair, selected
from test_community_groups import club, post
from test_community_hub import profile
from test_community_records import APPROVE, REVIEW, ROUTE, SEG, attempt, record_run, view

from endurance_api.main import create_app


@contextmanager
def serve(hub, tmp_path):
    cert, key = tmp_path / "cert.pem", tmp_path / "server.key"
    subprocess.run([
        "openssl", "req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256",
        "-nodes", "-x509", "-days", "1", "-subj", "/CN=localhost",
        "-addext", "subjectAltName=IP:127.0.0.1", "-out", str(cert), "-keyout", str(key),
    ], check=True)
    https = uvicorn.Server(uvicorn.Config(
        hub, log_level="error", access_log=False, ssl_certfile=str(cert), ssl_keyfile=str(key),
        ws="none", lifespan="off",
    ))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        url = "https://127.0.0.1:" + str(sock.getsockname()[1])
        thread = threading.Thread(target=https.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(200):
                if https.started or not thread.is_alive():
                    break
                time.sleep(0.025)
            assert https.started
            yield url, ssl.create_default_context(cafile=str(cert))
        finally:
            https.should_exit = True
            thread.join(10)
            assert not thread.is_alive()


def register(web, mail, name):
    prefix = "/api/v1/auth/email"
    address = name + "@example.org"
    credentials = {"email": address, "password": secrets.token_urlsafe(24)}
    assert web.post(prefix + "/start", json={"email": address}).status_code == 202
    proof = {"token": mail[address], "password": credentials["password"]}
    assert web.post(prefix + "/confirm", json=proof).is_success
    login = web.post(prefix + "/login", json=credentials).json()
    return UUID(login["user_id"]), {"Authorization": "Bearer " + login["access_token"]}


def test_network(test_app, database, signup, tmp_path):
    # This engine belongs to conftest's disposable container. Its removal
    # drops both databases, including this isolated hub.
    owner, local = signup("tls-diary")
    with database.connect().execution_options(isolation_level="AUTOCOMMIT") as conn:
        conn.execute(text("CREATE DATABASE eh_test_hub"))
    url = database.url.set(database="eh_test_hub").render_as_string(hide_password=False)
    subprocess.run(
        [sys.executable, "-m", "alembic", "-c", "apps/api/alembic.ini", "upgrade", "head"],
        cwd=Path(__file__).resolve().parents[3], check=True,
        env={**os.environ, "DATABASE_URL": url},
    )
    settings = test_app.state.settings
    host = create_app(settings=replace(
        settings, database_url=url, community_hub=True, community_url="",
        secret_key=secrets.token_hex(32),
    ))
    mail = {}
    host.state.send_verification = mail.__setitem__
    with TestClient(host) as hub, serve(host, tmp_path) as (origin, context):
        judge_id, judge = register(hub, mail, "tls-judge")
        athlete_id, athlete = register(hub, mail, "tls-athlete")
        host.state.settings = replace(
            host.state.settings, community_reviewers=frozenset({judge_id}),
        )
        profile(hub, judge, "Official")
        profile(hub, athlete, "Runner")
        assert athlete_id != UUID(owner)
        assert hub.get(HUB + "/account", headers=local).status_code == 401
        diary = create_app(settings=replace(settings, community_hub=False, community_url=origin))
        diary.state.community_transport = httpx.HTTPTransport(verify=context)
        with TestClient(diary) as fork:
            pair(hub, athlete, fork, local)
            # A group, an event and a distance challenge all cross the same TLS boundary.
            post(hub, judge, "/groups", {"name": "Hills"})
            path = "/groups/" + club(fork, local, "Hills")["id"]
            post(fork, local, path + "/join")
            now = datetime.now(UTC)
            start = now - timedelta(hours=2)
            post(hub, judge, path + "/events", {
                "sport": "running", "starts_at": (now+timedelta(days=1)).isoformat(),
                "place": "Old bridge", "capacity": 10,
            })
            event, = club(fork, local, "Hills")["events"]
            post(fork, local, "/events/" + event["id"] + "/join")
            assert club(hub, judge, "Hills")["events"][0]["count"] == 1
            post(hub, judge, path + "/challenges", {
                "name": "5K", "sport": "running", "timezone": "UTC",
                "starts_on": start.date().isoformat(), "ends_on": now.date().isoformat(),
                "target_m": 5000,
            })
            record_run(database, owner, start)
            events = fork.get(LOCAL + "/dashboard", headers=local).json()["challenges"]
            race = LOCAL + "/challenges/" + next(c for c in events if c["club"] == "Hills")["id"]
            assert fork.post(race + "/join", headers=local).is_success
            choice, = selected(fork, local, race)
            assert fork.post(race + "/share", headers=local, json=consent(choice)).is_success
            assert next(c for c in hub.get(LOCAL + "/dashboard", headers=athlete)
                        .json()["challenges"] if c["club"] == "Hills")["earned"]
            post(hub, judge, "/segments", {"name": "River", "route": ROUTE, "sport": "running"})
            course, = fork.get(SEG, headers=local).json()["segments"]
            segment = SEG + "/" + course["id"]
            item, = selected(fork, local, segment)
            url = segment + "/attempts"
            assert fork.post(url, headers=local, json=attempt(item)).is_success
            case, = hub.get(REVIEW, headers=judge).json()["items"]
            assert hub.post(REVIEW + "/" + case["id"], headers=judge, json=APPROVE).is_success
            best, = view(fork, local, segment)["leaderboard"]
            assert best["elapsed_ms"] == 120000 and best["me"]
            with host.state.engine.connect() as conn:
                assert conn.scalar(text("SELECT count(*) FROM activities")) == 0
                assert conn.scalar(text("SELECT count(*) FROM activity_samples")) == 0
                assert conn.scalar(text("SELECT count(track) FROM community.attempts")) == 0
            assert fork.delete(url + "/" + item["fingerprint"], headers=local).is_success
            assert not view(hub, athlete, segment)["leaderboard"]
            assert fork.delete(LOCAL + "/connection", headers=local).is_success
            assert club(hub, athlete, "Hills")["role"] == "member"
