"""Black-box tests: cards, privacy, clubs, challenges, achievements, coaches.

Every request goes through the real FastAPI app and PostgreSQL/TimescaleDB.
Activities and planned workouts are inserted as SQL fixtures, then all social
behaviour is asserted through HTTP so the tests describe observable contracts.
"""

from __future__ import annotations

from datetime import UTC, date, datetime, timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

API = "/api/v1"
ZONES = f"{API}/privacy-zones"
CLUBS = f"{API}/clubs"
CHALLENGES = f"{API}/challenges"
ACHIEVEMENTS = f"{API}/achievements"
COACHES = f"{API}/coaches"
KIRITIMATI = "Pacific/Kiritimati"


def parse(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone(UTC)


def add_activity(
    database: Engine,
    owner: str,
    *,
    sport: str = "run",
    start: str = "2026-12-01T10:00:00Z",
    duration: float = 1800.0,
    moving_time: float | None = None,
    distance: float | None = None,
    merged_into: str | None = None,
    gps: list[tuple[float, float]] | None = None,
    source: str | None = "file",
    private: bool = False,
    blocked: bool = False,
    artifact: bool = True,
) -> str:
    moment = parse(start)
    with database.begin() as db:
        activity = db.scalar(
            text("""
                INSERT INTO activities (
                    owner_id, sport, start_at, duration_sec, moving_time_sec,
                    distance_m, merged_into_id, auto_share_blocked
                ) VALUES (
                    :owner, :sport, :start, :duration, :moving_time,
                    :distance, :merged, :blocked
                )
                RETURNING id
            """),
            {
                "owner": owner,
                "sport": sport,
                "start": moment,
                "duration": duration,
                "moving_time": moving_time,
                "distance": distance,
                "merged": merged_into,
                "blocked": blocked,
            },
        )
        artifact_id = None
        if source == "file" and artifact:
            artifact_id = db.scalar(
                text("""
                    INSERT INTO raw_artifacts (
                        owner_id, sha256, media_type, byte_size, compression,
                        storage_backend, storage_key
                    ) VALUES (:owner, :sha, 'gpx', 16, 'zstd', 'local', :key)
                    RETURNING id
                """),
                {
                    "owner": owner,
                    # sha256 is bytea with octet_length = 32.
                    "sha": uuid4().bytes + uuid4().bytes,
                    "key": f"raw/{uuid4().hex}.gpx",
                },
            )
        if source is not None:
            db.execute(
                text("""
                    INSERT INTO activity_source_links (
                        activity_id, owner_id, artifact_id, source, format, private
                    ) VALUES (:activity, :owner, :artifact, :source, :format, :private)
                """),
                {
                    "activity": activity,
                    "owner": owner,
                    "artifact": artifact_id,
                    "source": source,
                    "format": "gpx" if source == "file" else None,
                    "private": private,
                },
            )
        for offset, (lat, lon) in enumerate(gps or []):
            db.execute(
                text("""
                    INSERT INTO activity_samples (
                        activity_id, sampled_at, lat, lon, heart_rate_bpm, power_w, speed_mps
                    ) VALUES (:activity, :sampled, :lat, :lon, 140, 200, 4)
                """),
                {
                    "activity": activity,
                    "sampled": moment + timedelta(seconds=offset),
                    "lat": lat,
                    "lon": lon,
                },
            )
        return str(activity)


def add_plan(
    database: Engine,
    owner: str,
    workouts: list[tuple[str, str, int | float, str]],
) -> str:
    with database.begin() as db:
        plan = db.scalar(
            text("""
                INSERT INTO macro_cycles (
                    owner_id, name, goal, experience, season_structure,
                    intensity_distribution, workout_focus, start_date, end_date
                ) VALUES (:owner, 'Season', 'endurance', 'amateur_1_3y', 'pyramid',
                          'polarized_80_20', 'endurance', '2026-11-01', '2026-12-31')
                RETURNING id
            """),
            {"owner": owner},
        )
        for scheduled, sport, duration, status in workouts:
            db.execute(
                text("""
                    INSERT INTO planned_workouts (
                        owner_id, plan_id, scheduled_date, sport, name,
                        workout_dsl, duration_sec, status
                    ) VALUES (:owner, :plan, :day, :sport, 'Session',
                              '- 10m Z2', :duration, :status)
                """),
                {
                    "owner": owner,
                    "plan": plan,
                    "day": scheduled,
                    "sport": sport,
                    "duration": duration,
                    "status": status,
                },
            )
        return str(plan)


def make_club(
    client: TestClient, headers: dict[str, str], *, name: str, timezone: str = "UTC"
) -> dict[str, object]:
    response = client.post(
        CLUBS, headers=headers, json={"name": name, "timezone": timezone}
    )
    assert response.status_code == 201, response.text
    return response.json()


def make_challenge(
    client: TestClient,
    headers: dict[str, str],
    club_id: str,
    *,
    slug: str,
    mode: str,
    target: float,
    starts: str = "2026-12-01",
    ends: str = "2026-12-02",
    **extra: object,
) -> dict[str, object]:
    body: dict[str, object] = {
        "name": slug,
        "slug": slug,
        "mode": mode,
        "target_value": target,
        "starts_on": starts,
        "ends_on": ends,
        **extra,
    }
    response = client.post(
        f"{CLUBS}/{club_id}/challenges", headers=headers, json=body
    )
    assert response.status_code == 201, response.text
    return response.json()


def join_challenge(
    client: TestClient,
    headers: dict[str, str],
    challenge_id: str,
    *,
    consent: bool = False,
) -> dict[str, object]:
    response = client.post(
        f"{CHALLENGES}/{challenge_id}/join",
        headers=headers,
        json={"sponsor_consent": consent},
    )
    assert response.status_code == 200, response.text
    return response.json()["entry"]


# --- Public card and privacy ------------------------------------------------


def test_public_card_clips_home_zone_and_carries_no_diary_fields(
    client: TestClient, signup, database: Engine
):
    owner, headers = signup("card-owner")
    zone = client.post(
        ZONES,
        headers=headers,
        json={"label": "Home", "lat": 55.75, "lon": 37.61, "radius_m": 500},
    )
    assert zone.status_code == 201, zone.text
    assert client.get(ZONES, headers=headers).json()[0]["radius_m"] == 500
    updated = client.put(
        f"{ZONES}/{zone.json()['id']}",
        headers=headers,
        json={"label": "Home base", "lat": 55.75, "lon": 37.61, "radius_m": 700},
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["label"] == "Home base"
    assert updated.json()["radius_m"] == 700
    assert client.get(ZONES, headers=headers).json()[0]["radius_m"] == 700

    activity = add_activity(database,
        owner,
        gps=[(55.75, 37.61), (55.80, 37.70)],
        duration=1200,
        distance=12000,
    )
    published = client.post(
        f"{API}/social/activities/{activity}/publish",
        headers=headers,
        json={"caption": "Morning aerobic"},
    )
    assert published.status_code == 201, published.text
    card = published.json()
    assert set(card) == {
        "id",
        "activity_id",
        "caption",
        "sport",
        "start_at",
        "duration_sec",
        "distance_m",
        "clipped_track",
        "published_at",
    }
    assert card["caption"] == "Morning aerobic"
    assert len(card["clipped_track"]) == 1
    retained = card["clipped_track"][0]
    assert retained["lat"] == pytest.approx(55.80)
    assert retained["lon"] == pytest.approx(37.70)
    assert set(retained) == {"timestamp_offset_sec", "lat", "lon", "altitude_m"}
    assert not {"sleep", "hrv", "resting_hr", "stress", "checkin", "survey"} & set(card)

    with database.connect() as db:
        stored = db.scalar(
            text(
                "SELECT clipped_track FROM public_activity_cards "
                "WHERE activity_id = :activity"
            ),
            {"activity": activity},
        )
    assert stored == card["clipped_track"]
    assert all(
        abs(point["lat"] - 55.75) > 1e-9 or abs(point["lon"] - 37.61) > 1e-9
        for point in stored
    )

    duplicate = client.post(
        f"{API}/social/activities/{activity}/publish", headers=headers, json={}
    )
    assert duplicate.status_code == 409

    blocked = add_activity(database,
        owner,
        start="2026-12-02T10:00:00Z",
        source="strava_api",
        private=True,
        blocked=True,
    )
    refused = client.post(
        f"{API}/social/activities/{blocked}/publish", headers=headers, json={}
    )
    assert refused.status_code == 409
    assert "strava_api" in refused.text

    _, other = signup("card-stranger")
    assert other is not None
    foreign = client.post(
        f"{API}/social/activities/{activity}/publish", headers=other, json={}
    )
    assert foreign.status_code == 404
    assert client.put(
        f"{ZONES}/{zone.json()['id']}",
        headers=other,
        json={"label": "Not mine", "lat": 1, "lon": 1, "radius_m": 10},
    ).status_code == 404

    # A late Strava merge marks the source blocked after publication: the card
    # must leave every feed at once, without an explicit unpublish call.
    with database.begin() as db:
        db.execute(
            text("UPDATE activities SET auto_share_blocked = true WHERE id = :activity"),
            {"activity": activity},
        )
    assert client.get(f"{API}/social/cards", headers=headers).json() == []


def test_club_cards_reach_members_and_leave_after_a_late_block(
    client: TestClient, signup, database: Engine
):
    owner, owner_headers = signup("feed-owner")
    club = make_club(client, owner_headers, name="Feed Club")
    member, member_headers = signup("feed-member")
    joined = client.post(f"{CLUBS}/{club['id']}/join", headers=member_headers)
    assert joined.status_code == 201, joined.text

    activity = add_activity(database, member, gps=[(55.0, 37.0), (55.1, 37.1)])
    published = client.post(
        f"{API}/social/activities/{activity}/publish",
        headers=member_headers,
        json={"club_id": club["id"]},
    )
    assert published.status_code == 201, published.text

    # A plain member may share into the club, and every member sees the card.
    for headers in (owner_headers, member_headers):
        feed = client.get(f"{API}/social/cards", headers=headers)
        assert feed.status_code == 200, feed.text
        assert [card["activity_id"] for card in feed.json()] == [activity]

    stranger, stranger_headers = signup("feed-stranger")
    assert client.get(f"{API}/social/cards", headers=stranger_headers).json() == []
    stranger_activity = add_activity(database, stranger, start="2026-12-01T12:00:00Z")
    refused = client.post(
        f"{API}/social/activities/{stranger_activity}/publish",
        headers=stranger_headers,
        json={"club_id": club["id"]},
    )
    assert refused.status_code == 403

    with database.begin() as db:
        db.execute(
            text("UPDATE activities SET auto_share_blocked = true WHERE id = :activity"),
            {"activity": activity},
        )
    assert client.get(f"{API}/social/cards", headers=owner_headers).json() == []


# --- Four challenge modes ---------------------------------------------------


def test_moving_time_mode_counts_canonical_activities_only(
    client: TestClient, signup, database: Engine
):
    owner, headers = signup("moving-time")
    club = make_club(client, headers, name="Moving Club")
    challenge = make_challenge(
        client, headers, str(club["id"]), slug="move-hours", mode="moving_time", target=3600
    )
    canonical = add_activity(
        database, owner, sport="run", start="2026-12-01T08:00:00Z", duration=1800
    )
    add_activity(
        database, owner, sport="bike", start="2026-12-01T09:00:00Z", duration=1800
    )
    add_activity(database,
        owner,
        sport="bike",
        start="2026-12-01T09:00:00Z",
        duration=1800,
        merged_into=canonical,
        source=None,
    )
    add_activity(database, owner, sport="run", start="2026-11-01T09:00:00Z", duration=9999)
    entry = join_challenge(client, headers, str(challenge["id"]))
    assert entry["progress_value"] == pytest.approx(3600)
    assert entry["completed"] is True
    assert entry["mode"] == "moving_time"


def test_intervals_import_keeps_moving_time_for_the_challenge(
    client: TestClient, signup, test_app, database: Engine
):
    owner, headers = signup("moving-import")
    payload = [
        {
            "id": "m1001",
            "start_date": "2026-12-01T08:00:00Z",
            "type": "Ride",
            "name": "Coffee stop",
            "distance": 30000,
            "elapsed_time": 3600,
            "moving_time": 1200,
            "source": "GARMIN_CONNECT",
        }
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json=payload)

    test_app.state.intervals_transport = httpx.MockTransport(handler)
    imported = client.post(
        f"{API}/integrations/intervals/import",
        headers=headers,
        json={
            "athlete_id": "imove",
            "api_key": "secret",
            "oldest": "2026-11-30",
            "newest": "2026-12-02",
        },
    )
    assert imported.status_code == 200, imported.text
    assert imported.json()["imported"] == 1
    with database.connect() as db:
        canonical, moving = db.execute(
            text(
                "SELECT duration_sec, moving_time_sec FROM activities "
                "WHERE owner_id = :owner"
            ),
            {"owner": owner},
        ).one()
    assert canonical == 3600
    assert moving == 1200

    club = make_club(client, headers, name="Import Club")
    challenge = make_challenge(
        client,
        headers,
        str(club["id"]),
        slug="import-moving",
        mode="moving_time",
        target=1200,
        starts="2026-12-01",
        ends="2026-12-01",
    )
    entry = join_challenge(client, headers, str(challenge["id"]))
    assert entry["progress_value"] == pytest.approx(1200)
    assert entry["completed"] is True


def test_normalized_load_is_unified_points_per_sport_hour(
    client: TestClient, signup, database: Engine
):
    owner, headers = signup("load-hour")
    club = make_club(client, headers, name="Load Club")
    challenge = make_challenge(
        client, headers, str(club["id"]), slug="load-points", mode="normalized_load", target=50
    )
    add_activity(database, owner, sport="bike", start="2026-12-01T08:00:00Z", duration=3600)
    add_activity(database, owner, sport="run", start="2026-12-01T12:00:00Z", duration=3600)
    entry = join_challenge(client, headers, str(challenge["id"]))
    assert entry["progress_value"] == pytest.approx(60 + 69)
    assert entry["completed"] is True


def test_activity_query_includes_both_last_hours_before_local_midnight(signup, database):
    from zoneinfo import ZoneInfo

    from sqlalchemy.orm import Session

    from endurance_api.services.workout_matching import activity_query

    owner, _ = signup("santiago-fallback")
    day = date(2026, 4, 4)
    # Santiago observes 23:30 twice before the next local day starts at 04:00 UTC.
    first = add_activity(database, owner, start="2026-04-05T02:30:00Z")
    second = add_activity(database, owner, start="2026-04-05T03:30:00Z")
    add_activity(database, owner, start="2026-04-05T04:00:00Z")
    with Session(database) as db:
        query = activity_query(UUID(owner), day, day, ZoneInfo("America/Santiago"))
        assert {str(a.id) for a in db.scalars(query)} == {first, second}


def test_plan_adherence_uses_the_club_timezone(
    client: TestClient, signup, database: Engine
):
    owner, headers = signup("plan-adherence")
    club = make_club(client, headers, name="Kiritimati Club", timezone=KIRITIMATI)
    challenge = make_challenge(
        client,
        headers,
        str(club["id"]),
        slug="plan-accuracy",
        mode="plan_adherence",
        target=90,
        starts="2026-12-02",
        ends="2026-12-03",
    )
    add_plan(database,
        owner,
        [
            ("2026-12-02", "running", 1200, "completed"),
            ("2026-12-03", "running", 1200, "planned"),
        ],
    )
    # 23:30 UTC is already 2026-12-02 in UTC+14; a server-UTC date would miss it.
    add_activity(database, owner, sport="run", start="2026-12-01T23:30:00Z", duration=1200)
    entry = join_challenge(client, headers, str(challenge["id"]))
    assert entry["progress_value"] == pytest.approx(50.0)
    assert entry["completed"] is False


def test_plan_adherence_does_not_credit_one_run_for_a_bike_session(
    client: TestClient, signup, database: Engine
):
    owner, headers = signup("plan-cross-sport")
    club = make_club(client, headers, name="Cross Club")
    challenge = make_challenge(
        client,
        headers,
        str(club["id"]),
        slug="plan-cross",
        mode="plan_adherence",
        target=100,
        starts="2026-12-01",
        ends="2026-12-01",
    )
    add_plan(database,
        owner,
        [
            ("2026-12-01", "running", 1200, "completed"),
            ("2026-12-01", "cycling", 1800, "planned"),
        ],
    )
    add_activity(database, owner, sport="run", start="2026-12-01T08:00:00Z", duration=1200)
    entry = join_challenge(client, headers, str(challenge["id"]))
    # One run completes the run session only; the unridden bike stays open.
    assert entry["progress_value"] == pytest.approx(50.0)
    assert entry["completed"] is False


def test_mono_sport_distance_respects_indoor_flag(
    client: TestClient, signup, database: Engine
):
    owner, headers = signup("mono-sport")
    club = make_club(client, headers, name="Mono Club")
    outdoor = make_challenge(
        client,
        headers,
        str(club["id"]),
        slug="outdoor-ride",
        mode="mono_sport_distance",
        target=35000,
        sport_filter="cycling",
        indoor_allowed=False,
    )
    mixed = make_challenge(
        client,
        headers,
        str(club["id"]),
        slug="any-ride",
        mode="mono_sport_distance",
        target=65000,
        sport_filter="cycling",
        indoor_allowed=True,
    )
    add_activity(database,
        owner,
        sport="bike",
        start="2026-12-01T08:00:00Z",
        distance=40000,
        gps=[(55.0, 37.0), (55.1, 37.1)],
    )
    add_activity(database,
        owner, sport="bike", start="2026-12-01T18:00:00Z", distance=30000, gps=[]
    )
    no_indoor = join_challenge(client, headers, str(outdoor["id"]))
    assert no_indoor["progress_value"] == pytest.approx(40000)
    with_indoor = join_challenge(client, headers, str(mixed["id"]))
    assert with_indoor["progress_value"] == pytest.approx(70000)


def test_device_file_requirement_excludes_manual_and_provider_rows(
    client: TestClient, signup, database: Engine
):
    owner, headers = signup("device-file")
    club = make_club(client, headers, name="Device Club")
    challenge = make_challenge(
        client,
        headers,
        str(club["id"]),
        slug="device-only",
        mode="moving_time",
        target=1,
        require_device_file=True,
    )
    add_activity(database, owner, sport="run", start="2026-12-01T08:00:00Z", duration=600)
    add_activity(database,
        owner,
        sport="run",
        start="2026-12-01T09:00:00Z",
        duration=7200,
        source="intervals_icu",
    )
    # A ``file`` link whose original was never archived proves nothing and is
    # excluded just like a manual row.
    add_activity(database,
        owner,
        sport="run",
        start="2026-12-01T10:00:00Z",
        duration=9999,
        source="file",
        artifact=False,
    )
    entry = join_challenge(client, headers, str(challenge["id"]))
    assert entry["progress_value"] == pytest.approx(600)
    assert entry["completed"] is True


# --- Prize showcase ---------------------------------------------------------


def test_prize_challenge_showcase_unlocks_personal_reward(
    client: TestClient, signup, database: Engine
):
    owner, headers = signup("prize-owner")
    club = make_club(client, headers, name="Prize Club")
    promo = make_challenge(
        client,
        headers,
        str(club["id"]),
        slug="spring-2027",
        mode="moving_time",
        target=100,
        require_device_file=True,
        reward_type="promo_code",
        reward_code_template="EH-{athlete}",
        draw_date="2026-12-20T12:00:00Z",
    )
    add_activity(database, owner, sport="run", start="2026-12-01T08:00:00Z", duration=200)
    add_activity(database,
        owner,
        sport="run",
        start="2026-12-01T09:00:00Z",
        duration=5000,
        source="intervals_icu",
    )
    entry = join_challenge(client, headers, str(promo["id"]), consent=True)
    assert entry["completed"] is True
    assert str(entry["unlocked_promo_code"]).startswith("EH-")
    assert entry["unlocked_certificate_id"] is None

    certificate = make_challenge(
        client,
        headers,
        str(club["id"]),
        slug="cert-2027",
        mode="moving_time",
        target=50,
        reward_type="certificate",
    )
    cert_entry = join_challenge(client, headers, str(certificate["id"]), consent=True)
    assert cert_entry["unlocked_certificate_id"] is not None
    assert cert_entry["unlocked_promo_code"] is None

    for challenge, reward_key, original in [
        (promo, "unlocked_promo_code", entry),
        (certificate, "unlocked_certificate_id", cert_entry),
    ]:
        revoked = join_challenge(client, headers, str(challenge["id"]), consent=False)
        assert revoked[reward_key] is None
        restored = join_challenge(client, headers, str(challenge["id"]), consent=True)
        assert restored[reward_key] == original[reward_key]

    other, other_headers = signup("prize-other")
    assert other is not None
    add_activity(database, other, sport="run", start="2026-12-01T11:00:00Z", duration=300)
    no_consent = join_challenge(client, other_headers, str(promo["id"]), consent=False)
    assert no_consent["completed"] is True
    assert no_consent["unlocked_promo_code"] is None

    consented = join_challenge(client, other_headers, str(promo["id"]), consent=True)
    assert consented["unlocked_promo_code"] is not None
    assert str(consented["unlocked_promo_code"]).startswith("EH-")
    # Two athletes created in the same millisecond share a UUIDv7 prefix, so a
    # personal code must not be derived from it.
    assert consented["unlocked_promo_code"] != entry["unlocked_promo_code"]

    public = client.get(f"{API}/c/spring-2027")
    assert public.status_code == 200, public.text
    assert public.headers["cache-control"] == "public, max-age=60"
    body = public.json()
    assert body["participant_count"] == 2
    assert body["target_value"] == 100
    assert body["require_device_file"] is True
    assert body["draw_in_seconds"] is not None and body["draw_in_seconds"] >= 0
    assert len(body["leaderboard"]) == 2
    assert body["leaderboard"][0]["athlete"].startswith("athlete-")
    assert "@example.org" not in public.text
    assert "EH-" not in public.text

    missing = client.get(f"{API}/c/does-not-exist")
    assert missing.status_code == 404


# --- Achievements -----------------------------------------------------------


def _green_week_fixture(database: Engine, owner: str, *, completed: int, hours: float) -> None:
    workouts = [
        (
            (date(2026, 11, 2) + timedelta(days=index % 7)).isoformat(),
            "running",
            600.0,
            "completed" if index < completed else "planned",
        )
        for index in range(10)
    ]
    add_plan(database, owner, workouts)
    add_activity(database,
        owner,
        sport="run",
        start="2026-11-04T07:00:00Z",
        duration=hours * 3600,
    )


def test_green_week_requires_adherence_without_overrun_or_burnout(
    client: TestClient, signup, database: Engine
):
    strong, strong_headers = signup("green-strong")
    _green_week_fixture(database, strong, completed=9, hours=6000 / 3600)
    awarded = client.post(
        f"{ACHIEVEMENTS}/evaluate",
        headers=strong_headers,
        params={"timezone": "Europe/Moscow", "week_start": "2026-11-02"},
    )
    assert awarded.status_code == 200, awarded.text
    keys = [item["achievement_key"] for item in awarded.json()["awarded"]]
    assert "green_week_90pct" in keys
    green = next(item for item in awarded.json()["awarded"]
                 if item["achievement_key"] == "green_week_90pct")
    assert green["category"] == "smart_discipline"
    repeated = client.post(
        f"{ACHIEVEMENTS}/evaluate",
        headers=strong_headers,
        params={"timezone": "Europe/Moscow", "week_start": "2026-11-02"},
    )
    assert "green_week_90pct" not in [
        item["achievement_key"] for item in repeated.json()["awarded"]
    ]
    listing = client.get(ACHIEVEMENTS, headers=strong_headers).json()
    categories = {item["category"] for item in listing["catalog"]}
    assert categories == {"competition", "milestone", "smart_discipline"}
    earned = {item["key"]: item for item in listing["catalog"]}
    assert earned["green_week_90pct"]["earned"] is True

    weak, weak_headers = signup("green-weak")
    _green_week_fixture(database, weak, completed=8, hours=6000 / 3600)
    weak_award = client.post(
        f"{ACHIEVEMENTS}/evaluate",
        headers=weak_headers,
        params={"timezone": "Europe/Moscow", "week_start": "2026-11-02"},
    )
    assert "green_week_90pct" not in [
        item["achievement_key"] for item in weak_award.json()["awarded"]
    ]

    overrun, overrun_headers = signup("green-overrun")
    _green_week_fixture(database, overrun, completed=9, hours=8000 / 3600)
    overrun_award = client.post(
        f"{ACHIEVEMENTS}/evaluate",
        headers=overrun_headers,
        params={"timezone": "Europe/Moscow", "week_start": "2026-11-02"},
    )
    assert "green_week_90pct" not in [
        item["achievement_key"] for item in overrun_award.json()["awarded"]
    ]

    tired, tired_headers = signup("green-tired")
    _green_week_fixture(database, tired, completed=9, hours=6000 / 3600)
    with database.begin() as db:
        db.execute(
            text(
                "INSERT INTO subjective_checkins (owner_id, local_date, fatigue) "
                "VALUES (:owner, '2026-11-05', 5)"
            ),
            {"owner": tired},
        )
    tired_award = client.post(
        f"{ACHIEVEMENTS}/evaluate",
        headers=tired_headers,
        params={"timezone": "Europe/Moscow", "week_start": "2026-11-02"},
    )
    assert "green_week_90pct" not in [
        item["achievement_key"] for item in tired_award.json()["awarded"]
    ]


# --- Surveys, feedback and coach access ------------------------------------


def test_survey_and_feedback_are_owner_and_linked_coach_only(
    client: TestClient, signup, database: Engine
):
    athlete, athlete_headers = signup("diary-athlete")
    coach, coach_headers = signup("diary-coach")
    _, stranger_headers = signup("diary-stranger")
    grant = client.put(
        f"{API}/athletes/{athlete}/coaches/{coach}",
        headers=athlete_headers,
        json={"role": "head", "can_read_health": False},
    )
    assert grant.status_code == 200, grant.text
    activity = add_activity(database, athlete)

    survey = client.post(
        f"{API}/activities/{activity}/survey",
        headers=athlete_headers,
        json={"rpe": 8, "feel": 3, "pain_flag": True, "note": "tight calf"},
    )
    assert survey.status_code == 201, survey.text
    assert survey.json()["rpe"] == 8

    assert (
        client.get(f"{API}/activities/{activity}/survey", headers=coach_headers).status_code
        == 200
    )
    assert (
        client.get(
            f"{API}/activities/{activity}/survey", headers=stranger_headers
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"{API}/activities/{activity}/survey",
            headers=coach_headers,
            json={"rpe": 5, "feel": 3},
        ).status_code
        == 403
    )

    feedback = client.post(
        f"{API}/activities/{activity}/feedback",
        headers=coach_headers,
        json={"body": "Keep the cadence high"},
    )
    assert feedback.status_code == 201, feedback.text
    thread = client.get(f"{API}/activities/{activity}/feedback", headers=athlete_headers)
    assert [item["body"] for item in thread.json()["messages"]] == [
        "Keep the cadence high"
    ]

    revoked = client.delete(
        f"{API}/athletes/{athlete}/coaches/{coach}", headers=athlete_headers
    )
    assert revoked.status_code == 204
    # The old coach JWT is still cryptographically valid; the grant is gone.
    assert (
        client.get(f"{API}/activities/{activity}/survey", headers=coach_headers).status_code
        == 403
    )
    assert (
        client.get(f"{API}/activities/{activity}/feedback", headers=coach_headers).status_code
        == 403
    )
    assert (
        client.post(
            f"{API}/activities/{activity}/feedback",
            headers=coach_headers,
            json={"body": "Still here?"},
        ).status_code
        == 403
    )


# --- Verified coach showcase ------------------------------------------------


def test_showcase_needs_consent_active_link_and_honours_anonymity(
    client: TestClient, signup, database: Engine
):
    athlete, athlete_headers = signup("showcase-athlete")
    coach, coach_headers = signup("showcase-coach")
    assert coach_headers is not None
    plan_day = date.today().isoformat()
    add_plan(database, athlete, [(plan_day, "running", 1200, "completed")])
    grant = client.put(
        f"{API}/athletes/{athlete}/coaches/{coach}",
        headers=athlete_headers,
        json={"role": "head", "can_read_health": False},
    )
    assert grant.status_code == 200, grant.text

    entry = client.post(
        f"{COACHES}/{coach}/showcase-entries",
        headers=athlete_headers,
        json={
            "headline": "Consistent 12 weeks",
            "metric_label": "plan_adherence_pct",
            "anonymized": True,
            "consent_showcase": True,
        },
    )
    assert entry.status_code == 201, entry.text
    public = client.get(f"{COACHES}/{coach}/showcase")
    assert public.status_code == 200, public.text
    # Consent revocation must be visible immediately, so a shared cache cannot
    # keep serving a named case.
    assert public.headers["cache-control"] == "no-store"
    cases = public.json()["cases"]
    assert len(cases) == 1
    assert cases[0]["verified"] is True
    assert cases[0]["metric_value"] == 100.0
    assert cases[0]["athlete"] == f"athlete-{athlete[:8]}"
    assert "@example.org" not in public.text

    named = client.post(
        f"{COACHES}/{coach}/showcase-entries",
        headers=athlete_headers,
        json={
            "headline": "Consistent 12 weeks",
            "metric_label": "plan_adherence_pct",
            "anonymized": False,
            "consent_showcase": True,
        },
    )
    assert named.status_code == 201, named.text
    named_page = client.get(f"{COACHES}/{coach}/showcase")
    assert "showcase-athlete@example.org" in named_page.text

    hidden = client.post(
        f"{COACHES}/{coach}/showcase-entries",
        headers=athlete_headers,
        json={
            "headline": "Consistent 12 weeks",
            "metric_label": "plan_adherence_pct",
            "anonymized": False,
            "consent_showcase": False,
        },
    )
    assert hidden.status_code == 201
    assert client.get(f"{COACHES}/{coach}/showcase").json()["cases"] == []

    approved = client.post(
        f"{COACHES}/{coach}/showcase-entries",
        headers=athlete_headers,
        json={
            "headline": "Consistent 12 weeks",
            "metric_label": "plan_adherence_pct",
            "anonymized": True,
            "consent_showcase": True,
        },
    )
    assert approved.status_code == 201
    assert len(client.get(f"{COACHES}/{coach}/showcase").json()["cases"]) == 1
    revoke = client.delete(
        f"{API}/athletes/{athlete}/coaches/{coach}", headers=athlete_headers
    )
    assert revoke.status_code == 204
    assert client.get(f"{COACHES}/{coach}/showcase").json()["cases"] == []

    _, stranger_headers = signup("showcase-stranger")
    assert (
        client.post(
            f"{COACHES}/{coach}/showcase-entries",
            headers=stranger_headers,
            json={
                "headline": "Fake",
                "metric_label": "plan_adherence_pct",
                "anonymized": True,
                "consent_showcase": True,
            },
        ).status_code
        == 403
    )


# --- Privacy headers, auth and sanitized validation -------------------------


def test_social_routes_are_private_sanitized_and_never_cached(
    client: TestClient, signup
):
    _, headers = signup("privacy-headers")
    assert client.get(ZONES).status_code == 401
    zones = client.get(ZONES, headers=headers)
    assert zones.status_code == 200
    assert zones.headers["cache-control"] == "no-store"
    achievements = client.get(ACHIEVEMENTS, headers=headers)
    assert achievements.headers["cache-control"] == "no-store"

    bad_zone = client.post(
        ZONES,
        headers=headers,
        json={"label": "Zero", "lat": 55.75, "lon": 37.61, "radius_m": 0},
    )
    assert bad_zone.status_code == 422
    assert bad_zone.json() == {"detail": "Invalid social input"}
    assert "55.75" not in bad_zone.text
    assert "Zero" not in bad_zone.text

    bad_club = client.post(
        CLUBS,
        headers=headers,
        json={"name": "Nowhere", "timezone": "Mars/Olympus"},
    )
    assert bad_club.status_code == 422
    assert bad_club.json() == {"detail": "Invalid social input"}

    club = make_club(client, headers, name="Validation Club")
    bad_challenge = client.post(
        f"{CLUBS}/{club['id']}/challenges",
        headers=headers,
        json={
            "name": "Broken",
            "slug": "broken",
            "mode": "mono_sport_distance",
            "target_value": 10,
            "starts_on": "2026-12-01",
            "ends_on": "2026-12-02",
        },
    )
    assert bad_challenge.status_code == 422
    assert bad_challenge.json() == {"detail": "Invalid social input"}

    challenge = make_challenge(
        client, headers, str(club["id"]), slug="private-challenge", mode="moving_time", target=10
    )
    detail = client.get(f"{CHALLENGES}/{challenge['id']}", headers=headers)
    assert detail.status_code == 200
    assert detail.headers["cache-control"] == "no-store"
    assert UUID(str(challenge["id"])).version == 7


# --- Reviewer regression tests ---------------------------------------------


def test_reviewer_regression_merged_group_file_provenance_and_moving_time(
    client: TestClient, signup, database: Engine
):
    owner_a, headers_a = signup("merge-order-a")
    owner_b, headers_b = signup("merge-order-b")
    club = make_club(client, headers_a, name="Merge Order Club")
    assert (
        client.post(f"{CLUBS}/{club['id']}/join", headers=headers_b).status_code == 201
    )

    time_challenge = make_challenge(
        client,
        headers_a,
        str(club["id"]),
        slug="merge-order-moving",
        mode="moving_time",
        target=500,
        require_device_file=True,
    )
    outdoor_challenge = make_challenge(
        client,
        headers_a,
        str(club["id"]),
        slug="merge-order-outdoor",
        mode="mono_sport_distance",
        sport_filter="running",
        indoor_allowed=False,
        target=4000,
        require_device_file=True,
    )

    # Order A: Intervals.icu imported first (canonical with moving_time=600),
    # followed by deduplicated GPX file (merged child with device artifact + GPS).
    canonical_a = add_activity(
        database,
        owner_a,
        sport="run",
        start="2026-12-01T08:00:00Z",
        duration=1800.0,
        moving_time=600.0,
        distance=5000.0,
        source="intervals_icu",
    )
    add_activity(
        database,
        owner_a,
        sport="run",
        start="2026-12-01T08:00:00Z",
        duration=1800.0,
        moving_time=None,
        distance=5000.0,
        merged_into=canonical_a,
        gps=[(55.0, 37.0), (55.01, 37.01)],
        source="file",
        artifact=True,
    )

    # Order B: GPX file uploaded first (canonical with moving_time=None),
    # followed by deduplicated Intervals.icu import (merged child with moving_time=600).
    canonical_b = add_activity(
        database,
        owner_b,
        sport="run",
        start="2026-12-01T08:00:00Z",
        duration=1800.0,
        moving_time=None,
        distance=5000.0,
        gps=[(55.0, 37.0), (55.01, 37.01)],
        source="file",
        artifact=True,
    )
    add_activity(
        database,
        owner_b,
        sport="run",
        start="2026-12-01T08:00:00Z",
        duration=1800.0,
        moving_time=600.0,
        distance=5000.0,
        merged_into=canonical_b,
        source="intervals_icu",
    )

    entry_time_a = join_challenge(client, headers_a, str(time_challenge["id"]))
    entry_time_b = join_challenge(client, headers_b, str(time_challenge["id"]))
    assert entry_time_a["progress_value"] == pytest.approx(600.0)
    assert entry_time_a["completed"] is True
    assert entry_time_b["progress_value"] == pytest.approx(600.0)
    assert entry_time_b["completed"] is True

    entry_dist_a = join_challenge(client, headers_a, str(outdoor_challenge["id"]))
    entry_dist_b = join_challenge(client, headers_b, str(outdoor_challenge["id"]))
    assert entry_dist_a["progress_value"] == pytest.approx(5000.0)
    assert entry_dist_b["progress_value"] == pytest.approx(5000.0)


def test_reviewer_regression_green_week_counts_planned_workouts_matched_by_activities(
    client: TestClient, signup, database: Engine
):
    athlete, headers = signup("green-matched")
    plan_resp = client.post(
        f"{API}/plans",
        headers=headers,
        json={
            "name": "Autumn Block",
            "goal": "endurance",
            "experience": "amateur_1_3y",
            "season_structure": "pyramid",
            "intensity_distribution": "polarized_80_20",
            "workout_focus": "endurance",
            "start_date": "2026-11-01",
            "end_date": "2026-11-30",
        },
    )
    assert plan_resp.status_code == 201, plan_resp.text
    plan_id = plan_resp.json()["id"]

    for scheduled_date, sport in (("2026-11-03", "running"), ("2026-11-05", "cycling")):
        workout = client.post(
            f"{API}/plans/{plan_id}/workouts",
            headers=headers,
            json={
                "scheduled_date": scheduled_date,
                "sport": sport,
                "name": f"{sport} Z2",
                "workout_dsl": "- 30m Z2",
            },
        )
        assert workout.status_code == 201, workout.text
        assert workout.json()["status"] == "planned"

    add_activity(
        database, athlete, sport="run", start="2026-11-03T08:00:00Z", duration=1800.0
    )
    add_activity(
        database, athlete, sport="bike", start="2026-11-05T08:00:00Z", duration=1800.0
    )

    awarded = client.post(
        f"{ACHIEVEMENTS}/evaluate",
        headers=headers,
        params={"timezone": "UTC", "week_start": "2026-11-02"},
    )
    assert awarded.status_code == 200, awarded.text
    assert "green_week_90pct" in [
        item["achievement_key"] for item in awarded.json()["awarded"]
    ]

    # Also verify CoachShowcase plan_adherence_pct reflects activity-matched planned sessions.
    coach, _ = signup("green-matched-coach")
    grant = client.put(
        f"{API}/athletes/{athlete}/coaches/{coach}",
        headers=headers,
        json={"role": "head", "can_read_health": False},
    )
    assert grant.status_code == 200, grant.text
    today = datetime.now(UTC).date()
    add_plan(database, athlete, [(today.isoformat(), "running", 1800.0, "planned")])
    add_activity(
        database,
        athlete,
        sport="run",
        start=f"{today.isoformat()}T09:00:00Z",
        duration=1800.0,
    )
    entry = client.post(
        f"{COACHES}/{coach}/showcase-entries",
        headers=headers,
        json={
            "headline": "Hit the weekly plan",
            "metric_label": "plan_adherence_pct",
            "anonymized": True,
            "consent_showcase": True,
        },
    )
    assert entry.status_code == 201, entry.text
    showcase_resp = client.get(f"{COACHES}/{coach}/showcase")
    assert showcase_resp.status_code == 200, showcase_resp.text
    assert showcase_resp.json()["cases"][0]["metric_value"] == 100.0


def test_reviewer_regression_anonymized_showcase_redacts_email_in_headline(
    client: TestClient, signup, database: Engine
):
    athlete, headers = signup("showcase-leak")
    coach, _ = signup("showcase-leak-coach")
    grant = client.put(
        f"{API}/athletes/{athlete}/coaches/{coach}",
        headers=headers,
        json={"role": "head", "can_read_health": False},
    )
    assert grant.status_code == 200, grant.text

    entry = client.post(
        f"{COACHES}/{coach}/showcase-entries",
        headers=headers,
        json={
            "headline": "PB for showcase-leak@example.org and backup@example.com",
            "metric_label": "challenge_completions",
            "anonymized": True,
            "consent_showcase": True,
        },
    )
    assert entry.status_code == 201, entry.text

    public = client.get(f"{COACHES}/{coach}/showcase")
    assert public.status_code == 200, public.text
    assert "showcase-leak@example.org" not in public.text
    assert "@example.org" not in public.text
    assert "backup@example.com" not in public.text
    assert f"athlete-{athlete[:8]}" in public.json()["cases"][0]["headline"]


def test_club_current_challenges_use_membership_and_club_date(client, signup):
    _, owner = signup("current-club")
    _, other = signup("current-outsider")
    club = make_club(client, owner, name="Hill Club", timezone=KIRITIMATI)
    today = date.today()
    make_challenge(
        client,
        owner,
        str(club["id"]),
        slug="hill-week",
        mode="moving_time",
        target=10,
        starts=str(today - timedelta(days=1)),
        ends=str(today + timedelta(days=2)),
    )
    make_challenge(
        client,
        owner,
        str(club["id"]),
        slug="old-hill",
        mode="moving_time",
        target=10,
        starts="2020-01-01",
        ends="2020-01-02",
    )
    route = f"{CLUBS}/current-challenges"
    assert client.get(route, headers=other).json() == []
    assert [c["slug"] for c in client.get(route, headers=owner).json()] == ["hill-week"]


def test_elevation_scores_one_measured_recording_per_group(client, signup, database):
    owner, headers = signup("climb-score")
    club = make_club(client, headers, name="Mountain Club")
    challenge = make_challenge(
        client,
        headers,
        str(club["id"]),
        slug="climb-metres",
        mode="mono_sport_elevation",
        sport_filter="cycling",
        target=12,
    )
    ride = add_activity(database, owner, sport="bike")
    duplicate = add_activity(database, owner, sport="bike", merged_into=ride)
    run = add_activity(database, owner, sport="run")
    for key in (ride, duplicate, run):
        with database.begin() as db:
            db.execute(
                text("""INSERT INTO activity_samples(activity_id,sampled_at,altitude_m)
                SELECT :key, timestamptz '2026-12-01 10:00Z' + i*interval '1 second', h
                FROM (VALUES (0,100),(1,110),(2,107),(3,109),(6,150)) AS pts(i,h)"""),
                {"key": key},
            )
    entry = join_challenge(client, headers, str(challenge["id"]))
    assert entry["progress_value"] == 12 and entry["completed"]
    again = client.post(f"{CHALLENGES}/{challenge['id']}/recompute", headers=headers)
    assert again.json()["progress_value"] == 12


def test_plan_choice_respects_prize_eligibility(client, signup, database):
    from sqlalchemy.orm import Session

    from endurance_api.services.coach_showcase import _metric

    owner, headers = signup("choice-prize")
    day = "2026-12-01"
    plan = add_plan(database, owner, [(day, "running", 1800, "planned"),
                                      (day, "running", 1800, "skipped")])
    provider = add_activity(database, owner, source="intervals_icu")
    file = add_activity(database, owner, start="2026-12-01T11:00:00Z")
    club = make_club(client, headers, name="Plan choices")
    prize = make_challenge(client, headers, str(club["id"]), slug="plan-prize",
                           mode="plan_adherence", target=100, require_device_file=True,
                           reward_type="promo_code", reward_code_template="EH-{athlete}",
                           draw_date="2026-12-20T12:00:00Z")

    def check(mode, target, personal, progress):
        week = client.get(f"{API}/calendar/week", headers=headers, params={"date": day}).json()
        run = next(w for w in week["days"][1]["planned"] if w["status"] != "skipped")
        path = f"{API}/calendar/{owner}/plans/{plan}/workouts/{run['id']}/match"
        assert client.put(path, headers=headers, json={
            "version": run["version"], "revision": run["choice"]["revision"],
            "mode": mode, "activity_id": target, "timezone": "UTC",
        }).status_code == 204
        with Session(database) as db:
            assert _metric(db, UUID(owner), "plan_adherence_pct", date.fromisoformat(day)) == (
                personal, "percent"
            )
        assert join_challenge(client, headers, str(prize["id"]))["progress_value"] == progress

    check("unlinked", None, 0, 0)
    check("manual", provider, 100, 0)
    check("manual", file, 100, 100)
    check("auto", None, 100, 100)

    # An explicit completion without a recording adds to the denominator only.
    add_plan(database, owner, [(day, "cycling", 1800, "completed")])
    assert join_challenge(client, headers, str(prize["id"]))["progress_value"] == 50


def test_old_cards_respect_new_and_expanded_zones(client, signup, database):
    owner, headers = signup("refresh-zones")
    run = add_activity(database, owner, gps=[(55.75, 37.61), (55.751, 37.61)])
    url = f"{API}/social/activities/{run}/publish"
    assert len(client.post(url, json={}, headers=headers).json()["clipped_track"]) == 2
    point = {"label": "Test", "lat": 55.75, "lon": 37.61, "radius_m": 50}
    key = client.post(ZONES, headers=headers, json=point).json()["id"]
    cards = f"{API}/social/cards"
    assert len(client.get(cards, headers=headers).json()[0]["clipped_track"]) == 1
    point["radius_m"] = 200
    assert client.put(ZONES + "/" + key, headers=headers, json=point).is_success
    assert not client.get(cards, headers=headers).json()[0]["clipped_track"]


def test_private_reimport_prevents_sharing_a_milestone(client, signup, database):
    from sqlalchemy.orm import Session

    from endurance_api.services.intervals_bridge import import_activities

    owner, auth = signup("refresh-milestones")
    add_activity(database, owner, start="2099-01-01T10:00:00Z", distance=43000)
    item = {"id": "ride", "type": "Ride", "distance": 100000, "elapsed_time": 12000,
            "start_date": "2020-01-02T10:00:00Z", "source": "OTHER", "private": False}

    def refresh(private: bool):
        with Session(database) as db, db.begin():
            import_activities(db, UUID(owner), "01", [item | {"private": private}])
        client.post(ACHIEVEMENTS + "/evaluate", headers=auth).raise_for_status()
        return {a["key"]: a for a in client.get(ACHIEVEMENTS, headers=auth).json()["catalog"]}

    visible = refresh(False)
    assert not visible["marathon_finisher"]["earned"]
    assert visible["first_century_ride"]["can_share"]
    hidden = refresh(True)
    assert hidden["first_century_ride"]["earned"]
    assert not hidden["first_century_ride"]["can_share"]
    with database.connect() as db:
        assert db.scalar(text("""
           SELECT auto_share_blocked FROM activities WHERE owner_id=:owner AND sport='bike'
        """), {"owner": owner})


def test_local_challenges_ignore_private_merged_and_future_runs(client, signup, database):
    owner, auth = signup("local-consent")
    club = make_club(client, auth, name="Private club")
    for day in ("2020-01-02", "2099-01-02"):
        run = add_activity(database, owner, start=day + "T06:00:00Z", distance=5100)
        if day.startswith("2020"):
            add_activity(database, owner, start=day + "T06:00:00Z", merged_into=run,
                         source="strava_api", private=True)
        race = make_challenge(client, auth, str(club["id"]), slug="privacy-" + day,
                              mode="mono_sport_distance", target=5000, starts=day, ends=day,
                              sport_filter="running")
        entry = join_challenge(client, auth, str(race["id"]))
        assert entry["progress_value"] == 0 and not entry["completed"]


def test_year_history(client: TestClient, database: Engine, signup):
    owner, headers = signup("year-owner")
    other, _ = signup("year-other")
    start = "2023-12-31T16:00:00Z"
    original = add_activity(database, owner, start=start, distance=5000)
    add_activity(database, owner, start=start, merged_into=original, distance=5000)
    add_activity(database, other, start=start)
    hidden = add_activity(
        database, owner, start="2024-02-29T01:00:00Z", source="strava_api", private=True
    )
    path = f"{API}/activities/summary/history"
    response = client.get(path, params={"timezone": KIRITIMATI}, headers=headers)
    assert response.status_code == 200
    assert response.json() == [
        {"id": str(original), "day": "2024-01-01", "sport": "run",
         "meters": 5000, "seconds": 1800, "share": True},
        {"id": str(hidden), "day": "2024-02-29", "sport": "run",
         "meters": None, "seconds": 1800, "share": False},
    ]
    assert client.get(path, params={"timezone": "bad"}, headers=headers).status_code == 422
