"""Only the provider's JWKS endpoint is substituted."""

import gzip
import json
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jwt.algorithms import RSAAlgorithm
from sqlalchemy import Engine, text

from endurance_api.auth import telegram

BASE = "/api/v1/auth/telegram"


@pytest.fixture
def provider(test_app: FastAPI):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = json.loads(RSAAlgorithm.to_jwk(key.public_key()))
    jwks = json.dumps({"keys": [{**public, "use": "sig", "alg": "RS256", "kid": "test"}]}).encode()

    class Keys(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/jwks":
                self.send_error(404)
                return
            self.send_response(200)
            self.end_headers()
            self.wfile.write(jwks)

    with HTTPServer(("127.0.0.1", 0), Keys) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            test_app.state.telegram_keys = jwt.PyJWKClient(
                f"http://127.0.0.1:{server.server_port}/jwks"
            )
            yield key
        finally:
            server.shutdown()
            thread.join()


def test_telegram_signed_subject_and_nonce(client: TestClient, provider, signup, database: Engine):
    local_id, _ = signup("telegram-local")
    start = client.post(f"{BASE}/start").json()
    now = int(time.time())

    def finish(changes=None, key=provider):
        claims = {
            "sub": "9876",
            "iat": now,
            "exp": now + 300,
            "iss": "https://oauth.telegram.org",
            "aud": "123456",
            "nonce": start["nonce"],
            "email": "telegram-local@example.org",
            "email_verified": False,
            **(changes or {}),
        }
        token = jwt.encode(claims, key, algorithm="RS256", headers={"kid": "test"})
        return client.post(
            f"{BASE}/finish", json={"request_id": start["request_id"], "id_token": token}
        )

    for change in [
        {"aud": "other"},
        {"exp": now - 1},
        {"iss": "https://other.example"},
        {"nonce": "wrong"},
        {"iat": now + 600},
        {"sub": ""},
    ]:
        assert finish(change).status_code == 401
    wrong_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    assert finish(key=wrong_key).status_code == 401
    response = finish()
    assert response.status_code == 200 and response.json()["user_id"] != local_id
    assert finish().status_code == 401
    start = client.post(f"{BASE}/start").json()
    assert finish().json()["user_id"] == response.json()["user_id"]
    start = client.post(f"{BASE}/start").json()
    with database.begin() as conn:
        assert conn.scalar(text("SELECT count(*) FROM users WHERE telegram_subject = '9876'")) == 1
        conn.execute(
            text("UPDATE auth_requests SET expires_at = now() WHERE id = :id"),
            {"id": start["request_id"]},
        )
    assert finish().status_code == 401


def test_telegram_gzipped_jwks(client: TestClient, test_app: FastAPI):
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = json.loads(RSAAlgorithm.to_jwk(key.public_key()))
    body = gzip.compress(
        json.dumps({"keys": [{**public, "use": "sig", "alg": "RS256", "kid": "gz-test"}]}).encode()
    )

    class GzipKeys(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/jwks":
                self.send_error(404)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with HTTPServer(("127.0.0.1", 0), GzipKeys) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            jwks_client_cls = type(test_app.state.telegram_keys)
            test_app.state.telegram_keys = jwks_client_cls(
                f"http://127.0.0.1:{server.server_port}/jwks"
            )
            start = client.post(f"{BASE}/start").json()
            now = int(time.time())
            token = jwt.encode(
                {
                    "sub": "555123",
                    "iat": now,
                    "exp": now + 300,
                    "iss": telegram.ISSUER,
                    "aud": "123456",
                    "nonce": start["nonce"],
                },
                key,
                algorithm="RS256",
                headers={"kid": "gz-test"},
            )
            response = client.post(
                f"{BASE}/finish",
                json={"request_id": start["request_id"], "id_token": token},
            )
            assert response.status_code == 200
            assert response.json()["access_token"]
        finally:
            server.shutdown()
            thread.join()


def test_telegram_jwk_client_decodes_gzip():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = json.loads(RSAAlgorithm.to_jwk(key.public_key()))
    body = gzip.compress(
        json.dumps({"keys": [{**public, "use": "sig", "alg": "RS256", "kid": "gz-unit"}]}).encode()
    )

    class GzipKeys(BaseHTTPRequestHandler):
        def do_GET(self):
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    with HTTPServer(("127.0.0.1", 0), GzipKeys) as server:
        thread = Thread(target=server.serve_forever)
        thread.start()
        try:
            keys = telegram.TelegramJWKClient(
                f"http://127.0.0.1:{server.server_port}/jwks", timeout=5
            )
            signing_keys = keys.get_signing_keys()
            assert [k.key_id for k in signing_keys] == ["gz-unit"]
        finally:
            server.shutdown()
            thread.join()
