"""Private athlete profile: identity, display name, isolation and Telegram username."""

from datetime import UTC, datetime, timedelta

import jwt
from sqlalchemy import text

from endurance_api.core.security import AUDIENCE, ISSUER

API = "/api/v1"
PROFILE = API + "/profile"


def _bearer(secret_key: str, user_id: str) -> dict[str, str]:
    now = datetime.now(UTC)
    token = jwt.encode(
        {
            "sub": user_id,
            "iss": ISSUER,
            "aud": AUDIENCE,
            "iat": now,
            "exp": now + timedelta(hours=1),
        },
        secret_key,
        algorithm="HS256",
    )
    return {"Authorization": f"Bearer {token}"}


def test_profile_email_and_display_name(client, signup, database):
    assert client.get(PROFILE).status_code == 401
    assert client.patch(PROFILE, json={"display_name": "Nope"}).status_code == 401

    alice_id, alice = signup("profile-alice")
    res = client.get(PROFILE, headers=alice)
    assert res.status_code == 200
    assert res.headers["cache-control"] == "no-store"
    body = res.json()
    assert body["id"] == alice_id
    assert body["auth_method"] == "email"
    assert body["email"] == "profile-alice@example.org"
    assert body["telegram_subject"] is None
    assert body["telegram_username"] is None
    assert body["display_name"] is None

    updated = client.patch(PROFILE, headers=alice, json={"display_name": "  Алексей  "})
    assert updated.status_code == 200
    assert updated.json()["display_name"] == "Алексей"

    # Attempt to pass forbidden identity fields must be ignored.
    ignored = client.patch(
        PROFILE,
        headers=alice,
        json={
            "email": "hacker@example.test",
            "telegram_subject": "999",
            "display_name": "Алексей К.",
        },
    )
    assert ignored.status_code == 200
    assert ignored.json()["email"] == "profile-alice@example.org"
    assert ignored.json()["telegram_subject"] is None
    assert ignored.json()["display_name"] == "Алексей К."

    # Empty string clears display_name to None.
    cleared = client.patch(PROFILE, headers=alice, json={"display_name": "   "})
    assert cleared.status_code == 200
    assert cleared.json()["display_name"] is None

    too_long = client.patch(PROFILE, headers=alice, json={"display_name": "x" * 81})
    assert too_long.status_code == 422


def test_profile_telegram_identity(client, database, test_app):
    with database.begin() as conn:
        tg_id = conn.execute(
            text(
                """
                INSERT INTO users (telegram_subject, telegram_username, display_name)
                VALUES ('123456789', 'runner_tg', 'Иван')
                RETURNING id
                """
            )
        ).scalar_one()

    headers = _bearer(test_app.state.settings.secret_key, str(tg_id))
    res = client.get(PROFILE, headers=headers)
    assert res.status_code == 200
    body = res.json()
    assert body["id"] == str(tg_id)
    assert body["auth_method"] == "telegram"
    assert body["email"] is None
    assert body["telegram_subject"] == "123456789"
    assert body["telegram_username"] == "runner_tg"
    assert body["display_name"] == "Иван"
    assert body["timezone"] is None


def test_profile_timezone_validation_and_persistence(client, signup):
    _, headers = signup("profile-tz")
    assert client.get(PROFILE, headers=headers).json()["timezone"] is None

    saved = client.patch(PROFILE, headers=headers, json={"timezone": "  Europe/Moscow  "})
    assert saved.status_code == 200
    assert saved.json()["timezone"] == "Europe/Moscow"
    assert client.get(PROFILE, headers=headers).json()["timezone"] == "Europe/Moscow"

    for invalid in ("Mars/Olympus", "not-a-zone", "Europe/Moscow\x00", "x" * 65):
        assert client.patch(PROFILE, headers=headers, json={"timezone": invalid}).status_code == 422

    # Unrelated patch preserves timezone.
    renamed = client.patch(PROFILE, headers=headers, json={"display_name": "Игорь"})
    assert renamed.status_code == 200
    assert renamed.json()["timezone"] == "Europe/Moscow"

    # Empty string or None clears timezone.
    cleared = client.patch(PROFILE, headers=headers, json={"timezone": "   "})
    assert cleared.status_code == 200
    assert cleared.json()["timezone"] is None
