"""A local ES256 authenticator supplies actual WebAuthn wire messages and signatures."""

import base64
import hashlib
import json
import secrets
from uuid import UUID

import cbor2
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

BASE = "/api/v1/auth/passkeys"


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class Authenticator:
    def __init__(self, user: str):
        self.key = ec.generate_private_key(ec.SECP256R1())
        self.id = secrets.token_bytes(32)
        self.handle = UUID(user).bytes

    def credential(
        self,
        challenge: str,
        *,
        register: bool = False,
        rp: str = "localhost",
        origin: str = "http://localhost:8080",
        verified: bool = True,
        count: int = 1,
    ):
        ceremony = "webauthn.create" if register else "webauthn.get"
        client = json.dumps({"type": ceremony, "challenge": challenge, "origin": origin}).encode()
        flags = 1 | (4 if verified else 0) | (64 if register else 0)
        auth = hashlib.sha256(rp.encode()).digest() + bytes([flags]) + count.to_bytes(4)
        response = {"clientDataJSON": b64(client)}
        if register:
            numbers = self.key.public_key().public_numbers()
            cose = cbor2.dumps(
                {1: 2, 3: -7, -1: 1, -2: numbers.x.to_bytes(32), -3: numbers.y.to_bytes(32)}
            )
            auth += bytes(16) + len(self.id).to_bytes(2) + self.id + cose
            response["attestationObject"] = b64(
                cbor2.dumps({"fmt": "none", "attStmt": {}, "authData": auth})
            )
        else:
            signature = self.key.sign(
                auth + hashlib.sha256(client).digest(), ec.ECDSA(hashes.SHA256())
            )
            response.update(
                authenticatorData=b64(auth), signature=b64(signature), userHandle=b64(self.handle)
            )
        return {
            "id": b64(self.id),
            "rawId": b64(self.id),
            "type": "public-key",
            "response": response,
        }


def test_passkey_registration_and_signed_login(client: TestClient, signup, database: Engine):
    user, headers = signup("passkey")
    _, other = signup("passkey-other")
    authenticator = Authenticator(user)
    start = client.post(f"{BASE}/register/start", headers=headers).json()
    challenge = start["options"]["challenge"]
    assert start["options"]["user"]["id"] == b64(UUID(user).bytes)
    assert start["options"]["authenticatorSelection"]["userVerification"] == "required"

    def enroll(credential, actor=headers):
        return client.post(
            f"{BASE}/register/finish",
            headers=actor,
            json={"request_id": start["request_id"], "credential": credential},
        )

    registration = authenticator.credential(challenge, register=True)
    assert enroll(registration, other).status_code == 401
    assert (
        enroll(authenticator.credential(challenge, register=True, verified=False)).status_code
        == 401
    )
    assert enroll(registration).status_code == 201
    assert enroll(registration).status_code == 401

    login = client.post(f"{BASE}/login/start").json()
    challenge = login["options"]["challenge"]

    def finish(credential):
        return client.post(
            f"{BASE}/login/finish",
            json={
                "request_id": login["request_id"],
                "credential": credential,
            },
        )

    assert (
        finish(authenticator.credential(challenge, origin="https://other.example")).status_code
        == 401
    )
    assert finish(authenticator.credential(challenge, rp="other.example")).status_code == 401
    assert finish(authenticator.credential(challenge, verified=False)).status_code == 401
    assert finish(authenticator.credential("AAAA")).status_code == 401
    assert finish(authenticator.credential(challenge, count=1)).status_code == 401
    signed = authenticator.credential(challenge, count=2)
    bad_signature = authenticator.credential(challenge, count=2)
    bad_signature["response"]["signature"] = b64(b"invalid")
    assert finish(bad_signature).status_code == 401
    response = finish(signed)
    assert response.status_code == 200 and response.json()["user_id"] == user
    assert finish(signed).status_code == 401
    with database.connect() as conn:
        assert (
            conn.scalar(text("SELECT sign_count FROM passkeys WHERE user_id = :id"), {"id": user})
            == 2
        )
    login = client.post(f"{BASE}/login/start").json()
    with database.begin() as conn:
        conn.execute(
            text("UPDATE auth_requests SET expires_at = now() WHERE id = :id"),
            {"id": login["request_id"]},
        )
    assert (
        finish(authenticator.credential(login["options"]["challenge"], count=3)).status_code == 401
    )
