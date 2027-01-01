"""One-click opt-in Demo sign-in and Cloud v0.2 Waitlist endpoints."""

from __future__ import annotations

from datetime import UTC, date, datetime, time, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import Session

from endurance_api.core.config import Settings
from endurance_api.main import create_app
from endurance_api.models.planning import MacroCycle, PlannedWorkout
from endurance_api.models.wellness import DailyWellnessLog, SubjectiveCheckin


def _settings(
    database: Engine,
    *,
    demo_mode: bool,
    telegram_client_id: str = "",
    smtp_host: str = "",
    smtp_from: str = "",
    rp_id: str = "localhost",
    origin: str = "http://localhost:8080",
) -> Settings:
    return Settings(
        database_url=database.url.render_as_string(hide_password=False),
        secret_key="s" * 64,
        rp_id=rp_id,
        origin=origin,
        public_origin="http://localhost:8080",
        demo_mode=demo_mode,
        telegram_client_id=telegram_client_id,
        smtp_host=smtp_host,
        smtp_port=587,
        smtp_from=smtp_from,
        smtp_user="",
        smtp_password="",
    )


def test_demo_signin_disabled_by_default_and_works_when_enabled(database: Engine):
    with TestClient(create_app(settings=_settings(database, demo_mode=False))) as off_client:
        status = off_client.get("/api/v1/public/status")
        assert status.status_code == 200
        assert status.json() == {
            "demo_enabled": False,
            "email_registration_enabled": False,
            "telegram_enabled": False,
            "passkey_enabled": True,
        }
        assert off_client.post("/api/v1/auth/demo").status_code == 404

    with TestClient(create_app(settings=_settings(database, demo_mode=True))) as on_client:
        status = on_client.get("/api/v1/public/status")
        assert status.status_code == 200
        assert status.json() == {
            "demo_enabled": True,
            "email_registration_enabled": False,
            "telegram_enabled": False,
            "passkey_enabled": True,
        }

        login = on_client.post("/api/v1/auth/demo")
        assert login.status_code == 200, login.text
        assert login.headers["cache-control"] == "no-store"
        token = login.json()["access_token"]
        headers = {"Authorization": f"Bearer {token}"}

        # Demo profile arrives populated: morning state window, season, and Training Pod.
        window = on_client.get(
            "/api/v1/state-window",
            params={"date": date.today().isoformat()},
            headers=headers,
        )
        assert window.status_code == 200
        assert window.json()["metrics"]["sleep_duration_minutes"] is not None

        pods = on_client.get("/api/v1/pods", headers=headers)
        assert pods.status_code == 200
        assert any(p["invite_code"] == "DEMO2026" for p in pods.json())

        # Second click is idempotent and returns the same demo athlete.
        second = on_client.post("/api/v1/auth/demo")
        assert second.status_code == 200
        assert second.json()["user_id"] == login.json()["user_id"]


@pytest.mark.parametrize("demo_mode", [False, True])
@pytest.mark.parametrize("telegram_client_id", ["", "telegram-client"])
@pytest.mark.parametrize(
    ("smtp_host", "smtp_from", "email_registration_enabled"),
    [
        ("", "", False),
        ("smtp.example.org", "", False),
        ("", "noreply@example.org", False),
        ("smtp.example.org", "noreply@example.org", True),
    ],
)
def test_public_status_reports_real_server_capabilities(
    database: Engine,
    demo_mode: bool,
    telegram_client_id: str,
    smtp_host: str,
    smtp_from: str,
    email_registration_enabled: bool,
) -> None:
    settings = _settings(
        database,
        demo_mode=demo_mode,
        telegram_client_id=telegram_client_id,
        smtp_host=smtp_host,
        smtp_from=smtp_from,
    )
    with TestClient(create_app(settings=settings)) as http:
        response = http.get("/api/v1/public/status")
        assert response.status_code == 200
        assert response.json() == {
            "demo_enabled": demo_mode,
            "email_registration_enabled": email_registration_enabled,
            "telegram_enabled": bool(telegram_client_id),
            "passkey_enabled": True,
        }


def test_public_status_requires_both_passkey_settings(database: Engine) -> None:
    settings = _settings(
        database,
        demo_mode=False,
        rp_id="",
        origin="http://localhost:8080",
    )
    with TestClient(create_app(settings=settings)) as http:
        assert http.get("/api/v1/public/status").json()["passkey_enabled"] is False


def test_waitlist_idempotent_upsert_and_no_enumeration(client, database: Engine):
    first = client.post(
        "/api/v1/waitlist",
        json={
            "email": "Runner@Example.Org",
            "role": "athlete",
            "locale": "en",
            "note": "Preparing for 70.3 with Claude",
        },
    )
    assert first.status_code == 201, first.text
    assert first.headers["cache-control"] == "no-store"
    assert first.json() == {"joined": True, "role": "athlete"}

    # Re-submitting updates role/locale cleanly without leaking prior state or duplicating rows.
    second = client.post(
        "/api/v1/waitlist",
        json={"email": "runner@example.org", "role": "coach", "locale": "ru"},
    )
    assert second.status_code == 201
    assert second.json() == {"joined": True, "role": "coach"}

    with database.connect() as db:
        rows = db.execute(
            text("SELECT email, role, locale, note FROM cloud_waitlist")
        ).all()
        assert rows == [
            ("runner@example.org", "coach", "ru", "Preparing for 70.3 with Claude")
        ]

    # Invalid input returns anonymized 422 without echoing raw email.
    bad = client.post("/api/v1/waitlist", json={"email": "not-an-email", "role": "athlete"})
    assert bad.status_code == 422
    assert "not-an-email" not in bad.text


def test_demo_refreshes_each_local_morning_on_return(database: Engine, monkeypatch):
    from endurance_api import seed_demo
    from endurance_api.core.db import session

    # At 11:00 UTC, UTC-12 and UTC+14 are on opposite sides of the UTC date.
    start = datetime.combine(datetime.now(UTC).date(), time(11), tzinfo=UTC)
    instant = start

    class SeedClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return instant.astimezone(tz)

    def row_counts(db, owner):
        models = (MacroCycle, PlannedWorkout, DailyWellnessLog, SubjectiveCheckin)
        return [
            db.scalar(select(func.count()).select_from(model).where(model.owner_id == owner))
            for model in models
        ]

    monkeypatch.setattr(seed_demo, "datetime", SeedClock)
    app = create_app(settings=_settings(database, demo_mode=True))
    with Session(database) as db, TestClient(app) as guest:
        app.dependency_overrides[session] = lambda: db
        for elapsed in (0, 1, 7, 30, 180):
            instant = start + timedelta(days=elapsed)
            day = instant.date()
            login = guest.post("/api/v1/auth/demo")
            assert login.status_code == 200, login.text
            owner = login.json()["user_id"]
            guest.headers["Authorization"] = "Bearer " + login.json()["access_token"]

            counts = row_counts(db, owner)
            for delta, offset in ((-1, "-12:00"), (0, "+00:00"), (1, "+14:00")):
                local_day = day + timedelta(days=delta)
                params = {"date": local_day.isoformat()}
                sessions = guest.get("/api/v1/calendar/sessions", params=params).json()
                assert len(sessions) == 1, (elapsed, local_day, sessions)
                plan = db.get(MacroCycle, sessions[0]["plan_id"])
                assert plan and plan.start_date <= local_day <= plan.end_date
                state = guest.get("/api/v1/state-window", params={
                    **params, "zone_offset": offset, "morning": "true"
                }).json()
                for metric in ("sleep", "hrv", "rhr"):
                    assert state["freshness"][metric]["local_date"] == params["date"]

            future = "2100-01-01"
            assert guest.post("/api/v1/auth/demo", params={"date": future},
                              json={"today": future}).status_code == 200
            assert row_counts(db, owner) == counts
            assert guest.get("/api/v1/calendar/sessions", params={"date": future}).json() == []


def test_demo_seed_succeeds_on_any_weekday(database: Engine):
    from endurance_api.seed_demo import seed_session

    # Wednesday (2026-12-09) previously failed because delta=-3 fell into the prior week
    # while delta=-1..+4 accumulated in the current week and tripped the >12% ramp guardrail.
    monday = date(2026, 12, 7)
    for offset in range(7):
        with Session(database) as db:
            user = seed_session(db, today=monday + timedelta(days=offset))
            assert user.email == "alex@demo.endurancehunters.org"
            db.rollback()


def test_shared_demo_is_read_only(database: Engine, signup):
    from test_planning_guardrails import plan_body

    coach, _ = signup("demo-coach")
    settings = _settings(database, demo_mode=True)
    day = date.today().isoformat()
    checkin = {"date": day, "fatigue": 5}
    with (
        TestClient(create_app(settings=settings)) as first,
        TestClient(create_app(settings=settings)) as second,
    ):
        for guest in (first, second):
            login = guest.post("/api/v1/auth/demo").json()
            guest.headers["Authorization"] = "Bearer " + login["access_token"]
            window = guest.get("/api/v1/state-window", params={"date": day}).json()
            assert window["metrics"]["sleep_duration_minutes"]
            week = guest.get("/api/v1/calendar/week", params={"date": day}).json()
            assert week["plan"]["goal"] == "endurance"
            assert any(d["planned"] for d in week["days"])
            assert guest.get("/api/v1/pods").json()[0]["members_count"] == 2

        owner = login["user_id"]
        workout = next(w for d in week["days"] for w in d["planned"])
        path = f"/api/v1/calendar/{owner}/plans/{week['plan']['id']}/workouts/{workout['id']}"
        assert "choice" not in workout
        assert first.put(path + "/match", json={"mode": "auto", "revision": None,
                         "version": workout["version"], "timezone": "UTC"}).status_code == 403
        assert first.delete(path, params={"version": workout["version"]}).status_code == 403
        for method, path, body in (
            ("PUT", "state-window/checkin", checkin),
            ("POST", "plans", plan_body()),
            ("POST", "calendar/availability/apply", {}),
            ("POST", f"calendar/availability/{owner}/undo", {}),
            ("POST", "tokens", {"name": "test", "scopes": ["read:plan"]}),
            (
                "PUT",
                f"athletes/{owner}/coaches/{coach}",
                {"role": "running", "can_read_health": False},
            ),
            ("POST", "auth/passkeys/register/start", {}),
        ):
            assert first.request(method, "/api/v1/" + path, json=body).status_code == 403, path
        assert (
            second.post(
                "/api/v1/activities/import-archive", files={"file": ("test.zip", b"test")}
            ).status_code
            == 403
        )
        assert second.get("/api/v1/state-window", params={"date": day}).json() == window
        assert second.get("/api/v1/calendar/week", params={"date": day}).json() == week
        with TestClient(create_app(settings=_settings(database, demo_mode=False))) as off:
            assert off.get("/api/v1/pods", headers=first.headers).status_code == 401


def test_demo_has_no_password_login(database: Engine):
    with TestClient(create_app(settings=_settings(database, demo_mode=True))) as http:
        assert http.post("/api/v1/auth/demo").status_code == 200
        for name in ("alex", "maya"):
            credentials = {
                "email": f"{name}@demo.endurancehunters.org",
                "password": "EnduranceDemo2026!",
            }
            assert http.post("/api/v1/auth/email/login", json=credentials).status_code == 401


def test_demo_never_adopts_an_athlete_by_email(database: Engine, signup, monkeypatch):
    from endurance_api import seed_demo

    athlete, _ = signup("existing-athlete")
    email = "existing-athlete@example.org"
    monkeypatch.setattr(seed_demo, "DEMO_EMAIL", email)
    with TestClient(create_app(settings=_settings(database, demo_mode=True))) as http:
        demo = http.post("/api/v1/auth/demo").json()["user_id"]
        assert demo != athlete
        login = http.post(
            "/api/v1/auth/email/login",
            json={
                "email": email,
                "password": "test-account-passphrase",
            },
        ).json()
        http.headers["Authorization"] = "Bearer " + login["access_token"]
        assert http.get("/api/v1/plans").json()["plans"] == []
        state = http.get("/api/v1/state-window", params={
            "date": date.today().isoformat(), "morning": "true",
        }).json()
        assert state["freshness"] == {"sleep": None, "hrv": None, "rhr": None}
        assert (
            http.put(
                f"/api/v1/athletes/{athlete}/coaches/{demo}",
                json={"role": "head", "can_read_health": True},
            ).status_code
            == 404
        )
        assert (
            http.put(
                "/api/v1/state-window/checkin",
                json={
                    "date": date.today().isoformat(),
                    "fatigue": 2,
                },
            ).status_code
            == 200
        )


def test_admin_subscription_and_usage_summary(client, database, signup, monkeypatch):
    from uuid import UUID

    from endurance_api.models.ai_coach import AiCoachTokenUsage

    admin, headers = signup("manager")
    other, regular = signup("runner")
    monkeypatch.setattr(Settings, "is_admin", lambda self, actor: actor == UUID(admin))
    url = "/api/v1/ai/coach/admin/overview"
    assert client.get(url, headers=regular).status_code == 403
    for _ in range(2):
        result = client.post("/api/v1/waitlist", json={"email": "request@example.org"})
        assert result.status_code == 201
    with Session(database) as db:
        for owner, tokens in [(admin, 40000), (other, 50000)]:
            db.add(AiCoachTokenUsage(
                owner_id=UUID(owner), usage_date=datetime.now(UTC).date(), total_tokens=tokens,
            ))
        db.commit()
    response = client.get(url, headers=headers)
    assert "request@example.org" not in response.text
    summary = response.json()["summary"]
    assert summary["subscription_requests"] == 1
    assert summary["near_limit_today"] == 1
    assert summary["limit_reached_today"] == 1
