import time
from uuid import UUID

import jwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

API = "/api/v1"


def test_private_routes_require_authentication(client: TestClient):
    response = client.get(f"{API}/athletes/0191ef06-45a3-76d0-b392-31fe9269c046/diary/health")
    assert response.status_code == 401


def test_coaches_and_immediate_revocation(client: TestClient, signup, database: Engine):
    athlete, owner = signup("athlete")
    lead, first = signup("lead")
    swim, second = signup("swim")
    _, outsider = signup("other")
    base = f"{API}/athletes/{athlete}"
    diary = base + "/diary/health"
    with database.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO health_samples (athlete_id, sampled_at, hrv_ms) "
                "VALUES (:athlete, now(), 42), (:coach, now(), 73)"
            ),
            {"athlete": athlete, "coach": lead},
        )
        digest = conn.scalar(
            text("SELECT password_hash FROM users WHERE id = :id"), {"id": athlete}
        )
        assert digest.startswith("$argon2id$")
    assert (
        client.post(
            f"{API}/auth/email/login",
            json={
                "email": "athlete@example.org",
                "password": "incorrect-password",
            },
        ).status_code
        == 401
    )
    health = client.get(diary, headers=owner)
    assert health.status_code == 200
    assert health.headers["cache-control"] == "no-store"
    samples = health.json()["samples"]
    assert len(samples) == 1 and samples[0]["hrv_ms"] == 42
    assert samples[0]["resting_hr_bpm"] is None
    assert client.get(diary, headers=first).status_code == 403
    for coach, role in [(lead, "head"), (swim, "swimming")]:
        grant = client.put(
            f"{base}/coaches/{coach}", headers=owner, json={"role": role, "can_read_health": True}
        )
        assert grant.status_code == 200
        assert grant.json()["role"] == role
    assert client.get(diary, headers=first).status_code == 200
    assert client.get(diary, headers=second).status_code == 200
    for actor in [first, outsider]:
        assert client.delete(f"{base}/coaches/{swim}", headers=actor).status_code == 403
        assert (
            client.put(
                f"{base}/coaches/{swim}",
                headers=actor,
                json={"role": "head", "can_read_health": True},
            ).status_code
            == 403
        )
    update = client.put(
        f"{base}/coaches/{lead}", headers=owner, json={"role": "swimming", "can_read_health": False}
    )
    assert update.status_code == 200
    assert client.get(diary, headers=first).status_code == 403
    assert client.get(diary, headers=second).json()["samples"] == samples
    assert client.put(
        f"{base}/coaches/{lead}", headers=owner, json={"role": "head", "can_read_health": True}
    ).is_success
    assert client.get(diary, headers=first).status_code == 200
    assert client.delete(f"{base}/coaches/{lead}", headers=owner).status_code == 204
    assert client.get(diary, headers=first).status_code == 403
    assert client.get(diary, headers=second).status_code == 200
    assert client.get(diary, headers=outsider).status_code == 403
    with database.connect() as conn:
        links = conn.execute(
            text("SELECT id, coach_id, role FROM coach_athlete_links WHERE athlete_id = :id"),
            {"id": athlete},
        ).all()
        assert len(links) == 1 and links[0].id.version == 7
        assert (str(links[0].coach_id), links[0].role) == (swim, "swimming")


@pytest.mark.parametrize("route", ["passkeys/login/start", "telegram/start"])
def test_auth_ceremony_starts(client: TestClient, route: str):
    response = client.post(f"{API}/auth/{route}")
    assert response.status_code == 200
    assert UUID(response.json()["request_id"]).version == 7


def test_email_requires_unexpired_proof(client: TestClient, mailbox: dict, database: Engine):
    address = "expired@example.org"
    prefix = API + "/auth/email"
    assert client.post(f"{prefix}/start", json={"email": address}).status_code == 202
    token = mailbox.pop(address)
    assert client.post(f"{prefix}/start", json={"email": address}).status_code == 202
    assert address not in mailbox
    with database.begin() as conn:
        conn.execute(
            text("UPDATE email_confirmations SET expires_at = now() WHERE email = :email"),
            {"email": address},
        )
    proof = {"token": token, "password": "example-new-password"}
    assert client.post(f"{prefix}/confirm", json=proof).status_code == 401
    assert client.post(f"{prefix}/start", json={"email": address}).status_code == 202
    assert mailbox[address] != token
    with database.connect() as conn:
        assert (
            conn.scalar(text("SELECT count(*) FROM users WHERE email = :email"), {"email": address})
            == 0
        )


def test_email_code_can_be_requested_again_predictably(
    client: TestClient, mailbox: dict, database: Engine
):
    address = "retry-code@example.org"
    prefix = API + "/auth/email"
    assert client.post(f"{prefix}/start", json={"email": address}).status_code == 202
    first_token = mailbox.pop(address)
    assert client.post(f"{prefix}/start", json={"email": address}).status_code == 202
    assert address not in mailbox
    with database.begin() as conn:
        conn.execute(
            text(
                "UPDATE email_confirmations SET expires_at = now() - interval '1 second' "
                "WHERE email = :email"
            ),
            {"email": address},
        )
    assert (
        client.post(
            f"{prefix}/confirm",
            json={"token": first_token, "password": "example-new-password"},
        ).status_code
        == 401
    )
    assert client.post(f"{prefix}/start", json={"email": address}).status_code == 202
    second_token = mailbox.pop(address)
    assert second_token != first_token
    confirmed = client.post(
        f"{prefix}/confirm",
        json={"token": second_token, "password": "example-new-password"},
    )
    assert confirmed.status_code == 201
    assert confirmed.json()["access_token"]
    assert client.post(f"{prefix}/start", json={"email": address}).status_code == 202
    assert address not in mailbox


def test_diary_rejects_expired_session(client: TestClient, signup, test_app):
    user_id, _ = signup("expired-jwt")
    now = int(time.time())
    claims = {
        "iss": "endurance-hunters",
        "aud": "endurance-api",
        "sub": user_id,
        "iat": now - 3600,
        "exp": now - 1,
    }
    token = jwt.encode(claims, test_app.state.settings.secret_key, algorithm="HS256")
    response = client.get(
        f"{API}/athletes/{user_id}/diary/health", headers={"Authorization": f"Bearer {token}"}
    )
    assert response.status_code == 401


def test_passwordless_email_otp_creates_and_reuses_user(
    client: TestClient, mailbox: dict, database: Engine
):
    address = "OtpUser@Example.org"
    normalized = address.lower()
    prefix = API + "/auth/email/otp"

    # Start sends a 6-digit code
    assert (
        client.post(f"{prefix}/start", json={"email": address, "locale": "en"}).status_code == 202
    )
    code = mailbox.pop(normalized)
    assert len(code) == 6 and code.isdigit()

    # Rapid resend within cooldown does not send another code
    assert client.post(f"{prefix}/start", json={"email": address}).status_code == 202
    assert normalized not in mailbox

    # Verify creates a passwordless user and returns a valid 30-day session
    first = client.post(f"{prefix}/verify", json={"email": address, "code": code})
    assert first.status_code == 200
    user_id = first.json()["user_id"]
    assert first.json()["access_token"]
    with database.connect() as conn:
        row = conn.execute(
            text("SELECT email, password_hash FROM users WHERE id = :id"),
            {"id": user_id},
        ).one()
        assert row.email == normalized
        assert row.password_hash is None

    # Reusing the same code fails
    assert client.post(f"{prefix}/verify", json={"email": address, "code": code}).status_code == 401

    # Second OTP login reuses the same user_id
    assert client.post(f"{prefix}/start", json={"email": address}).status_code == 202
    second_code = mailbox.pop(normalized)
    second = client.post(f"{prefix}/verify", json={"email": address, "code": second_code})
    assert second.status_code == 200
    assert second.json()["user_id"] == user_id


def test_passwordless_email_otp_burns_code_after_five_wrong_attempts(
    client: TestClient, mailbox: dict
):
    address = "brute@example.org"
    prefix = API + "/auth/email/otp"

    assert client.post(f"{prefix}/start", json={"email": address}).status_code == 202
    code = mailbox.pop(address)
    wrong = "000000" if code != "000000" else "111111"

    for _ in range(5):
        assert (
            client.post(f"{prefix}/verify", json={"email": address, "code": wrong}).status_code
            == 401
        )

    # After 5 wrong attempts even the real code is burned
    assert client.post(f"{prefix}/verify", json={"email": address, "code": code}).status_code == 401


def test_resend_email_sender_uses_https_api(monkeypatch):
    import json
    import urllib.error
    from io import BytesIO

    from fastapi import HTTPException

    from endurance_api.auth import email as email_mod
    from endurance_api.core.config import Settings

    base = Settings(
        database_url="postgresql://unused",
        secret_key="x" * 32,
        rp_id="localhost",
        origin="http://localhost",
        telegram_client_id="",
        smtp_host="",
        smtp_port=587,
        smtp_from="",
        smtp_user="",
        smtp_password="",
        resend_api_key="re_test_key",
        resend_from="noreply@example.org",
    )
    assert email_mod.email_configured(base) is True

    captured = {}

    class FakeResp:
        status = 200

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

    def fake_urlopen(req, timeout=10):
        captured["url"] = req.full_url
        captured["auth"] = req.headers.get("Authorization")
        captured["payload"] = json.loads(req.data.decode("utf-8"))
        return FakeResp()

    monkeypatch.setattr(email_mod.urllib.request, "urlopen", fake_urlopen)
    email_mod.send_otp_email(base, "athlete@example.org", "123456", locale="en")

    assert captured["url"] == "https://api.resend.com/emails"
    assert captured["auth"] == "Bearer re_test_key"
    assert captured["payload"]["from"] == "noreply@example.org"
    assert captured["payload"]["to"] == ["athlete@example.org"]
    assert "123456" in captured["payload"]["text"]

    def fake_error(req, timeout=10):
        raise urllib.error.HTTPError(
            req.full_url, 403, "Forbidden", hdrs=None, fp=BytesIO(b"nope")  # type: ignore[arg-type]
        )

    monkeypatch.setattr(email_mod.urllib.request, "urlopen", fake_error)
    with pytest.raises(HTTPException) as exc:
        email_mod.send_otp_email(base, "athlete@example.org", "123456", locale="ru")
    assert exc.value.status_code == 503
