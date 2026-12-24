"""MCP upgrades: season overview, week batch proposals, workout edits, public issuer."""

from __future__ import annotations

from datetime import date

from fastapi.testclient import TestClient
from sqlalchemy import Engine, text
from test_mcp_and_scoped_tokens import AI, API, SCOPES, call, issue
from test_planning_guardrails import add_workout, make_plan, workout_dates

from endurance_api.core.config import Settings
from endurance_api.main import create_app


def _item(day: str, sport: str, name: str, dsl: str) -> dict[str, str]:
    return {"scheduled_date": day, "sport": sport, "name": name, "workout_dsl": dsl}


def test_public_origin_controls_oauth_and_starter_kit(database: Engine):
    settings = Settings(
        database_url=str(database.url),
        secret_key="x" * 64,
        rp_id="app.example.org",
        origin="http://localhost:8080",
        public_origin="https://app.example.org",
        telegram_client_id="",
        smtp_host="",
        smtp_port=587,
        smtp_from="",
        smtp_user="",
        smtp_password="",
    )
    app = create_app(settings=settings)
    with TestClient(app) as client:
        meta = client.get("/.well-known/oauth-authorization-server").json()
        res = client.get("/.well-known/oauth-protected-resource").json()
        assert meta["issuer"] == "https://app.example.org"
        assert meta["token_endpoint"] == "https://app.example.org/api/v1/oauth/token"
        assert res["resource"] == "https://app.example.org/api/mcp"


def test_mcp_guide_returns_all_plans_mesoblocks_and_date_range(client, signup, database):
    owner_id, actor = signup("mcp-season-view")
    _, auth = issue(client, actor, SCOPES)

    plan = make_plan(
        client,
        actor,
        name="Spring Marathon",
        start_date="2026-11-01",
        end_date="2027-04-30",
    )
    with database.begin() as db:
        db.execute(
            text("""
                INSERT INTO meso_blocks (
                    owner_id, plan_id, position, name, focus, start_date, end_date
                ) VALUES
                    (:o, :p, 1, 'Base 1', 'base', '2026-11-01', '2026-12-31'),
                    (:o, :p, 2, 'Build 1', 'build', '2027-01-01', '2027-02-28')
            """),
            {"o": owner_id, "p": plan["id"]},
        )

    for day in ("2026-12-07", "2026-12-09", "2026-12-12"):
        res = add_workout(client, actor, plan["id"], day=day, sport="running", dsl="- 45m Z2")
        assert res.is_success

    resp = call(
        client,
        auth,
        "get_methodology_guide",
        locale="en",
        day="2026-12-05",
        from_date="2026-12-07",
        to_date="2026-12-13",
    )
    assert resp.status_code == 200
    guide = resp.json()["result"]["structuredContent"]
    assert len(guide["all_plans"]) == 1
    assert [b["name"] for b in guide["meso_blocks"]] == ["Base 1", "Build 1"]
    assert [w["scheduled_date"] for w in guide["planned_workouts"]] == [
        "2026-12-07",
        "2026-12-09",
        "2026-12-12",
    ]


def test_mcp_plan_week_batch_and_edit_workout_with_atomic_undo(client, signup, database):
    _, actor = signup("mcp-week-batch")
    _, auth = issue(client, actor, SCOPES)

    plan = make_plan(
        client,
        actor,
        experience="amateur_1_3y",
        start_date="2026-11-01",
        end_date="2027-03-01",
    )["id"]

    # Baseline previous week: 180 minutes total.
    assert add_workout(
        client, actor, plan, day="2026-11-30", sport="running", dsl="- 90m Z2"
    ).is_success
    assert add_workout(
        client, actor, plan, day="2026-12-02", sport="running", dsl="- 90m Z2"
    ).is_success
    # Existing workout on Dec 8 that will be replaced by plan_week.
    old_dec8 = add_workout(
        client, actor, plan, day="2026-12-08", sport="running", name="Old Tempo", dsl="- 60m Z3"
    ).json()

    # Guardrail check: proposing 3 x 90m = 270m (+50% over 180m) must be blocked without override!
    too_heavy = call(
        client,
        auth,
        "propose_plan_diff",
        plan_id=plan,
        operation="plan_week",
        summary="Too heavy week",
        replace_dates=["2026-12-08"],
        items=[
            _item("2026-12-08", "running", "Long 1", "- 90m Z2"),
            _item("2026-12-10", "running", "Long 2", "- 90m Z2"),
            _item("2026-12-12", "running", "Long 3", "- 90m Z2"),
        ],
    )
    assert too_heavy.status_code == 409

    # Valid week: 3 x 60m = 180m (0% jump), replacing Old Tempo on Dec 8.
    batch = call(
        client,
        auth,
        "propose_plan_diff",
        plan_id=plan,
        operation="plan_week",
        summary="Travel-adapted week",
        replace_dates=["2026-12-08"],
        items=[
            _item("2026-12-08", "running", "Easy Run", "- 60m Z2"),
            _item("2026-12-10", "cycling", "Endurance Ride", "- 60m Z2"),
            _item("2026-12-12", "running", "Long Easy", "- 60m Z2"),
        ],
    )
    assert batch.status_code == 200, batch.text
    prop = batch.json()["result"]["structuredContent"]
    assert prop["diff_payload"]["preview"]["replaced_count"] == 1
    assert prop["diff_payload"]["preview"]["added_count"] == 3
    assert prop["diff_payload"]["preview"]["total_duration_sec"] == 10800.0

    # Apply entire week in one action.
    applied = client.post(f"{AI}/proposals/{prop['id']}/apply", headers=actor)
    assert applied.status_code == 200, applied.text
    assert workout_dates(client, actor, plan) == [
        "2026-11-30",
        "2026-12-02",
        "2026-12-08",
        "2026-12-10",
        "2026-12-12",
    ]

    # Single atomic undo restores Old Tempo and removes all 3 newly added sessions!
    undone = client.post(f"{API}/plans/{plan}/undo", headers=actor)
    assert undone.status_code == 200
    assert workout_dates(client, actor, plan) == ["2026-11-30", "2026-12-02", "2026-12-08"]

    # Edit single workout in place via MCP + undo.
    edit_prop = call(
        client,
        auth,
        "propose_plan_diff",
        plan_id=plan,
        operation="edit_workout",
        summary="Make Tuesday easier after poor sleep",
        workout_id=old_dec8["id"],
        scheduled_date=date(2026, 12, 9).isoformat(),
        name="Easy Recovery",
        workout_dsl="- 40m Z2",
    )
    assert edit_prop.status_code == 200, edit_prop.text
    edit_id = edit_prop.json()["result"]["structuredContent"]["id"]
    assert client.post(f"{AI}/proposals/{edit_id}/apply", headers=actor).status_code == 200
    assert workout_dates(client, actor, plan) == ["2026-11-30", "2026-12-02", "2026-12-09"]

    assert client.post(f"{API}/plans/{plan}/undo", headers=actor).status_code == 200
    assert workout_dates(client, actor, plan) == ["2026-11-30", "2026-12-02", "2026-12-08"]


def test_plan_week_compares_final_minutes_and_requires_reason(client, signup):
    _, actor = signup("week-final")
    _, auth = issue(client, actor, SCOPES)
    plan = make_plan(client, actor)["id"]
    day = "2026-12-07"
    assert add_workout(client, actor, plan, day=day, dsl="100m Z2").is_success

    def propose(minutes, **options):
        return call(
            client, auth, "propose_plan_diff", operation="plan_week", plan_id=plan,
            replace_dates=[day],
            items=[
                _item("2026-12-14", "running", "Next", f"{minutes}m Z2"),
                _item(day, "running", "Shorter", "50m Z2"),
            ],
            **options,
        )

    blocked = propose(100)
    code = "weekly_load_jump_over_12_percent"
    assert blocked.status_code == 409 and code in blocked.text
    blank = propose(100, override=True, override_reason="  ")
    assert blank.status_code == 409 and "override_reason_required" in blank.text
    # No baseline for the first week, exactly +12% for the second.
    allowed = propose(56).json()["result"]["structuredContent"]
    assert allowed["guardrail_warnings"] == []
    approved = propose(100, override=True, override_reason="Race rehearsal")
    proposal = approved.json()["result"]["structuredContent"]
    assert proposal["guardrail_warnings"] == [code]
    assert proposal["diff_payload"]["request"]["override_reason"] == "Race rehearsal"
    assert client.post(f"{AI}/proposals/{proposal['id']}/apply", headers=actor).is_success


def test_plan_week_rechecks_unchanged_neighbor_after_removal(client, signup):
    _, actor = signup("week-neighbor")
    _, auth = issue(client, actor, SCOPES)
    plan = make_plan(client, actor)["id"]
    for day in ("2026-12-07", "2026-12-08", "2026-12-14"):
        assert add_workout(client, actor, plan, day=day, dsl="50m Z2").is_success

    def propose():
        return call(
            client, auth, "propose_plan_diff", operation="plan_week", plan_id=plan,
            replace_dates=["2026-12-08"],
            items=[_item("2026-12-28", "running", "No baseline", "100m Z2")],
        )

    pending = propose().json()["result"]["structuredContent"]
    assert pending["guardrail_warnings"] == []
    assert add_workout(client, actor, plan, day="2026-12-15", dsl="50m Z2").is_success
    applied = client.post(f"{AI}/proposals/{pending['id']}/apply", headers=actor)
    assert applied.status_code == 409 and "weekly_load_jump" in applied.text
    assert workout_dates(client, actor, plan) == [
        "2026-12-07", "2026-12-08", "2026-12-14", "2026-12-15",
    ]
    blocked = propose()
    assert blocked.status_code == 409 and "weekly_load_jump" in blocked.text
