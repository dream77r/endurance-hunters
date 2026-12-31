"""Seasonal active-day challenge: dates, dedup, levels, privacy and templates."""

from __future__ import annotations

from datetime import UTC, date, datetime
from typing import Any
from uuid import UUID

from sqlalchemy import text
from sqlalchemy.orm import Session
from test_social_challenges_achievements import (
    API,
    CHALLENGES,
    KIRITIMATI,
    add_activity,
    join_challenge,
    make_club,
)

from endurance_api.services import challenge_invites, rhythm_pilot

START = "2026-01-01"
END = "2026-01-10"


def active_goal(**fields: Any) -> dict[str, Any]:
    return {
        "name": "Войти в ритм",
        "mode": "active_days",
        "scope": "group",
        "scoring": "individual",
        "timezone": "UTC",
        "target_value": 7,
        "levels": [3, 5, 7],
        "starts_on": START,
        "ends_on": END,
        **fields,
    }


def create(client, headers, **fields: Any) -> dict[str, Any]:
    response = client.post(CHALLENGES, headers=headers, json=active_goal(**fields))
    assert response.status_code == 201, response.text
    return response.json()


def aw(date: str, hour: int = 10) -> str:
    return f"{date}T{hour:02d}:00:00Z"


def test_active_days_counts_distinct_days_and_imports_awards_once(
    client, signup, database
) -> None:
    owner, me = signup("rhythm-dedup")
    item = create(client, me)
    path = f"{CHALLENGES}/{item['id']}"

    run = add_activity(database, owner, start=aw("2026-01-01", 10))
    add_activity(database, owner, start=aw("2026-01-01", 12), sport="bike", duration=7200)
    add_activity(database, owner, start=aw("2026-01-01", 10), merged_into=run)
    add_activity(database, owner, start=aw("2026-01-02", 10), sport="run")
    add_activity(database, owner, start=aw("2026-01-02", 10), merged_into=run)
    parent = add_activity(database, owner, start=aw("2026-01-03", 10), sport="multisport")
    add_activity(database, owner, start=aw("2026-01-03", 10), sport="bike", merged_into=parent)

    detail = client.get(path, headers=me).json()
    assert detail["challenge"]["progress_value"] == 3
    assert detail["challenge"]["target_value"] == 7
    assert [level["days"] for level in detail["challenge"]["levels"]] == [3, 5, 7]
    assert [level["awarded"] for level in detail["challenge"]["levels"]] == [True, False, False]
    assert detail["entry"]["awards"] == [3]
    assert detail["leaderboard"][0]["progress_value"] == 3
    assert detail["leaderboard"][0]["level"] == 3

    # Existing workouts mode still counts recordings, never pretending to be days.
    workouts = create(client, me, mode="workouts", target_value=7, levels=None)
    assert client.get(f"{CHALLENGES}/{workouts['id']}", headers=me).json()[
        "challenge"
    ]["progress_value"] == 4

    # Repeated reads and recomputes never issue the same digital level twice.
    for _ in range(3):
        assert client.post(f"{path}/recompute", headers=me).status_code == 200
        assert client.get(path, headers=me).status_code == 200
    join_challenge(client, me, item["id"])
    with database.connect() as db:
        assert db.execute(
            text("SELECT count(*) FROM challenge_awards WHERE challenge_id=:id"),
            {"id": item["id"]},
        ).scalar() == 1

    # Rest days change nothing; later days unlock 5 and 7, extra hours add no points.
    add_activity(database, owner, start=aw("2026-01-04", 10), duration=300)
    add_activity(database, owner, start=aw("2026-01-05", 10), duration=90000)
    detail = client.get(path, headers=me).json()
    assert detail["challenge"]["progress_value"] == 5
    assert [level["awarded"] for level in detail["challenge"]["levels"]] == [True, True, False]
    assert detail["entry"]["awards"] == [3, 5]
    # No activity on 6, 7 and 8: rest days are allowed.
    assert detail["challenge"]["progress_value"] == 5
    add_activity(database, owner, start=aw("2026-01-09", 10), duration=60)
    add_activity(database, owner, start=aw("2026-01-10", 23), duration=60)
    detail = client.get(path, headers=me).json()
    assert detail["challenge"]["progress_value"] == 7
    assert detail["entry"]["completed"] is True
    assert [level["awarded"] for level in detail["challenge"]["levels"]] == [True, True, True]
    with database.connect() as db:
        rows = db.execute(
            text(
                "SELECT days, count(*) FROM challenge_awards "
                "WHERE challenge_id=:id GROUP BY days ORDER BY days"
            ),
            {"id": item["id"]},
        ).all()
    assert rows == [(3, 1), (5, 1), (7, 1)]

    # After an award, rules and deletion stay protected.
    assert client.patch(path, headers=me, json={"target_value": 8}).status_code == 409
    assert client.delete(path, headers=me).status_code == 409


def test_active_days_local_date_boundaries_and_other_athlete_isolation(
    client, signup, database
) -> None:
    owner, me = signup("rhythm-tz")
    other, them = signup("rhythm-other")
    item = create(
        client, me, timezone=KIRITIMATI, starts_on="2026-01-01", ends_on="2026-01-02"
    )
    path = f"{CHALLENGES}/{item['id']}"
    # Kiritimati is UTC+14: 2025-12-31 10:00Z is already 2026-01-01 locally.
    add_activity(database, owner, start="2025-12-31T09:59:59Z")
    add_activity(database, owner, start="2025-12-31T10:00:00Z")
    add_activity(database, owner, start="2026-01-01T09:59:59Z")
    add_activity(database, owner, start="2026-01-01T10:00:00Z")
    add_activity(database, owner, start="2026-01-02T10:00:00Z")
    assert client.get(path, headers=me).json()["challenge"]["progress_value"] == 2
    rows = client.get(f"{path}/contributions?day=2026-01-01", headers=me).json()["rows"]
    assert rows[0]["day_value"] == 1 and rows[0]["total_value"] == 2

    private = create(
        client, me, scope="personal", target_value=7,
        starts_on="2026-02-01", ends_on="2026-02-10",
    )
    private_path = f"{CHALLENGES}/{private['id']}"
    add_activity(database, other, start=aw("2026-02-01"))
    assert client.get(private_path, headers=them).status_code == 404
    assert client.post(f"{private_path}/join", headers=them, json={}).status_code == 404
    assert client.get(private_path, headers=me).json()["challenge"]["progress_value"] == 0
    add_activity(database, other, start=aw("2026-01-01", 0))
    join_challenge(client, them, item["id"])
    detail = client.get(path, headers=them).json()
    assert detail["challenge"]["progress_value"] == 1
    assert detail["challenge"]["my_value"] == 1
    assert detail["leaderboard"][0]["progress_value"] == 2


def test_manual_import_rules_privacy_and_device_file_are_honest(
    client, signup, database
) -> None:
    owner, me = signup("rhythm-manual")
    item = create(client, me)
    path = f"{CHALLENGES}/{item['id']}"
    add_activity(database, owner, start=aw("2026-01-01"), source=None)
    add_activity(database, owner, start=aw("2026-01-02"), source="file")
    add_activity(database, owner, start=aw("2026-01-03"), source="intervals_icu", private=True)
    add_activity(database, owner, start=aw("2026-01-04"), source="strava_api", private=True)
    add_activity(database, owner, start=aw("2026-01-05"), source="file", blocked=True)
    detail = client.get(path, headers=me).json()
    assert detail["challenge"]["progress_value"] == 2
    day1 = client.get(f"{path}/contributions?day=2026-01-01", headers=me).json()["rows"][0]
    day2 = client.get(f"{path}/contributions?day=2026-01-02", headers=me).json()["rows"][0]
    assert day1["day_value"] == 1 and day1["manual"] is True and day1["has_manual"] is True
    assert day2["day_value"] == 1 and day2["manual"] is False

    strict = create(client, me, require_device_file=True)
    strict_path = f"{CHALLENGES}/{strict['id']}"
    assert client.get(strict_path, headers=me).json()["challenge"]["progress_value"] == 1
    strict_day = client.get(
        f"{strict_path}/contributions?day=2026-01-01", headers=me
    ).json()["rows"][0]
    assert strict_day["day_value"] == 0 and strict_day["manual"] is False


def test_levels_on_group_leaderboard_allow_ties_without_hours_bonus(
    client, signup, database
) -> None:
    first, me = signup("rhythm-tie-one")
    second, them = signup("rhythm-tie-two")
    third, third_me = signup("rhythm-tie-three")
    item = create(client, me)
    path = f"{CHALLENGES}/{item['id']}"
    join_challenge(client, them, item["id"])
    join_challenge(client, third_me, item["id"])
    for day in ("2026-01-01", "2026-01-02", "2026-01-03"):
        add_activity(database, first, start=aw(day), duration=600)
        add_activity(database, second, start=aw(day), duration=7200)
    for day in ("2026-01-01", "2026-01-02"):
        add_activity(database, third, start=aw(day), duration=9000)
    detail = client.get(path, headers=me).json()
    rows = detail["leaderboard"]
    assert [row["progress_value"] for row in rows] == [3, 3, 2]
    assert [row["place"] for row in rows] == [1, 1, 3]
    assert [row["level"] for row in rows] == [3, 3, None]
    assert rows[0]["place"] == rows[1]["place"]
    assert all("hour" not in row and "duration" not in row for row in rows)

    # A public club page exposes only days/levels and keeps the tie ranks.
    club = make_club(client, me, name="Rhythm Club")
    club_item = create(
        client, me, scope="club", club_id=club["id"], slug="rhythm-club",
        starts_on=START, ends_on=END,
    )
    public = client.get(f"{API}/c/{club_item['slug']}").json()
    assert public["levels"] == [{"days": 3}, {"days": 5}, {"days": 7}]
    assert all("activity" not in row and "sleep" not in row for row in public["leaderboard"])


def test_invite_template_ru_en_and_preview_never_joins_or_sends(
    client, signup, database
) -> None:
    owner, me = signup("rhythm-invite")
    visitor, them = signup("rhythm-visitor")
    item = create(client, me)
    path = f"{CHALLENGES}/{item['id']}"
    for locale in ("ru", "en"):
        response = client.get(
            f"{path}/invite-preview",
            headers=them,
            params={"locale": locale, "url": "https://example.org/community?goal=rhythm"},
        )
        assert response.status_code == 200, response.text
        data = response.json()
        assert data["locale"] == locale
        assert data["data"]["pilot"] is False
        assert data["in_app"]["title"] == data["data"]["title"] == "Войти в ритм"
        assert [level["days"] for level in data["in_app"]["levels"]] == [3, 5, 7]
        assert "Войти в ритм" in data["email"]["subject"]
        assert "https://example.org/community?goal=rhythm" in data["email"]["html"]
        assert "https://example.org/community?goal=rhythm" in data["email"]["text"]
        assert "<a href=" in data["telegram"]["text"]
        assert data["data"]["dates"]["label"] == (
            "1–10 января 2026" if locale == "ru" else "1–10 January 2026"
        )
    assert client.get(f"{CHALLENGES}/{item['id']}", headers=me).json()[
        "participant_count"
    ] == 1
    # The visitor only previewed the link; viewing is not joining.
    assert client.get(f"{CHALLENGES}/{item['id']}", headers=them).json()[
        "challenge"
    ]["joined"] is False

    escaped = challenge_invites.build_invite_data(
        locale="ru",
        title='<b>Войти</b> & "ритм"',
        starts_on=datetime(2027, 1, 1, tzinfo=UTC).date(),
        ends_on=datetime(2027, 1, 10, tzinfo=UTC).date(),
        timezone="Europe/Moscow",
        levels=[3, 5, 7],
        url="https://example.org/x?a=1&b=2",
        pilot=True,
    )
    html = challenge_invites.render_email_html(escaped)
    text_version = challenge_invites.render_email_text(escaped)
    assert "<b>Войти</b>" not in html and "&lt;b&gt;Войти&lt;/b&gt;" in html
    assert 'href="https://example.org/x?a=1&amp;b=2"' in html
    assert 'Войти' in text_version
    assert "1–10 января 2027" in text_version
    assert "3 дня" in text_version and "5 дней" in text_version and "7 дней" in text_version
    assert "сообщ" not in challenge_invites.render_telegram_html(escaped).lower()


def test_pilot_payload_dry_run_and_future_metrics(client, signup, database) -> None:
    owner, me = signup("rhythm-metrics")
    other, them = signup("rhythm-metrics-other")
    payload = rhythm_pilot.pilot_payload()
    assert payload["mode"] == "active_days"
    assert payload["starts_on"] == "2027-01-01" and payload["ends_on"] == "2027-01-10"
    assert payload["levels"] == [3, 5, 7] and payload["target_value"] == 7
    with Session(database) as db:
        dry = rhythm_pilot.ensure_pilot(db, UUID(owner), dry_run=True)
    assert dry["action"] in ("dry-run", "date-unavailable", "existing")
    assert "payload" in dry

    item = create(client, me, name="Войти в ритм")
    path = f"{CHALLENGES}/{item['id']}"
    join_challenge(client, them, item["id"])
    assert client.get(f"{path}/metrics", headers=them).status_code == 403
    metrics = client.get(f"{path}/metrics", headers=me).json()
    assert metrics["joined"] == 2
    assert metrics["activated_one_day"] == 0
    assert metrics["levels"] == {"3": 0, "5": 0, "7": 0}
    assert metrics["completion_rate"] == 0.0
    assert metrics["views_counted"] is False

    add_activity(database, owner, start=aw("2026-01-01"))
    assert client.get(f"{path}/metrics", headers=me).json()["activated_one_day"] == 1
    add_activity(database, owner, start=aw("2026-01-02"))
    add_activity(database, owner, start=aw("2026-01-03"))
    for day in ("2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04",
                "2026-01-05", "2026-01-06", "2026-01-07"):
        add_activity(database, other, start=aw(day))
    metrics = client.get(f"{path}/metrics", headers=me).json()
    assert metrics["joined"] == 2
    assert metrics["activated_one_day"] == 2
    assert metrics["completed"] == 1
    assert metrics["completion_rate"] == 0.5
    assert metrics["returned"] == 2
    assert metrics["levels"] == {"3": 2, "5": 1, "7": 1}

    # Creating the real pilot definition through the API validates all fields.
    created = client.post(
        CHALLENGES,
        headers=me,
        json={**payload, "description": rhythm_pilot.PILOT_EN_DESCRIPTION},
    )
    assert created.status_code == 201, created.text
    assert created.json()["starts_on"] == "2027-01-01"
    assert [level["days"] for level in created.json()["levels"]] == [3, 5, 7]
    assert created.json()["mode"] == "active_days"
    assert client.delete(f"{CHALLENGES}/{created.json()['id']}", headers=me).status_code == 204


def test_pilot_ensure_refuses_backdating_without_writes(database, monkeypatch) -> None:
    # The explicit helper is not called by the app; on an expired date it must
    # report unavailability and leave the database unchanged.
    monkeypatch.setattr(rhythm_pilot, "PILOT_ENDS_ON", date(2026, 12, 30))
    with Session(database) as db:
        result = rhythm_pilot.ensure_pilot(
            db, UUID("00000000-0000-0000-0000-000000000001"), dry_run=False
        )
        assert result["action"] == "date-unavailable"
        assert db.execute(
            text("SELECT count(*) FROM challenges WHERE slug=:slug"),
            {"slug": rhythm_pilot.PILOT_SLUG},
        ).scalar() == 0


def test_active_days_progress_rank_and_totals_cap_at_top_tier(client, signup, database) -> None:
    first, me = signup("rhythm-cap-one")
    second, them = signup("rhythm-cap-two")
    third, third_me = signup("rhythm-cap-three")
    item = create(client, me)
    path = f"{CHALLENGES}/{item['id']}"
    join_challenge(client, them, item["id"])
    join_challenge(client, third_me, item["id"])
    for number in range(1, 11):
        add_activity(database, first, start=aw(f"2026-01-{number:02d}"))
    for number in range(1, 8):
        add_activity(database, second, start=aw(f"2026-01-{number:02d}"))
    for number in range(1, 9):
        add_activity(database, third, start=aw(f"2026-01-{number:02d}"))
    detail = client.get(path, headers=me).json()
    assert detail["challenge"]["progress_value"] == 7
    assert detail["entry"]["progress_value"] == 7
    assert detail["entry"]["completed"] is True
    assert detail["entry"]["awards"] == [3, 5, 7]
    rows = detail["leaderboard"]
    assert [row["progress_value"] for row in rows] == [7, 7, 7]
    assert [row["place"] for row in rows] == [1, 1, 1]
    assert [row["level"] for row in rows] == [7, 7, 7]
    assert rows[0]["place"] == rows[1]["place"] == rows[2]["place"]
    contributions = client.get(f"{path}/contributions?day=2026-01-10", headers=me).json()["rows"]
    assert [row["total_value"] for row in contributions] == [7, 7, 7]
    assert [row["place"] for row in contributions] == [1, 1, 1]
    assert contributions[0]["day_value"] == 1  # real date remains personal history
    day8 = client.get(f"{path}/contributions?day=2026-01-08", headers=me).json()["rows"]
    assert day8[2]["day_value"] == 1 and day8[1]["day_value"] == 0
    for headers in (them, third_me):
        assert client.get(path, headers=headers).json()["challenge"]["progress_value"] == 7
    with database.connect() as db:
        rows = db.execute(
            text("SELECT athlete_id, count(*), array_agg(days ORDER BY days) "
                 "FROM challenge_awards WHERE challenge_id=:id GROUP BY athlete_id"),
            {"id": item["id"]},
        ).all()
        assert len(rows) == 3
        assert all(row[1:] == (3, [3, 5, 7]) for row in rows)


def test_active_days_moscow_midnight_and_private_merged_child(client, signup, database) -> None:
    owner, me = signup("rhythm-midnight")
    item = create(
        client, me, timezone="Europe/Moscow",
        starts_on="2026-01-01", ends_on="2026-02-10",
    )
    path = f"{CHALLENGES}/{item['id']}"
    add_activity(database, owner, start="2026-01-01T19:00:00Z")
    add_activity(database, owner, start="2026-01-01T20:59:59Z")
    add_activity(database, owner, start="2026-01-01T21:01:00Z")
    detail = client.get(path, headers=me).json()
    assert detail["challenge"]["progress_value"] == 2
    for day, count in (("2026-01-01", 2), ("2026-01-02", 2)):
        row = client.get(f"{path}/contributions?day={day}", headers=me).json()["rows"][0]
        assert row["day_value"] == 1 and row["total_value"] == count

    canonical = add_activity(database, owner, start=aw("2026-01-03"))
    add_activity(
        database, owner, start=aw("2026-01-03"), merged_into=canonical,
        source="intervals_icu", private=True,
    )
    assert client.get(path, headers=me).json()["challenge"]["progress_value"] == 2
    day3 = client.get(f"{path}/contributions?day=2026-01-03", headers=me).json()["rows"][0]
    assert day3["day_value"] == 0
    add_activity(database, owner, start=aw("2026-01-04"))
    assert client.get(path, headers=me).json()["challenge"]["progress_value"] == 3


def test_ensure_pilot_uses_challenge_timezone_and_repeat_is_read_only(
    client, signup, database
) -> None:
    owner, me = signup("rhythm-ensure")
    with Session(database) as db:
        before_start = rhythm_pilot.ensure_pilot(
            db, UUID(owner), timezone="Europe/Moscow",
            now=datetime(2026, 12, 31, 20, 59, tzinfo=UTC), dry_run=True,
        )
        assert before_start["action"] == "dry-run"
        after_start = rhythm_pilot.ensure_pilot(
            db, UUID(owner), timezone="Europe/Moscow",
            now=datetime(2027, 1, 1, 21, 1, tzinfo=UTC), dry_run=True,
        )
        assert after_start["action"] == "date-unavailable"
        kiri_before = rhythm_pilot.ensure_pilot(
            db, UUID(owner), timezone=KIRITIMATI,
            now=datetime(2026, 12, 31, 9, 59, tzinfo=UTC), dry_run=True,
        )
        assert kiri_before["action"] == "dry-run"
        kiri_after = rhythm_pilot.ensure_pilot(
            db, UUID(owner), timezone=KIRITIMATI,
            now=datetime(2027, 1, 1, 10, 1, tzinfo=UTC), dry_run=True,
        )
        assert kiri_after["action"] == "date-unavailable"
        created = rhythm_pilot.ensure_pilot(
            db, UUID(owner), timezone="Europe/Moscow",
            now=datetime(2026, 12, 31, 21, 1, tzinfo=UTC), dry_run=False,
        )
        assert created["action"] == "created"
        challenge_id = created["id"]
        db.commit()
    with Session(database) as db:
        snapshot = db.execute(
            text("""
                SELECT name, slug, timezone, starts_on, ends_on, target_value, pilot_key
                FROM challenges WHERE id=:id
            """),
            {"id": challenge_id},
        ).one()
        levels = db.execute(
            text("SELECT days FROM challenge_levels WHERE challenge_id=:id ORDER BY days"),
            {"id": challenge_id},
        ).scalars().all()
        repeated = rhythm_pilot.ensure_pilot(
            db, UUID(owner), timezone="Asia/Tokyo", name="Changed",
            now=datetime(2030, 1, 1, tzinfo=UTC), dry_run=False,
        )
        assert repeated["action"] == "existing"
        assert repeated["id"] == challenge_id
        assert repeated["pilot_key"] == "ritm_2027"
        after = db.execute(
            text("""
                SELECT name, slug, timezone, starts_on, ends_on, target_value, pilot_key
                FROM challenges WHERE id=:id
            """),
            {"id": challenge_id},
        ).one()
        assert after == snapshot and levels == [3, 5, 7]
        assert db.execute(
            text("SELECT count(*) FROM challenges WHERE pilot_key='ritm_2027'")
        ).scalar() == 1
        db.commit()
    for locale, title in (("ru", "Войти в ритм"), ("en", "Find your rhythm")):
        preview = client.get(
            f"{CHALLENGES}/{challenge_id}/invite-preview", headers=me, params={"locale": locale}
        )
        assert preview.status_code == 200
        assert preview.json()["data"]["title"] == title
    with Session(database) as db:
        db.execute(text("DELETE FROM challenges WHERE id=:id"), {"id": challenge_id})
        db.commit()


def test_custom_active_days_shape_is_not_the_seasonal_pilot(client, signup) -> None:
    _, me = signup("rhythm-custom")
    item = create(
        client, me, name="Мой ритм", starts_on="2026-03-01", ends_on="2026-03-10"
    )
    assert item.get("pilot_key") is None
    for locale in ("ru", "en"):
        data = client.get(
            f"{CHALLENGES}/{item['id']}/invite-preview", headers=me, params={"locale": locale}
        ).json()
        assert data["data"]["pilot"] is False
        assert data["data"]["title"] == "Мой ритм"
        assert data["in_app"]["title"] == "Мой ритм"
        assert "Войти в ритм" not in data["email"]["subject"]
        assert "Find your rhythm" not in data["email"]["subject"]
    assert rhythm_pilot.is_pilot_shape("active_days", [3, 5, 7]) is False
    assert rhythm_pilot.is_pilot_shape("active_days", [3, 5, 7], "ritm_2027") is True


def test_ensure_pilot_refuses_ambiguous_lookalikes_without_writes(
    client, signup, database
) -> None:
    owner, me = signup("rhythm-ambiguous")
    lookalikes = [
        create(client, me, name="Войти в ритм", starts_on="2027-01-01", ends_on="2027-01-10")
        for _ in range(2)
    ]
    ids = [item["id"] for item in lookalikes]
    with Session(database) as db:
        result = rhythm_pilot.ensure_pilot(
            db, UUID(owner), dry_run=False,
            now=datetime(2026, 12, 31, 12, 0, tzinfo=UTC),
        )
        assert result["action"] == "ambiguous"
        assert db.execute(
            text("SELECT count(*) FROM challenges WHERE id = ANY(:ids)"),
            {"ids": ids},
        ).scalar() == 2
        assert db.execute(
            text("SELECT count(*) FROM challenges WHERE pilot_key='ritm_2027'")
        ).scalar() == 0
        db.execute(text("DELETE FROM challenges WHERE id = ANY(:ids)"), {"ids": ids})
        db.commit()
