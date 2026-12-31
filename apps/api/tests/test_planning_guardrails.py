"""Black-box tests: axes, guardrails, thresholds, shift/undo, devices.

Every request goes through the real FastAPI app and the PostgreSQL/TimescaleDB
fixture.  The tests assert observable HTTP behaviour, not implementation text.
"""

from __future__ import annotations

import xml.etree.ElementTree as ET
from uuid import UUID

import endurance_core
from fastapi.testclient import TestClient
from sqlalchemy import Engine, text

API = "/api/v1"
PLANS = f"{API}/plans"
STATE = f"{API}/state-window"
METHOD = f"{API}/methodology"


def plan_body(**overrides: object) -> dict[str, object]:
    body: dict[str, object] = {
        "name": "Season",
        "goal": "endurance",
        "experience": "amateur_1_3y",
        "season_structure": "pyramid",
        "intensity_distribution": "polarized_80_20",
        "workout_focus": "endurance",
        "start_date": "2026-11-01",
        "end_date": "2027-02-01",
    }
    body.update(overrides)
    return body


def make_plan(client: TestClient, headers: dict[str, str], **overrides: object):
    response = client.post(PLANS, headers=headers, json=plan_body(**overrides))
    assert response.status_code == 201, response.text
    return response.json()


def add_workout(
    client: TestClient,
    headers: dict[str, str],
    plan_id: str,
    *,
    day: str,
    sport: str = "cycling",
    dsl: str = "- 60m Z2",
    name: str = "Workout",
    **kwargs: object,
):
    return client.post(
        f"{PLANS}/{plan_id}/workouts",
        headers=headers,
        json={
            "scheduled_date": day,
            "sport": sport,
            "name": name,
            "workout_dsl": dsl,
            **kwargs,
        },
    )


def workout_dates(client: TestClient, headers: dict[str, str], plan_id: str) -> list[str]:
    response = client.get(f"{PLANS}/{plan_id}/workouts", headers=headers)
    assert response.status_code == 200, response.text
    return [item["scheduled_date"] for item in response.json()["workouts"]]


def test_public_methodology_catalog_has_axes_science_and_collections(
    client: TestClient,
):
    ru = client.get(METHOD, params={"locale": "ru"})
    en = client.get(METHOD, params={"locale": "en"})
    assert ru.status_code == en.status_code == 200
    assert ru.headers.get("cache-control") != "no-store"
    assert set(ru.json()["axes"]) == {
        "season_structure",
        "intensity_distribution",
        "workout_focus",
    }
    assert len(ru.json()["axes"]["season_structure"]) == 4
    assert len(ru.json()["axes"]["intensity_distribution"]) == 4
    assert len(ru.json()["axes"]["workout_focus"]) == 3
    assert ru.json()["axes"]["season_structure"][0]["title"] != en.json()["axes"][
        "season_structure"
    ][0]["title"]
    science = ru.json()["science"]
    assert science and all(card["evidence_level"] for card in science)
    assert all(card["sources"] for card in science)
    assert {card["id"] for card in science} >= {"issurin_block", "seiler_polarized"}
    assert ru.json()["collections"]

    beginner = client.get(
        f"{METHOD}/navigator",
        params={"experience": "beginner_lt_1y", "goal": "endurance", "locale": "ru"},
    )
    assert beginner.status_code == 200
    body = beginner.json()
    assert body["recommended"]["season_structure"] == "linear"
    assert body["recommended"]["intensity_distribution"] == "polarized_80_20"
    assert body["availability"]["season_structure"]["block"] is False
    assert body["availability"]["intensity_distribution"]["norwegian_threshold"] is False
    assert body["science_cards"] and body["collections"]

    experienced = client.get(
        f"{METHOD}/navigator",
        params={
            "experience": "experienced_5y_plus",
            "goal": "strength_power",
            "locale": "en",
        },
    ).json()
    assert experienced["recommended"]["intensity_distribution"] == "norwegian_threshold"
    assert experienced["availability"]["season_structure"]["block"] is True


def test_beginner_guardrails_block_norwegian_block_and_large_jump(
    client: TestClient, signup
):
    _, headers = signup("guardrail-owner")
    check = client.post(
        f"{PLANS}/guardrails/check",
        headers=headers,
        json={
            "experience": "beginner_lt_1y",
            "season_structure": "block",
            "intensity_distribution": "norwegian_threshold",
            "previous_week_minutes": 300,
            "current_week_minutes": 400,
        },
    )
    assert check.status_code == 200
    codes = {violation["code"] for violation in check.json()["violations"]}
    assert codes == {
        "norwegian_threshold_requires_experience",
        "block_periodization_requires_experience",
        "weekly_load_jump_over_12_percent",
    }
    assert check.json()["allowed"] is False

    allowed_jump = client.post(
        f"{PLANS}/guardrails/check",
        headers=headers,
        json={
            "experience": "amateur_1_3y",
            "season_structure": "linear",
            "intensity_distribution": "polarized_80_20",
            "previous_week_minutes": 300,
            "current_week_minutes": 330,
        },
    ).json()
    assert allowed_jump["allowed"] is True

    blocked_plan = client.post(
        PLANS,
        headers=headers,
        json=plan_body(
            experience="beginner_lt_1y",
            season_structure="block",
            intensity_distribution="norwegian_threshold",
        ),
    )
    assert blocked_plan.status_code == 409
    assert blocked_plan.headers["cache-control"] == "no-store"
    assert {
        violation["code"]
        for violation in blocked_plan.json()["detail"]["violations"]
    } == {
        "norwegian_threshold_requires_experience",
        "block_periodization_requires_experience",
    }


def test_weekly_load_jump_requires_override_and_reason(client: TestClient, signup):
    _, headers = signup("jump-owner")
    plan = make_plan(client, headers)
    first = add_workout(
        client, headers, plan["id"], day="2026-11-02", dsl="- 60m Z2"
    )
    assert first.status_code == 201, first.text

    blocked = add_workout(
        client, headers, plan["id"], day="2026-11-09", dsl="- 90m Z2"
    )
    assert blocked.status_code == 409
    assert (
        blocked.json()["detail"]["violations"][0]["code"]
        == "weekly_load_jump_over_12_percent"
    )

    no_reason = add_workout(
        client,
        headers,
        plan["id"],
        day="2026-11-09",
        dsl="- 90m Z2",
        override=True,
    )
    assert no_reason.status_code == 409
    assert (
        no_reason.json()["detail"]["violations"][0]["code"]
        == "override_reason_required"
    )

    allowed = add_workout(
        client,
        headers,
        plan["id"],
        day="2026-11-09",
        dsl="- 90m Z2",
        override=True,
        override_reason="Planned overload before a recovery week",
    )
    assert allowed.status_code == 201, allowed.text
    assert allowed.json()["load_override_reason"] == (
        "Planned overload before a recovery week"
    )


def test_threshold_versioning_keeps_past_and_recalculates_future(
    client: TestClient, signup, database: Engine
):
    _, headers = signup("threshold-owner")
    plan = make_plan(client, headers)
    version = client.post(
        f"{API}/thresholds",
        headers=headers,
        json={"metric": "ftp_watts", "value": 200, "effective_from": "2026-11-01"},
    )
    assert version.status_code == 201, version.text

    november = add_workout(
        client,
        headers,
        plan["id"],
        day="2026-11-10",
        dsl="- 60m 100% FTP",
        name="November FTP",
    )
    assert november.status_code == 201, november.text
    assert november.json()["target_power_watts"] == 200.0
    december = add_workout(
        client,
        headers,
        plan["id"],
        day="2026-12-10",
        dsl="- 60m 100% FTP",
        name="December FTP",
    )
    assert december.status_code == 201, december.text
    assert december.json()["target_power_watts"] == 200.0

    completed = add_workout(
        client,
        headers,
        plan["id"],
        day="2026-12-15",
        dsl="- 60m 100% FTP",
        name="Completed FTP",
    )
    assert completed.status_code == 201, completed.text
    with database.begin() as db:
        db.execute(
            text("UPDATE planned_workouts SET status = 'completed' WHERE id = :id"),
            {"id": completed.json()["id"]},
        )

    raised = client.post(
        f"{API}/thresholds",
        headers=headers,
        json={
            "metric": "ftp_watts",
            "value": 250,
            "effective_from": "2026-12-01",
            "recalculate_future": True,
        },
    )
    assert raised.status_code == 201, raised.text
    assert raised.json()["recalculated_workouts"] == 1

    workouts = {
        item["name"]: item
        for item in client.get(
            f"{PLANS}/{plan['id']}/workouts", headers=headers
        ).json()["workouts"]
    }
    assert workouts["November FTP"]["target_power_watts"] == 200.0
    assert workouts["December FTP"]["target_power_watts"] == 250.0
    assert workouts["Completed FTP"]["target_power_watts"] == 200.0

    duplicate = client.post(
        f"{API}/thresholds",
        headers=headers,
        json={
            "metric": "ftp_watts",
            "value": 260,
            "effective_from": "2026-12-01",
        },
    )
    assert duplicate.status_code == 409

    no_recalc = client.post(
        f"{API}/thresholds",
        headers=headers,
        json={
            "metric": "ftp_watts",
            "value": 300,
            "effective_from": "2026-12-20",
            "recalculate_future": False,
        },
    )
    assert no_recalc.status_code == 201
    assert no_recalc.json()["recalculated_workouts"] == 0
    december_after = {
        item["name"]: item
        for item in client.get(
            f"{PLANS}/{plan['id']}/workouts", headers=headers
        ).json()["workouts"]
    }["December FTP"]
    assert december_after["target_power_watts"] == 250.0


def test_preview_apply_and_undo_are_atomic_and_owner_scoped(
    client: TestClient, signup
):
    _, headers = signup("shift-owner")
    _, other = signup("shift-other")
    plan = make_plan(client, headers)
    for day in ("2026-11-03", "2026-11-17"):
        assert add_workout(
            client, headers, plan["id"], day=day
        ).status_code == 201
    assert workout_dates(client, headers, plan["id"]) == ["2026-11-03", "2026-11-17"]

    preview = client.post(
        f"{PLANS}/{plan['id']}/preview-shift", headers=headers, json={"weeks": 1}
    )
    assert preview.status_code == 200, preview.text
    assert preview.json()["count"] == 2
    assert {change["to_date"] for change in preview.json()["changes"]} == {
        "2026-11-10",
        "2026-11-24",
    }
    # Preview writes nothing.
    assert workout_dates(client, headers, plan["id"]) == ["2026-11-03", "2026-11-17"]

    applied = client.post(
        f"{PLANS}/{plan['id']}/apply-shift", headers=headers, json={"weeks": 1}
    )
    assert applied.status_code == 200, applied.text
    assert applied.json()["applied"] == 2
    snapshot_id = applied.json()["snapshot_id"]
    assert UUID(snapshot_id).version == 7
    assert workout_dates(client, headers, plan["id"]) == ["2026-11-10", "2026-11-24"]

    undone = client.post(f"{PLANS}/{plan['id']}/undo", headers=headers)
    assert undone.status_code == 200, undone.text
    assert undone.json()["restored"] == 2
    assert workout_dates(client, headers, plan["id"]) == ["2026-11-03", "2026-11-17"]

    second_undo = client.post(f"{PLANS}/{plan['id']}/undo", headers=headers)
    assert second_undo.status_code == 404

    for route in ("preview-shift", "apply-shift", "undo"):
        body = {"weeks": 1} if route != "undo" else None
        foreign = client.post(
            f"{PLANS}/{plan['id']}/{route}",
            headers=other,
            json=body,
        )
        assert foreign.status_code == 404, (route, foreign.text)
    assert client.get(f"{PLANS}/{plan['id']}", headers=other).status_code == 404
    assert client.post(f"{PLANS}/{plan['id']}/undo").status_code == 401


def test_wahoo_dual_target_warns_before_export_and_other_formats_export(
    client: TestClient, signup
):
    _, headers = signup("device-owner")
    plan = make_plan(client, headers, goal="speed", workout_focus="speed")
    dual = add_workout(
        client,
        headers,
        plan["id"],
        day="2026-11-04",
        sport="running",
        dsl="- 30m Pace 4:30/km + HR 150",
        name="Dual target",
    )
    assert dual.status_code == 201, dual.text

    wahoo = client.post(
        f"{API}/workouts/preview-device",
        headers=headers,
        json={
            "sport": "running",
            "workout_dsl": "- 30m Pace 4:30/km + HR 150",
            "device": "wahoo",
        },
    )
    assert wahoo.status_code == 200, wahoo.text
    assert wahoo.json()["compatibility"]["compatible"] is True
    assert {
        warning["code"]
        for warning in wahoo.json()["compatibility"]["warnings"]
    } == {"wahoo_dual_target"}
    assert wahoo.json()["plan"]["duration_sec"] == 1800

    garmin = client.post(
        f"{API}/workouts/preview-device",
        headers=headers,
        json={
            "sport": "running",
            "workout_dsl": "- 30m Pace 4:30/km + HR 150",
            "device": "garmin",
        },
    ).json()
    assert garmin["compatibility"]["warnings"] == []

    dual_id = dual.json()["id"]
    blocked = client.post(
        f"{PLANS}/{plan['id']}/workouts/{dual_id}/export",
        headers=headers,
        params={"format": "fit", "device": "wahoo"},
    )
    assert blocked.status_code == 409, blocked.text
    assert blocked.json()["detail"]["requires_acknowledgement"] is True
    assert {
        warning["code"]
        for warning in blocked.json()["detail"]["compatibility"]["warnings"]
    } == {"wahoo_dual_target"}

    exported = client.post(
        f"{PLANS}/{plan['id']}/workouts/{dual_id}/export",
        headers=headers,
        params={"format": "fit", "device": "wahoo", "acknowledge_warnings": True},
    )
    assert exported.status_code == 200, exported.text
    assert exported.content.startswith(b"\x0e")
    assert "attachment" in exported.headers["content-disposition"]

    ftp = client.post(
        f"{API}/thresholds",
        headers=headers,
        json={"metric": "ftp_watts", "value": 250, "effective_from": "2026-11-01"},
    )
    assert ftp.status_code == 201
    power = add_workout(
        client,
        headers,
        plan["id"],
        day="2026-11-05",
        sport="cycling",
        dsl="- 3x (5m 100% FTP / 2m 50% FTP)",
        name="Power reps",
    )
    assert power.status_code == 201, power.text
    assert power.json()["duration_sec"] == 1260.0
    assert power.json()["target_power_watts"] == 250.0
    power_id = power.json()["id"]
    for fmt in ("zwo", "erg", "mrc", "ics"):
        response = client.post(
            f"{PLANS}/{plan['id']}/workouts/{power_id}/export",
            headers=headers,
            params={"format": fmt, "device": "garmin"},
        )
        assert response.status_code == 200, (fmt, response.text)
        assert response.content
    zwo = client.post(
        f"{PLANS}/{plan['id']}/workouts/{power_id}/export",
        headers=headers,
        params={"format": "zwo", "device": "garmin"},
    )
    assert b"<workout>" in zwo.content

    bad_device = client.post(
        f"{API}/workouts/preview-device",
        headers=headers,
        json={"sport": "running", "workout_dsl": "- 10m Z2", "device": "sundial"},
    )
    assert bad_device.status_code == 422
    assert bad_device.json()["detail"] == "Invalid planning input"


def test_state_window_uses_planned_workouts_when_query_is_empty(
    client: TestClient, signup
):
    _, headers = signup("state-plan-owner")
    plan = make_plan(client, headers)
    workout = add_workout(
        client, headers, plan["id"], day="2026-11-02", dsl="- 60m Z2"
    )
    assert workout.status_code == 201, workout.text

    automatic = client.get(
        STATE, headers=headers, params={"date": "2026-11-02", "zone_offset": "+00:00"}
    )
    assert automatic.status_code == 200, automatic.text
    assert automatic.json()["load"]["day"]["planned_seconds"] == 3600.0
    assert automatic.json()["load"]["week"]["planned_seconds"] == 3600.0

    explicit = client.get(
        STATE,
        headers=headers,
        params={
            "date": "2026-11-02",
            "zone_offset": "+00:00",
            "planned_duration_minutes": 30,
        },
    ).json()
    assert explicit["load"]["day"]["planned_seconds"] == 1800.0

    empty = client.get(
        STATE, headers=headers, params={"date": "2026-11-16", "zone_offset": "+00:00"}
    ).json()
    assert empty["load"]["day"]["planned_seconds"] is None
    assert empty["load"]["week"]["planned_seconds"] is None
    assert empty["load"]["day"]["status"] == "unknown"


def test_extended_coach_roles_and_private_routes_are_no_store(
    client: TestClient, signup, database: Engine
):
    athlete, owner = signup("roles-athlete")
    base = f"{API}/athletes/{athlete}"
    for index, role in enumerate(("running", "cycling", "strength", "assistant")):
        coach, _ = signup(f"roles-coach-{index}")
        response = client.put(
            f"{base}/coaches/{coach}",
            headers=owner,
            json={"role": role, "can_read_health": False},
        )
        assert response.status_code == 200, response.text
        assert response.json()["role"] == role
    invalid = client.put(
        f"{base}/coaches/{athlete}", headers=owner, json={"role": "chef"}
    )
    # A self-grant is rejected before the role is stored; both are 4xx.
    assert invalid.status_code in (403, 422)
    with database.connect() as db:
        roles = set(
            db.scalars(
                text(
                    "SELECT role FROM coach_athlete_links WHERE athlete_id = :id"
                ),
                {"id": athlete},
            ).all()
        )
    assert roles >= {"running", "cycling", "strength", "assistant"}

    unauth = client.get(PLANS)
    assert unauth.status_code == 401
    assert unauth.headers["cache-control"] == "no-store"

    _, headers = signup("cache-plan-owner")
    plan = make_plan(client, headers)
    bad = client.post(
        PLANS,
        headers=headers,
        json=plan_body(name="x" * 200, secret_marker="must-not-leak"),
    )
    assert bad.status_code == 422
    assert bad.json()["detail"] == "Invalid planning input"
    assert "must-not-leak" not in bad.text
    assert bad.headers["cache-control"] == "no-store"
    assert client.get(f"{PLANS}/{plan['id']}", headers=headers).status_code == 200
    assert client.post(f"{PLANS}/{plan['id']}/undo", headers=headers).status_code == 404


def test_apply_shift_blocks_beginner_load_jump_without_override(
    client: TestClient, signup
):
    _, headers = signup("shift-guard-owner")
    plan = make_plan(
        client,
        headers,
        experience="beginner_lt_1y",
        season_structure="linear",
        intensity_distribution="polarized_80_20",
    )
    other_plan = make_plan(client, headers, name="Second season")
    assert add_workout(
        client, headers, plan["id"], day="2026-11-09"
    ).status_code == 201
    assert add_workout(
        client, headers, other_plan["id"], day="2026-11-16"
    ).status_code == 201

    # Moving the 09.11 load into 16.11 doubles that owner-wide week (7200 vs 3600).
    blocked = client.post(
        f"{PLANS}/{plan['id']}/apply-shift", headers=headers, json={"weeks": 1}
    )
    assert blocked.status_code == 409, blocked.text
    assert (
        blocked.json()["detail"]["violations"][0]["code"]
        == "weekly_load_jump_over_12_percent"
    )
    assert workout_dates(client, headers, plan["id"]) == ["2026-11-09"]

    no_reason = client.post(
        f"{PLANS}/{plan['id']}/apply-shift",
        headers=headers,
        json={"weeks": 1, "override": True},
    )
    assert no_reason.status_code == 409, no_reason.text
    assert (
        no_reason.json()["detail"]["violations"][0]["code"]
        == "override_reason_required"
    )

    allowed = client.post(
        f"{PLANS}/{plan['id']}/apply-shift",
        headers=headers,
        json={
            "weeks": 1,
            "override": True,
            "override_reason": "Planned camp week",
        },
    )
    assert allowed.status_code == 200, allowed.text
    assert workout_dates(client, headers, plan["id"]) == ["2026-11-16"]
    assert workout_dates(client, headers, other_plan["id"]) == ["2026-11-16"]


def test_shift_recalculates_future_targets_and_undo_keeps_new_workouts(
    client: TestClient, signup
):
    _, headers = signup("shift-threshold-owner")
    plan = make_plan(client, headers)
    assert client.post(
        f"{API}/thresholds",
        headers=headers,
        json={"metric": "ftp_watts", "value": 200, "effective_from": "2026-11-01"},
    ).status_code == 201
    moved = add_workout(
        client,
        headers,
        plan["id"],
        day="2026-11-30",
        dsl="- 60m 100% FTP",
        name="Move me",
    )
    assert moved.status_code == 201, moved.text
    assert moved.json()["target_power_watts"] == 200.0
    assert client.post(
        f"{API}/thresholds",
        headers=headers,
        json={"metric": "ftp_watts", "value": 250, "effective_from": "2026-12-01"},
    ).status_code == 201

    applied = client.post(
        f"{PLANS}/{plan['id']}/apply-shift", headers=headers, json={"weeks": 1}
    )
    assert applied.status_code == 200, applied.text
    after_shift = {
        item["name"]: item
        for item in client.get(
            f"{PLANS}/{plan['id']}/workouts", headers=headers
        ).json()["workouts"]
    }["Move me"]
    assert after_shift["scheduled_date"] == "2026-12-07"
    assert after_shift["target_power_watts"] == 250.0

    # A version added after the snapshot must still govern the restored date.
    assert client.post(
        f"{API}/thresholds",
        headers=headers,
        json={"metric": "ftp_watts", "value": 225, "effective_from": "2026-11-29"},
    ).status_code == 201
    later = add_workout(
        client,
        headers,
        plan["id"],
        day="2026-12-14",
        dsl="- 45m 100% FTP",
        name="Added later",
    )
    assert later.status_code == 201, later.text

    undone = client.post(f"{PLANS}/{plan['id']}/undo", headers=headers)
    assert undone.status_code == 200, undone.text
    workouts = {
        item["name"]: item
        for item in client.get(
            f"{PLANS}/{plan['id']}/workouts", headers=headers
        ).json()["workouts"]
    }
    assert set(workouts) == {"Move me", "Added later"}
    assert workouts["Move me"]["scheduled_date"] == "2026-11-30"
    assert workouts["Move me"]["target_power_watts"] == 225.0
    assert workouts["Added later"]["target_power_watts"] == 250.0


def test_css_distance_parsing_and_zero_pace_rejected(client: TestClient, signup):
    _, headers = signup("css-owner")
    assert client.post(
        f"{API}/thresholds",
        headers=headers,
        json={"metric": "css_mps", "value": 1.25, "effective_from": "2026-11-01"},
    ).status_code == 201

    plain = client.post(
        f"{API}/workouts/preview-device",
        headers=headers,
        json={
            "sport": "swimming",
            "workout_dsl": "- 100m CSS",
            "device": "garmin",
            "threshold_date": "2026-11-01",
        },
    )
    assert plain.status_code == 200, plain.text
    assert plain.json()["plan"]["duration_sec"] == 80
    assert plain.json()["plan"]["distance_m"] == 100

    offset = client.post(
        f"{API}/workouts/preview-device",
        headers=headers,
        json={
            "sport": "swimming",
            "workout_dsl": "- 3x (100m CSS+2s / 20s rest)",
            "device": "garmin",
            "threshold_date": "2026-11-01",
        },
    )
    assert offset.status_code == 200, offset.text
    assert offset.json()["plan"]["duration_sec"] == 306
    assert offset.json()["plan"]["distance_m"] == 300

    zero_pace = client.post(
        f"{API}/workouts/preview-device",
        headers=headers,
        json={
            "sport": "running",
            "workout_dsl": "- 10m Pace 0:00/km",
            "device": "garmin",
        },
    )
    assert zero_pace.status_code == 422, zero_pace.text
    assert zero_pace.json()["detail"] == "Invalid planning input"
    assert zero_pace.headers["cache-control"] == "no-store"


def test_fit_export_handles_cyrillic_names_and_keeps_target_cues(
    client: TestClient, signup
):
    _, headers = signup("fit-owner")
    plan = make_plan(client, headers, goal="speed", workout_focus="speed")
    workout = add_workout(
        client,
        headers,
        plan["id"],
        day="2026-11-04",
        sport="running",
        dsl="- 30m Pace 4:30/km + HR 150",
        name="Порог",
    )
    assert workout.status_code == 201, workout.text
    exported = client.post(
        f"{PLANS}/{plan['id']}/workouts/{workout.json()['id']}/export",
        headers=headers,
        params={"format": "fit", "device": "garmin"},
    )
    assert exported.status_code == 200, exported.text
    assert exported.content.startswith(b"\x0e")
    disposition = exported.headers["content-disposition"]
    assert "attachment" in disposition
    assert "filename*=UTF-8''2026-11-04-%D0%9F%D0%BE%D1%80%D0%BE%D0%B3.fit" in disposition
    # FIT has no native pace/HR target fields; the cues must survive as step notes.
    assert b"Pace 4:30/km" in exported.content
    assert b"HR 150 bpm" in exported.content


def test_reviewer_regressions_css_shift_wahoo_power_hr_zwo_interleaving_and_fit_power(
    client: TestClient, signup
):
    # 1. Shifting a swim CSS workout across a CSS change must evaluate new weekly duration.
    _, beginner_headers = signup("shift-css-beginner")
    beginner_plan = make_plan(
        client,
        beginner_headers,
        experience="beginner_lt_1y",
        season_structure="linear",
        intensity_distribution="polarized_80_20",
    )
    assert client.post(
        f"{API}/thresholds",
        headers=beginner_headers,
        json={"metric": "css_mps", "value": 1.25, "effective_from": "2026-11-01"},
    ).status_code == 201
    swim = add_workout(
        client,
        beginner_headers,
        beginner_plan["id"],
        day="2026-11-30",
        sport="swimming",
        dsl="- 100m CSS",
        name="CSS test",
    )
    assert swim.status_code == 201, swim.text
    assert swim.json()["duration_sec"] == 80.0
    assert client.post(
        f"{API}/thresholds",
        headers=beginner_headers,
        json={
            "metric": "css_mps",
            "value": 1.0,
            "effective_from": "2026-12-01",
            "recalculate_future": False,
        },
    ).status_code == 201

    blocked = client.post(
        f"{PLANS}/{beginner_plan['id']}/apply-shift",
        headers=beginner_headers,
        json={"weeks": 1},
    )
    assert blocked.status_code == 409, blocked.text
    assert (
        blocked.json()["detail"]["violations"][0]["code"]
        == "weekly_load_jump_over_12_percent"
    )
    assert workout_dates(client, beginner_headers, beginner_plan["id"]) == ["2026-11-30"]

    allowed = client.post(
        f"{PLANS}/{beginner_plan['id']}/apply-shift",
        headers=beginner_headers,
        json={"weeks": 1, "override": True, "override_reason": "Coach approved"},
    )
    assert allowed.status_code == 200, allowed.text
    shifted = client.get(
        f"{PLANS}/{beginner_plan['id']}/workouts", headers=beginner_headers
    ).json()["workouts"][0]
    assert shifted["scheduled_date"] == "2026-12-07"
    assert shifted["duration_sec"] == 100.0

    # 2. Wahoo must warn on Power + HR dual targets too.
    _, headers = signup("wahoo-zwo-fit-owner")
    wahoo_power = client.post(
        f"{API}/workouts/preview-device",
        headers=headers,
        json={
            "sport": "cycling",
            "workout_dsl": "- 4m 240W + HR 150",
            "device": "wahoo",
        },
    )
    assert wahoo_power.status_code == 200, wahoo_power.text
    assert {
        w["code"] for w in wahoo_power.json()["compatibility"]["warnings"]
    } == {"wahoo_dual_target"}

    # 3 & 4. Repeat intervals must alternate in ZWO/ERG/MRC and keep power in FIT.
    plan = make_plan(client, headers)
    assert client.post(
        f"{API}/thresholds",
        headers=headers,
        json={"metric": "ftp_watts", "value": 250, "effective_from": "2026-11-01"},
    ).status_code == 201
    intervals = add_workout(
        client,
        headers,
        plan["id"],
        day="2026-11-05",
        sport="cycling",
        dsl="5x (4m 105% FTP / 2m 55% FTP)",
        name="VO2 Intervals",
    )
    assert intervals.status_code == 201, intervals.text
    wid = intervals.json()["id"]

    zwo = client.post(
        f"{PLANS}/{plan['id']}/workouts/{wid}/export",
        headers=headers,
        params={"format": "zwo", "device": "garmin"},
    )
    assert zwo.status_code == 200, zwo.text
    root = ET.fromstring(zwo.content)
    pairs = [
        (el.attrib["Duration"], el.attrib["Power"])
        for el in root.findall("./workout/SteadyState")
    ]
    assert pairs == [("240", "1.05"), ("120", "0.55")] * 5

    fit = client.post(
        f"{PLANS}/{plan['id']}/workouts/{wid}/export",
        headers=headers,
        params={"format": "fit", "device": "garmin"},
    )
    assert fit.status_code == 200, fit.text
    decoded = endurance_core.decode_fit_workout(fit.content)
    assert len(decoded["steps"]) == 1
    repeat_step = decoded["steps"][0]["step"]
    assert repeat_step["kind"] == "repeat"
    assert repeat_step["count"] == 5
    child0, child1 = repeat_step["steps"]
    assert child0 == {
        "kind": "time",
        "seconds": 240,
        "power_watts": 262,
        "notes": "Power 262W (105% FTP)",
    }
    assert child1 == {
        "kind": "time",
        "seconds": 120,
        "power_watts": 138,
        "notes": "Power 138W (55% FTP)",
    }


def test_explicit_power_range_stays_exact_and_zone_follows_ftp(client, signup):
    _, headers = signup("power-range")
    plan = make_plan(client, headers)
    assert client.post(
        f"{API}/thresholds",
        headers=headers,
        json={"metric": "ftp_watts", "value": 230, "effective_from": "2026-11-01"},
    ).status_code == 201
    explicit = add_workout(
        client, headers, plan["id"], day="2026-11-05", sport="cycling",
        dsl="45m 150-170W", name="Exact range",
    )
    assert explicit.status_code == 201, explicit.text
    body = explicit.json()
    assert body["workout_dsl"] == "45m 150-170W"
    assert body["duration_sec"] == 2700.0
    assert body["target_power_watts"] == 160.0
    zone = add_workout(
        client, headers, plan["id"], day="2026-11-06", sport="cycling",
        dsl="45m Z2", name="Zone ride",
    )
    assert zone.status_code == 201, zone.text
    assert zone.json()["target_power_watts"] == 161.0
    preview = client.post(
        f"{API}/workouts/preview-device", headers=headers,
        json={"sport": "cycling", "workout_dsl": "45m 150-170W", "device": "garmin"},
    )
    assert preview.status_code == 200, preview.text
    assert preview.json()["plan"]["primary"]["power_range_watts"] == [150.0, 170.0]
    fit = client.post(
        f"{PLANS}/{plan['id']}/workouts/{body['id']}/export",
        headers=headers, params={"format": "fit", "device": "garmin"},
    )
    assert fit.status_code == 200, fit.text
    decoded = endurance_core.decode_fit_workout(fit.content)
    assert decoded["steps"][0]["step"] == {
        "kind": "time",
        "seconds": 2700,
        "power_watts": 150,
        "power_watts_high": 170,
        "notes": "Power 150-170W",
    }


def test_cp_uses_dated_sport_threshold_and_exports_relative_to_ftp(client, signup):
    _, headers = signup("cp-blocks")
    plan = make_plan(client, headers)["id"]
    dsl = "4x (3m 105% CP / 2m 55% FTP)"
    workout = add_workout(client, headers, plan, day="2026-12-02", sport="running", dsl=dsl)
    assert workout.status_code == 201, workout.text
    assert workout.json()["target_power_watts"] is None
    for metric, watts, date in [
        ("cycling_cp_watts", 280, "2026-11-01"),
        ("running_cp_watts", 300, "2026-12-01"), ("running_cp_watts", 350, "2026-12-03"),
    ]:
        r = client.post(f"{API}/thresholds", headers=headers, json={
            "metric": metric, "value": watts, "effective_from": date,
        })
        assert r.status_code == 201, r.text
    row = client.get(f"{PLANS}/{plan}/workouts", headers=headers).json()["workouts"][0]
    assert row["target_power_watts"] == 315
    assert row["workout_dsl"] == dsl
    bike = add_workout(client, headers, plan, day="2026-12-02", sport="cycling", dsl="5m 50% CP")
    assert bike.json()["target_power_watts"] == 140
    bike_export = f"{PLANS}/{plan}/workouts/{bike.json()['id']}/export"
    erg = client.post(bike_export, headers=headers, params={"format": "erg"})
    assert erg.status_code == 200 and "140.000" in erg.text
    assert client.post(bike_export, headers=headers, params={"format": "zwo"}).status_code == 422
    ftp = client.post(f"{API}/thresholds", headers=headers, json={
        "metric": "ftp_watts", "value": 200, "effective_from": "2026-11-01",
    })
    assert ftp.status_code == 201
    export = f"{PLANS}/{plan}/workouts/{row['id']}/export"
    zwo = client.post(export, headers=headers, params={"format": "zwo"})
    assert zwo.status_code == 200, zwo.text
    assert b'Power="1.575' in zwo.content and b'Power="0.55' in zwo.content
    fit = client.post(export, headers=headers, params={"format": "fit"})
    assert fit.status_code == 200 and b"315W (105% CP)" in fit.content


def test_patch_plan_updates_experience_and_enforces_guardrails(client: TestClient, signup):
    _, owner_headers = signup("plan-exp-owner")
    _, other_headers = signup("plan-exp-other")
    plan = make_plan(
        client,
        owner_headers,
        experience="beginner_lt_1y",
        season_structure="linear",
        intensity_distribution="polarized_80_20",
    )

    updated = client.patch(
        f"{PLANS}/{plan['id']}",
        headers=owner_headers,
        json={"experience": "experienced_5y_plus"},
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["id"] == plan["id"]
    assert body["start_date"] == plan["start_date"]
    assert body["experience"] == "experienced_5y_plus"

    fetched = client.get(f"{PLANS}/{plan['id']}", headers=owner_headers)
    assert fetched.status_code == 200
    assert fetched.json()["experience"] == "experienced_5y_plus"

    foreign = client.patch(
        f"{PLANS}/{plan['id']}",
        headers=other_headers,
        json={"experience": "amateur_1_3y"},
    )
    assert foreign.status_code == 404

    invalid = client.patch(
        f"{PLANS}/{plan['id']}",
        headers=owner_headers,
        json={"experience": "experienced_5y_plus", "extra_field": "nope"},
    )
    assert invalid.status_code == 422

    advanced = make_plan(
        client,
        owner_headers,
        experience="experienced_5y_plus",
        season_structure="block",
        intensity_distribution="norwegian_threshold",
    )
    blocked = client.patch(
        f"{PLANS}/{advanced['id']}",
        headers=owner_headers,
        json={"experience": "beginner_lt_1y"},
    )
    assert blocked.status_code == 409
    assert {
        violation["code"]
        for violation in blocked.json()["detail"]["violations"]
    } == {
        "norwegian_threshold_requires_experience",
        "block_periodization_requires_experience",
    }
    assert (
        client.get(f"{PLANS}/{advanced['id']}", headers=owner_headers).json()["experience"]
        == "experienced_5y_plus"
    )


def test_pace_changes_leave_unrelated_garmin_versions_untouched(
    client: TestClient, signup, database: Engine
):
    _, headers = signup("pace-versions")
    plan = make_plan(client, headers)
    for i, sport in enumerate(("cycling", "running", "swimming", "running"), 1):
        response = add_workout(
            client, headers, plan["id"], day=f"2026-12-0{i}", sport=sport, name=str(i)
        )
        assert response.status_code == 201, response.text

    def versions():
        with database.connect() as db:
            rows = db.execute(
                text("SELECT name, updated_at FROM planned_workouts WHERE plan_id = :id"),
                {"id": plan["id"]},
            )
            return {name: version for name, version in rows}

    for metric, value, day, changed in (
        ("threshold_pace_sec_km", 300, 4, "4"),
        ("threshold_pace_sec_km", 345, 1, "2"),
        ("css_mps", 1, 1, "3"),
    ):
        before = versions()
        saved = client.post(
            f"{API}/thresholds", headers=headers,
            json={"metric": metric, "value": value, "effective_from": f"2026-12-0{day}"},
        )
        assert saved.status_code == 201, saved.text
        assert saved.json()["recalculated_workouts"] == 1
        assert {k for k, v in versions().items() if before[k] != v} == {changed}
