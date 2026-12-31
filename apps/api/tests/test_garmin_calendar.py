import asyncio
import logging
from dataclasses import replace
from datetime import UTC, date, datetime, timedelta
from uuid import UUID
from zoneinfo import ZoneInfo

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import text

from endurance_api.core.security import DEMO_OWNER
from endurance_api.integrations import garmin_calendar
from endurance_api.services.garmin_schedule import run_due

PATH = "/api/v1/integrations/garmin/calendar"
URL = "https://connect.garmin.com/app/calendar/export/synthetic-only"


def feed(*events):
    return ("BEGIN:VCALENDAR\r\nVERSION:2.0\r\n" + "".join(
        "BEGIN:VEVENT\r\n" + fields + "\r\nEND:VEVENT\r\n" for fields in events
    ) + "END:VCALENDAR\r\n").encode()


def test_calendar_dates_and_folded_text():
    blob = feed(
        "UID:1\r\nDTSTART;VALUE=DATE:20261214\r\nSUMMARY:Long\\, easy\\; run\r\n  today",
        "UID:2\r\nDTSTART:20261214T233000Z\r\nSUMMARY:Swim",
        "UID:3\r\nDTSTART;TZID=America/New_York:20261215T230000\r\nSUMMARY:Bike",
        "UID:4\r\nDTSTART;VALUE=DATE:20270113\r\nSUMMARY:Outside",
        "UID:5\r\nDTSTART:20261214T090000\r\nSUMMARY:Cancelled\r\nSTATUS:CANCELLED",
    )
    assert garmin_calendar.parse(blob, date(2026, 12, 14), ZoneInfo("Europe/Paris")) == [
        {"day": "2026-12-14", "title": "Long, easy; run today"},
        {"day": "2026-12-15", "title": "Swim"},
        {"day": "2026-12-16", "title": "Bike"},
    ]


@pytest.mark.parametrize("value", [
    URL.replace("https:", "http:"), URL + "?q=1", URL + "#fragment",
    URL.replace(".com/", ".com.example/"), URL.replace("/app/", "/proxy/"),
    URL.replace("connect.", "user@connect."), URL + "/extra", URL + "%2fabc",
])
def test_requires_garmin_export(value):
    with pytest.raises(ValueError):
        garmin_calendar.normalize_url(value)


def test_subscription_lifecycle(client, signup, test_app, database, caplog):
    owner, mine = signup("calendar-owner")
    other_id, other = signup("calendar-other")
    test_app.state.settings = replace(test_app.state.settings, garmin_personal_owner=UUID(owner),
                                      garmin_vault_key=Fernet.generate_key().decode())
    today = datetime.now(UTC).date()
    tomorrow = today + timedelta(days=1)

    def event(day, suffix=""):
        return f"UID:a\r\nDTSTART;VALUE=DATE:{day:%Y%m%d}\r\nSUMMARY:Morning run{suffix}"

    content = feed(event(today), event(today))
    status = 200
    seen = []

    def respond(request):
        seen.append(request.url)
        return httpx.Response(status, content=content, headers={"Location": URL + "private"})

    test_app.state.garmin_calendar_transport = httpx.MockTransport(respond)
    body = {"url": URL.replace("https:", "webcal:").replace("/app/", "/modern/"), "timezone": "UTC"}
    for headers, forbidden in [({}, 401), (other, 403)]:
        for method, path in [("GET", PATH), ("PUT", PATH), ("POST", PATH + "/refresh"),
                             ("DELETE", PATH)]:
            assert client.request(method, path, json=body, headers=headers).status_code == forbidden
    caplog.set_level(logging.DEBUG, logger="httpx")
    for invalid in [{"url": URL + "?secret"}, {"url": [URL]}]:
        bad = client.put(PATH, headers=mine, json=invalid)
        assert bad.status_code == 422 and "synthetic-only" not in bad.text
    assert not seen
    result = client.put(PATH, headers=mine, json=body)
    assert result.status_code == 200, result.text
    assert result.json()["count"] == 1 and result.json()["updated_at"]
    assert "synthetic-only" not in result.text
    assert seen[-1] == URL.replace("/app/", "/modern/")

    def titles(day, headers=mine):
        result = client.get("/api/v1/state-window", params={"date": str(day), "morning": True},
                            headers=headers)
        return result.json()["garmin_events"]

    assert titles(today) == ["Morning run"] and titles(today, other) == []
    week = client.get("/api/v1/calendar/week", headers=mine, params={"date": str(today)}).json()
    slot = next(d for d in week["days"] if d["date"] == str(today))
    assert week["plan"] is None and slot["garmin_events"] == ["Morning run"]
    assert not slot["actual"] and not slot["planned"]
    for athlete, coach, athlete_headers, coach_headers in [
        (owner, other_id, mine, other), (other_id, owner, other, mine),
    ]:
        grant = f"/api/v1/athletes/{athlete}/coaches/{coach}"
        client.put(grant, headers=athlete_headers, json={"role": "head", "can_read_health": True})
        shared = client.get("/api/v1/calendar/week", headers=coach_headers,
                            params={"date": str(today), "athlete_id": athlete})
        assert shared.status_code == 200 and "Morning run" not in shared.text
    with database.begin() as db:
        cipher = db.scalar(text("SELECT ciphertext FROM garmin_calendars WHERE owner_id=:id"),
                           {"id": owner})
        assert b"synthetic-only" not in cipher
        db.execute(text("UPDATE garmin_calendars SET next_sync=now() WHERE owner_id=:id"),
                   {"id": owner})
    content = feed(event(tomorrow))
    run_due(test_app)
    run_due(test_app)
    assert len(seen) == 2 and titles(today) == [] and titles(tomorrow) == ["Morning run"]
    last_success = client.get(PATH, headers=mine).json()
    failed_responses = [
        (302, b""), (200, b"broken"), (200, b"x" * 1_048_577),
        (200, feed("DTSTART;VALUE=DATE:2026122\r\nSUMMARY:Short date")),
        (200, feed("DTSTART:20261222T09300Z\r\nSUMMARY:Short time")),
    ]
    for failed_response in failed_responses:
        status, content = failed_response
        res = client.post(PATH + "/refresh", headers=mine)
        assert res.status_code == 200
        assert res.json() == {**last_success, "failed": True}
        assert titles(tomorrow) == ["Morning run"]
        assert "synthetic-only" not in res.text
    assert len(seen) == 2 + len(failed_responses) and "synthetic-only" not in caplog.text
    with database.begin() as db:
        db.execute(text("UPDATE garmin_calendars SET next_sync=now() WHERE owner_id=:id"),
                   {"id": owner})
    run_due(test_app)
    run_due(test_app)
    assert len(seen) == 3 + len(failed_responses) and titles(tomorrow) == ["Morning run"]
    for empty_feed in [feed(event(tomorrow, "\r\nSTATUS:CANCELLED")), feed()]:
        content = empty_feed
        assert client.post(PATH + "/refresh", headers=mine).json()["count"] == 0
        assert titles(tomorrow) == []
    content = feed(event(today))
    assert client.post(PATH + "/refresh", headers=mine).json()["count"] == 1
    assert client.delete(PATH, headers=mine).status_code == 204
    assert not client.get(PATH, headers=mine).json()["connected"] and titles(today) == []


def test_subscription_refreshes_due_in_allow_all_mode(client, signup, test_app, database):
    owner, mine = signup("calendar-all-owner")
    test_app.state.settings = replace(
        test_app.state.settings,
        garmin_personal_owner=None,
        garmin_personal_allow_all=True,
        garmin_vault_key=Fernet.generate_key().decode(),
    )
    today = datetime.now(UTC).date()
    calls: list[str] = []

    def respond(request):
        calls.append(str(request.url))
        return httpx.Response(200, content=feed(
            f"UID:a\r\nDTSTART;VALUE=DATE:{today:%Y%m%d}\r\nSUMMARY:Run"
        ))

    test_app.state.garmin_calendar_transport = httpx.MockTransport(respond)
    assert client.put(PATH, headers=mine, json={"url": URL, "timezone": "UTC"}).status_code == 200
    with database.begin() as db:
        db.execute(text("UPDATE garmin_calendars SET next_sync=now() WHERE owner_id=:id"),
                   {"id": owner})
    run_due(test_app)
    assert len(calls) == 2
    week = client.get("/api/v1/calendar/week", headers=mine, params={"date": str(today)}).json()
    slot = next(d for d in week["days"] if d["date"] == str(today))
    assert slot["garmin_events"] == ["Run"]


def test_configured_demo_identity_cannot_subscribe(client, test_app):
    test_app.state.settings = replace(test_app.state.settings, demo_mode=True,
                                      garmin_personal_owner=DEMO_OWNER)
    login = client.post("/api/v1/auth/demo").json()
    demo = {"Authorization": "Bearer " + login["access_token"]}
    assert client.get(PATH, headers=demo).status_code == 403
    assert client.put(PATH, headers=demo, json={"url": URL}).status_code == 403


def test_total_download_deadline(monkeypatch):
    async def slow(_request):
        await asyncio.sleep(0.5)
        return httpx.Response(200, content=feed())

    monkeypatch.setattr(garmin_calendar, "TIMEOUT", 0.01)
    with pytest.raises(TimeoutError):
        asyncio.run(garmin_calendar.download(URL, httpx.MockTransport(slow)))


def test_wire_debug_headers_cannot_disclose_link(caplog):
    logger = logging.getLogger("httpcore.http11")

    def handle(request):
        logger.debug("response headers: Location=%s", request.url)
        return httpx.Response(302)

    caplog.set_level(logging.DEBUG, logger="httpcore.http11")
    with pytest.raises(ValueError):
        asyncio.run(garmin_calendar.download(URL, httpx.MockTransport(handle)))
    assert "synthetic-only" not in caplog.text
    logger.debug("Other connections remain visible")
    assert "Other connections remain visible" in caplog.text


def test_calendar_returns_only_extra_events_per_day():
    from types import SimpleNamespace
    from unittest.mock import Mock
    from uuid import uuid4

    owner = uuid4()
    monday = date(2094, 12, 27)
    names = ["LT1 4x9", "База 75 мин", "LT2 5x5", "Лёгкая 60 мин", "Длительная", "Восстановление"]
    local = [(monday + timedelta(days=i), name) for i, name in enumerate(names, 1)]
    events = [{"day": d.isoformat(), "title": name} for d, name in local]
    db = Mock()
    db.execute.return_value.first.return_value = SimpleNamespace(timezone="UTC", events=events)

    def read():
        return garmin_calendar.titles_by_day(
            db, True, owner, owner, monday, monday + timedelta(days=6), local=lambda: local
        )

    assert read() == {}
    events.extend([
        {"day": monday.isoformat(), "title": "LT1 4x9"},
        {"day": local[0][0].isoformat(), "title": "LT1 4x9"},
        {"day": local[0][0].isoformat(), "title": "LT1 4x9 + Z2"},
    ])
    events[0]["title"] = " lt1  4X9 "
    expected = {monday: ["LT1 4x9"], local[0][0]: ["LT1 4x9", "LT1 4x9 + Z2"]}
    assert read() == expected
    assert read() == expected


def test_week_and_morning_reconcile_saved_feed_after_plan_changes(client, signup, test_app):
    from test_planning_guardrails import add_workout, make_plan

    owner, headers = signup("calendar-mirrors")
    test_app.state.settings = replace(
        test_app.state.settings, garmin_personal_allow_all=True,
        garmin_personal_owner=None, garmin_vault_key=Fernet.generate_key().decode(),
    )
    day = datetime.now(UTC).date() + timedelta(days=1)
    content = feed(f"UID:a\r\nDTSTART;VALUE=DATE:{day:%Y%m%d}\r\nSUMMARY:LT1 4x9")
    test_app.state.garmin_calendar_transport = httpx.MockTransport(
        lambda _: httpx.Response(200, content=content)
    )
    assert client.put(PATH, headers=headers, json={"url": URL, "timezone": "UTC"}).is_success
    plan = make_plan(client, headers, start_date=str(day - timedelta(days=30)),
                     end_date=str(day + timedelta(days=60)))

    def check(expected):
        params = {"date": str(day)}
        week = client.get("/api/v1/calendar/week", headers=headers, params=params).json()
        assert week["days"][day.weekday()]["garmin_events"] == expected
        morning = client.get("/api/v1/state-window", headers=headers,
                             params={**params, "morning": True}).json()
        assert morning["garmin_events"] == expected

    check(["LT1 4x9"])
    workout = add_workout(client, headers, plan["id"], day=str(day), name="LT1 4x9")
    assert workout.is_success, workout.text
    check([])
    assert client.get(PATH, headers=headers).json()["count"] == 1

    other = make_plan(client, headers, name="Other season",
                      start_date=str(day - timedelta(days=45)),
                      end_date=str(day + timedelta(days=50)))
    week = client.get("/api/v1/calendar/week", headers=headers,
                      params={"date": str(day), "plan_id": other["id"]}).json()
    assert week["days"][day.weekday()]["garmin_events"] == ["LT1 4x9"]
    row = workout.json()
    path = f"/api/v1/calendar/{owner}/plans/{plan['id']}/workouts/{row['id']}/apply"
    assert client.post(path, headers=headers,
                       json={"skip": True, "version": row["updated_at"]}).is_success
    check(["LT1 4x9"])
