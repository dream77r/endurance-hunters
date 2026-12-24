"""Coach-issued tokens scoped to one linked athlete with live coaching ACL."""

from sqlalchemy import text
from test_mcp_and_scoped_tokens import AI, API, SCOPES, call, issue
from test_planning_guardrails import add_workout, make_plan, workout_dates

TOKENS = API + "/tokens"


def grant(client, athlete, coach, headers, **options):
    body = {"role": "head", "can_read_health": True, **options}
    response = client.put(f"{API}/athletes/{athlete}/coaches/{coach}", headers=headers, json=body)
    assert response.status_code == 200, response.text


def test_coach_issues_token_only_for_linked_athlete(client, signup):
    athlete, athlete_headers = signup("scoped-owner")
    coach, coach_headers = signup("scoped-coach")
    stranger, _ = signup("scoped-stranger")
    grant(client, athlete, coach, athlete_headers)
    token, _ = issue(client, coach_headers, ["read:plan"], subject_athlete_id=athlete)
    assert token["subject_athlete_id"] == athlete
    listed = client.get(TOKENS, headers=coach_headers).json()["tokens"]
    assert listed[0]["subject_athlete_id"] == athlete
    self_token, _ = issue(client, coach_headers, ["read:plan"])
    assert self_token["subject_athlete_id"] is None
    own_subject, _ = issue(
        client, coach_headers, ["read:plan"], subject_athlete_id=coach
    )
    assert own_subject["subject_athlete_id"] is None
    denied = client.post(
        TOKENS,
        headers=coach_headers,
        json={"name": "Foreign", "scopes": ["read:plan"], "subject_athlete_id": stranger},
    )
    assert denied.status_code in (403, 404)
    _, outsider_headers = signup("scoped-outsider")
    denied = client.post(
        TOKENS,
        headers=outsider_headers,
        json={"name": "Foreign", "scopes": ["read:plan"], "subject_athlete_id": athlete},
    )
    assert denied.status_code in (403, 404)
    extra = client.post(
        TOKENS,
        headers=coach_headers,
        json={"name": "Bad", "scopes": ["read:plan"], "subject_athlete_id": "not-a-uuid"},
    )
    assert extra.status_code == 422


def test_scoped_token_reads_only_student_and_health_acl_is_live(client, signup, database):
    athlete, athlete_headers = signup("scoped-reader")
    coach, coach_headers = signup("scoped-read-coach")
    other, other_headers = signup("scoped-neighbor")
    grant(client, athlete, coach, athlete_headers, role="head", can_read_health=False)
    _, auth = issue(client, coach_headers, SCOPES, subject_athlete_id=athlete)
    _, own_auth = issue(client, athlete_headers, SCOPES)
    _, coach_plan_headers = issue(client, coach_headers, SCOPES)
    athlete_plan = make_plan(
        client, athlete_headers, start_date="2026-11-01", end_date="2027-02-01"
    )
    assert add_workout(client, athlete_headers, athlete_plan["id"], day="2026-11-02").is_success
    make_plan(client, coach_headers)
    make_plan(client, other_headers)
    for category, content in (
        ("health", "Knee injury"),
        ("training", "Prefers morning"),
    ):
        assert client.post(
            API + "/athlete-facts",
            headers=athlete_headers,
            json={"category": category, "content": content},
        ).status_code == 201
    with database.begin() as db:
        for owner, name, blocked in (
            (athlete, "Student session", False),
            (athlete, "Private synced session", True),
            (coach, "Coach private session", False),
            (other, "Neighbor private session", False),
        ):
            db.execute(
                text(
                    "INSERT INTO activities(owner_id,sport,name,duration_sec,"
                    "auto_share_blocked) VALUES (:owner,'cycling',:name,3600,:blocked)"
                ),
                {"owner": owner, "name": name, "blocked": blocked},
            )
    for headers, note in (
        (athlete_headers, "student note"),
        (coach_headers, "coach note"),
    ):
        assert client.put(
            API + "/state-window/checkin",
            headers=headers,
            json={"date": "2026-11-15", "fatigue": 2, "sleep_quality": 3, "note": note},
        ).is_success

    history = call(client, auth, "get_training_history")
    assert history.status_code == 200
    data = history.json()["result"]["structuredContent"]
    assert [a["name"] for a in data["activities"]] == ["Student session"]
    assert data["by_sport"] == {
        "cycling": {"count": 1, "distance_m": None, "duration_sec": 3600}
    }
    assert "Private synced session" not in history.text
    assert "Coach private" not in history.text and "Neighbor private" not in history.text
    assert client.get(AI + "/context/history", headers=auth).json() == data
    own_history = call(client, own_auth, "get_training_history")
    assert {a["name"] for a in own_history.json()["result"]["structuredContent"]["activities"]} == {
        "Student session",
        "Private synced session",
    }
    guide = call(client, auth, "get_methodology_guide")
    assert guide.status_code == 200
    guide_data = guide.json()["result"]["structuredContent"]
    assert guide_data["plan"]["id"] == athlete_plan["id"]
    assert guide_data["athlete_facts"] == [
        {"category": "training", "content": "Prefers morning"}
    ]
    assert "Knee injury" not in guide.text
    assert client.get(AI + "/context/plans", headers=auth).json() == guide_data

    denied = call(client, auth, "get_state_window", date="2026-11-15")
    assert denied.status_code == 403
    grant(client, athlete, coach, athlete_headers, can_read_health=True)
    allowed = call(client, auth, "get_state_window", date="2026-11-15")
    assert allowed.status_code == 200
    assert allowed.json()["result"]["structuredContent"]["checkin"]["note"] == "student note"
    assert "coach note" not in allowed.text
    with_health = call(client, auth, "get_methodology_guide")
    assert "Knee injury" in with_health.text
    grant(client, athlete, coach, athlete_headers, can_read_health=False)
    assert call(client, auth, "get_state_window", date="2026-11-15").status_code == 403
    assert "Knee injury" not in call(client, auth, "get_methodology_guide").text

    # Ordinary unscoped token behavior is unchanged.
    assert call(client, coach_plan_headers, "get_training_history").status_code == 200
    assert "Coach private" in call(client, coach_plan_headers, "get_training_history").text

    # Revoking the link blocks the already-issued token on the next call.
    assert client.delete(
        f"{API}/athletes/{athlete}/coaches/{coach}", headers=athlete_headers
    ).status_code == 204
    for tool in ("get_training_history", "get_methodology_guide", "get_state_window"):
        assert call(client, auth, tool).status_code == 403
    assert client.get(AI + "/context/history", headers=auth).status_code == 403


def test_scoped_proposal_targets_student_plan_and_isolates_others(client, signup):
    athlete, athlete_headers = signup("scoped-plan-owner")
    coach, coach_headers = signup("scoped-plan-coach")
    stranger, stranger_headers = signup("scoped-plan-stranger")
    grant(client, athlete, coach, athlete_headers, role="head")
    token, auth = issue(client, coach_headers, SCOPES, subject_athlete_id=athlete)
    plan = make_plan(client, athlete_headers)["id"]
    assert add_workout(client, athlete_headers, plan, day="2026-11-02").is_success
    coach_plan = make_plan(client, coach_headers)["id"]
    stranger_plan = make_plan(client, stranger_headers)["id"]
    change = {
        "operation": "add_workout",
        "scheduled_date": "2026-11-09",
        "sport": "running",
        "name": "Coach tempo",
        "workout_dsl": "- 45m Z2",
    }
    for foreign in (coach_plan, stranger_plan):
        denied = call(client, auth, "propose_plan_diff", plan_id=foreign, **change)
        assert denied.status_code == 404
    proposed = call(client, auth, "propose_plan_diff", plan_id=plan, **change)
    assert proposed.status_code == 200, proposed.text
    proposal = proposed.json()["result"]["structuredContent"]
    student_view = client.get(AI + "/proposals", headers=athlete_headers).json()["proposals"]
    assert [item["id"] for item in student_view] == [proposal["id"]]
    assert client.get(AI + "/proposals", headers=coach_headers).json()["proposals"] == []
    apply_path = AI + f"/proposals/{proposal['id']}/apply"
    assert client.post(apply_path, headers=coach_headers).status_code == 404
    assert client.post(apply_path, headers=athlete_headers).is_success
    assert workout_dates(client, athlete_headers, plan) == ["2026-11-02", "2026-11-09"]

    # A discipline coach may only propose sessions of their own sport.
    grant(client, athlete, coach, athlete_headers, role="running")
    wrong = call(
        client,
        auth,
        "propose_plan_diff",
        plan_id=plan,
        operation="add_workout",
        scheduled_date="2026-11-12",
        sport="swimming",
        name="Pool",
        workout_dsl="- 30m Z2",
    )
    assert wrong.status_code == 403
    right = call(
        client,
        auth,
        "propose_plan_diff",
        plan_id=plan,
        operation="add_workout",
        scheduled_date="2026-11-12",
        sport="running",
        name="Easy",
        workout_dsl="- 30m Z2",
        override=True,
        override_reason="Coach test",
    )
    assert right.status_code == 200, right.text
    assert token["subject_athlete_id"] == athlete
