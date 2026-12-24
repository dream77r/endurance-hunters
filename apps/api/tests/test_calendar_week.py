"""A week is scoped by athlete, discipline and the athlete's local day."""

from sqlalchemy import text
from test_planning_guardrails import add_workout, make_plan


def test_week_for_coach_respects_grant_local_day_and_private_sources(client, signup, database):
    athlete, headers = signup("week-owner")
    coach, coach_headers = signup("week-coach")
    _, stranger = signup("week-stranger")
    plan = make_plan(client, headers)
    add_workout(client, headers, plan["id"], day="2026-12-01", dsl="20m Z2", sport="running")
    add_workout(client, headers, plan["id"], day="2026-12-02", dsl="30m Z2", sport="cycling")
    with database.begin() as db:
        db.execute(
            text("""INSERT INTO activities
            (owner_id,sport,name,start_at,duration_sec,auto_share_blocked)
            VALUES (:a,'run','Late run','2026-11-29T23:30:00Z',1800,false),
                   (:a,'run','Private run','2026-11-30T07:00:00Z',1800,true)"""),
            {"a": athlete},
        )
    url = "/api/v1/calendar/week"
    query = {"date": "2026-12-02", "timezone": "Europe/Berlin", "athlete_id": athlete}
    grant = f"/api/v1/athletes/{athlete}/coaches/{coach}"
    assert client.get(url, params=query, headers=stranger).status_code == 403
    client.put(grant, headers=headers, json={"role": "running", "can_read_health": False})
    roster = client.get("/api/v1/calendar/athletes", headers=coach_headers).json()
    assert [r["id"] for r in roster] == [athlete]
    result = client.get(url, params=query, headers=coach_headers)
    assert result.status_code == 200, result.text
    week = result.json()
    assert len(week["days"]) == 7 and week["days"][0]["date"] == "2026-11-30"
    assert [r["name"] for r in week["days"][0]["actual"]] == ["Late run"]
    assert len(week["days"][1]["planned"]) == 1 and week["days"][2]["planned"] == []
    assert "hrv" not in result.text.lower() and "Private run" not in result.text
    mine = client.get(url, params=query, headers=headers).json()
    assert len(mine["days"][0]["actual"]) == 2 and len(mine["days"][2]["planned"]) == 1
    client.delete(grant, headers=headers)
    assert client.get(url, params=query, headers=coach_headers).status_code == 403


def test_coach_previews_applies_and_reverts_only_own_discipline(client, signup):
    owner, mine = signup("calendar-move")
    coach, hdr = signup("calendar-move-coach")
    plan = make_plan(client, mine)
    run = add_workout(client, mine, plan["id"], day="2026-12-01", sport="running").json()
    bike = add_workout(client, mine, plan["id"], day="2026-12-01", sport="cycling").json()
    grant = f"/api/v1/athletes/{owner}/coaches/{coach}"
    client.put(grant, headers=mine, json={"role": "running", "can_read_health": False})

    base = f"/api/v1/calendar/{owner}/plans/{plan['id']}/workouts/"
    change = {"date": "2026-12-02", "dsl": "20m Z1", "version": run["updated_at"]}
    assert client.post(base + bike["id"] + "/preview", headers=hdr, json=change).status_code == 403
    preview = client.post(base + run["id"] + "/preview", headers=hdr, json=change)
    assert preview.status_code == 200, preview.text
    assert preview.json()["after"]["duration_sec"] == 1200
    assert preview.json()["before"]["scheduled_date"] == "2026-12-01"
    get_week = "/api/v1/calendar/week"
    assert (
        len(
            client.get(get_week, params={"date": "2026-12-01"}, headers=mine).json()["days"][1][
                "planned"
            ]
        )
        == 2
    )
    saved = client.post(base + run["id"] + "/apply", headers=hdr, json=change)
    assert saved.status_code == 200 and saved.json()["snapshot_id"]
    assert client.post(base + run["id"] + "/apply", headers=hdr, json=change).status_code == 409
    undo = {"snapshot_id": saved.json()["snapshot_id"]}
    assert client.post(base + bike["id"] + "/undo", headers=hdr, json=undo).status_code == 403
    rolled = client.post(base + run["id"] + "/undo", headers=hdr, json=undo)
    assert rolled.status_code == 200, rolled.text
    workouts = client.get(f"/api/v1/plans/{plan['id']}/workouts", headers=mine).json()["workouts"]
    original = next(w for w in workouts if w["id"] == run["id"])
    assert (
        original["scheduled_date"] == "2026-12-01" and original["workout_dsl"] == run["workout_dsl"]
    )
    rest = {"skip": True, "version": original["updated_at"]}
    assert (
        client.post(base + run["id"] + "/apply", headers=mine, json=rest).json()["after"]["status"]
        == "skipped"
    )


def test_coach_watch_preview_and_export_check_version_discipline_and_revocation(client, signup):
    owner, mine = signup("watch-owner")
    coach, hdr = signup("watch-coach")
    plan = make_plan(client, mine)
    run = add_workout(client, mine, plan["id"], day="2026-12-03", sport="running").json()
    bike = add_workout(client, mine, plan["id"], day="2026-12-04", sport="cycling").json()
    base = f"/api/v1/calendar/{owner}/plans/{plan['id']}/workouts/"
    grant = f"/api/v1/athletes/{owner}/coaches/{coach}"
    client.put(grant, headers=mine, json={"role": "running", "can_read_health": False})
    query = {"device": "garmin", "format": "fit", "version": run["updated_at"]}
    assert client.get(base + bike["id"] + "/device", params=query, headers=hdr).status_code == 403
    path = base + run["id"]
    preview = client.get(path + "/device", params=query, headers=hdr)
    assert preview.is_success and preview.json()["compatibility"]["compatible"]
    file = client.post(path + "/device/export", params=query, headers=hdr)
    assert file.is_success and file.content[8:12] == b".FIT"
    stale = {**query, "version": "2026-01-01T00:00:00Z"}
    assert client.post(path + "/device/export", params=stale, headers=hdr).status_code == 409
    client.delete(grant, headers=mine)
    assert client.post(path + "/device/export", params=query, headers=hdr).status_code == 403


def test_week_planner_writes_once_and_checks_sources_and_roles(client, signup):
    from uuid import uuid4

    owner, mine = signup("week-create")
    coach, hdr = signup("week-create-coach")
    plan = make_plan(client, mine)["id"]
    path = f"/api/v1/calendar/{owner}/plans/{plan}/entries"
    grant = f"/api/v1/athletes/{owner}/coaches/{coach}"
    client.put(grant, headers=mine, json={"role": "running", "can_read_health": False})
    draft = {"name": "Easy", "sport": "running", "dsl": "30m Z2", "date": "2026-12-01"}
    body = {"request_id": str(uuid4()), "entries": [draft]}
    result = client.post(path, headers=hdr, json=body)
    assert result.status_code == 201, result.text
    assert client.post(path, headers=hdr, json=body).json() == result.json()
    rows = client.get(f"/api/v1/plans/{plan}/workouts", headers=mine).json()["workouts"]
    assert len(rows) == 1
    source = {"source": rows[0]["id"], "version": rows[0]["updated_at"], "date": "2026-12-03"}
    body = {"request_id": str(uuid4()), "entries": [source, {**draft, "sport": "cycling"}]}
    assert client.post(path, headers=hdr, json=body).status_code == 403
    assert len(client.get(f"/api/v1/plans/{plan}/workouts", headers=mine).json()["workouts"]) == 1
    body["entries"] = [source]
    saved = client.post(path, headers=hdr, json=body)
    assert saved.status_code == 201, saved.text
    rollback = path + "/" + saved.json()["snapshot_id"] + "/undo"
    client.delete(grant, headers=mine)
    assert client.post(rollback, headers=hdr).status_code == 403
    assert client.post(rollback, headers=mine).status_code == 200
    assert len(client.get(f"/api/v1/plans/{plan}/workouts", headers=mine).json()["workouts"]) == 1


def test_week_copy_is_atomic_and_templates_are_personal(client, signup):
    from uuid import uuid4

    owner, mine = signup("week-library")
    _, other = signup("week-library-other")
    plan = make_plan(client, mine)["id"]
    templates = "/api/v1/calendar/templates"
    item = {"name": "Easy", "sport": "running", "dsl": "30m Z2"}
    saved = client.post(templates, headers=mine, json=item).json()
    assert client.post(templates, headers=mine, json=item).json() == saved
    assert client.get(templates, headers=other).json() == []
    path = f"/api/v1/calendar/{owner}/plans/{plan}/entries"
    result = client.post(path, headers=mine, json={"request_id": str(uuid4()), "entries": [
        {**item, "date": "2026-12-01"}, {**item, "date": "2026-12-03"},
    ]})
    assert result.status_code == 201
    url = f"/api/v1/plans/{plan}/workouts"
    source = client.get(url, headers=mine).json()["workouts"]
    copies = [{"source": row["id"], "version": row["updated_at"], "date": dest}
              for row, dest in zip(source, ["2026-12-08", "2026-12-10"], strict=True)]
    stale = {"request_id": str(uuid4()), "entries": [
        copies[0], {**copies[1], "version": "2000-01-01T00:00:00Z"},
    ]}
    assert client.post(path, headers=mine, json=stale).status_code == 409
    assert len(client.get(url, headers=mine).json()["workouts"]) == 2
    request = {"request_id": str(uuid4()), "entries": copies}
    for _ in range(2):
        assert client.post(path, headers=mine, json=request).status_code == 201
    assert len(client.get(url, headers=mine).json()["workouts"]) == 4
    assert client.post(path + "/" + request["request_id"] + "/undo", headers=mine).is_success
    assert client.post(path, headers=mine, json=request).status_code == 409
    assert len(client.get(url, headers=mine).json()["workouts"]) == 2
    assert client.get(templates, headers=mine).json() == [saved]


def test_remove_one_duplicate_and_restore_it_with_current_grant(client, signup):
    owner, mine = signup("calendar-remove")
    coach, hdr = signup("calendar-remove-coach")
    plan = make_plan(client, mine)["id"]
    day = "2026-12-01"
    run, duplicate = [
        add_workout(client, mine, plan, day=day, dsl="15m Z2", sport="running").json()
        for _ in range(2)
    ]
    path = f"/api/v1/calendar/{owner}/plans/{plan}/workouts/{run['id']}"
    grant = f"/api/v1/athletes/{owner}/coaches/{coach}"
    query = {"version": run["updated_at"]}

    def ids():
        week = client.get("/api/v1/calendar/week", headers=mine, params={"date": day}).json()
        return {s["id"] for d in week["days"] for s in d["planned"]}

    client.put(grant, headers=mine, json={"role": "cycling", "can_read_health": False})
    assert client.delete(path, headers=hdr, params=query).status_code == 403
    stale = {"version": "2000-01-01T00:00:00Z"}
    assert client.delete(path, headers=mine, params=stale).status_code == 409
    removed = client.delete(path, headers=mine, params=query)
    assert removed.status_code == 200, removed.text
    assert ids() == {duplicate["id"]}
    undo = {"snapshot_id": removed.json()["snapshot_id"]}
    assert client.post(path + "/undo", headers=hdr, json=undo).status_code == 403
    assert client.post(path + "/undo", headers=mine, json=undo).status_code == 200
    assert ids() == {run["id"], duplicate["id"]}


def test_session_discussion_owner_coach_and_copy(client, signup):
    from uuid import uuid4

    owner, mine = signup("discussion-owner")
    coach, hdr = signup("discussion-coach")
    plan = make_plan(client, mine)["id"]
    day = "2026-12-02"
    run = add_workout(client, mine, plan, day=day, sport="running").json()
    base = f"/api/v1/calendar/{owner}/plans/{plan}"
    path = base + "/workouts/" + run["id"] + "/feedback"
    grant = f"/api/v1/athletes/{owner}/coaches/{coach}"
    message = {"id": str(uuid4()), "body": "Keep it easy"}
    assert client.get(path, headers=hdr).status_code == 403
    client.put(grant, headers=mine, json={"role": "cycling", "can_read_health": False})
    assert client.post(path, headers=hdr, json=message).status_code == 403
    client.put(grant, headers=mine, json={"role": "running", "can_read_health": False})
    for _ in range(2):
        assert client.post(path, headers=hdr, json=message).is_success
    conflict = {**message, "body": "Changed"}
    assert client.post(path, headers=hdr, json=conflict).status_code == 409
    reply = {"id": str(uuid4()), "body": "Felt good"}
    assert client.post(path, headers=mine, json=reply).is_success
    msgs = client.get(path, headers=hdr).json()["messages"]
    assert [(m["role"], m["body"]) for m in msgs] == [
        ("coach", "Keep it easy"), ("athlete", "Felt good"),
    ]
    copied = client.post(base + "/entries", headers=mine, json={"request_id": str(uuid4()),
        "entries": [{"source": run["id"], "version": run["updated_at"], "date": "2026-12-03"}]})
    assert copied.is_success
    rows = client.get(f"/api/v1/plans/{plan}/workouts", headers=mine).json()["workouts"]
    other = next(w for w in rows if w["id"] != run["id"])
    assert client.get(path.replace(run["id"], other["id"]), headers=mine).json()["messages"] == []
    workout_path = path.removesuffix("/feedback")
    removed = client.delete(workout_path, headers=mine, params={"version": run["updated_at"]})
    assert removed.is_success and client.get(path, headers=mine).status_code == 404
    assert client.post(workout_path + "/undo", headers=mine, json=removed.json()).is_success
    assert len(client.get(path, headers=mine).json()["messages"]) == 2
    client.delete(grant, headers=mine)
    assert client.get(path, headers=hdr).status_code == 403


def test_swim_pace_in_distance_interval():
    import pytest

    from endurance_api.services import workout_dsl

    parsed = workout_dsl.parse_workout("4x (100m Pace 1:45/100m / 20s rest)", "swimming")
    assert parsed.duration_sec == 500 and parsed.distance_m == 400
    assert parsed.primary.pace_sec_100m == 105
    assert parsed.primary.pace_sec_km is None
    assert "1:45/100m" in workout_dsl.to_core_steps(parsed.steps)[0]["steps"][0]["notes"]
    with pytest.raises(workout_dsl.WorkoutDslError):
        workout_dsl.parse_workout("100m Pace 1:78/100m", "swimming")


def test_matches_across_seasons_only_expose_visible_pairs(client, signup, database):
    owner, mine = signup("matching-owner")
    coach, theirs = signup("matching-coach")
    first = make_plan(client, mine)["id"]
    second = make_plan(client, mine, name="Parallel")["id"]
    day = "2026-12-01"
    run = add_workout(client, mine, first, day=day, sport="running", dsl="20m Z2").json()
    done = add_workout(client, mine, second, day=day, sport="running", dsl="45m Z2").json()
    with database.begin() as db:
        db.execute(text("UPDATE planned_workouts SET status='completed' WHERE id=:id"),
                   {"id": done["id"]})
        public = db.scalar(text("""
            INSERT INTO activities(owner_id,sport,start_at,duration_sec,auto_share_blocked)
            VALUES (:owner,'run','2026-11-30T23:30Z',1200,false) RETURNING id
        """), {"owner": owner})
        private = db.scalar(text("""
            INSERT INTO activities(owner_id,sport,start_at,duration_sec,auto_share_blocked)
            VALUES (:owner,'run','2026-12-01T06:00Z',2700,true) RETURNING id
        """), {"owner": owner})
    client.put(f"/api/v1/athletes/{owner}/coaches/{coach}", headers=mine,
               json={"role": "running", "can_read_health": False})

    def tuesday(headers, season, zone="Europe/Berlin"):
        params = {"athlete_id": owner, "plan_id": season, "date": day, "timezone": zone}
        return client.get("/api/v1/calendar/week", params=params, headers=headers).json()["days"][1]

    visible = tuesday(theirs, first)
    assert visible["matches"] == []
    assert done["id"] not in str(visible) and str(private) not in str(visible)
    assert visible["planned"][0]["status"] == "planned"
    assert tuesday(theirs, second)["matches"] == [
        {"workout_id": done["id"], "activity_id": str(public)}
    ]
    assert tuesday(theirs, second, "UTC")["matches"] == []
    assert tuesday(mine, first)["matches"] == [
        {"workout_id": run["id"], "activity_id": str(public)}
    ]


def test_owner_match_choices_and_conflicts(client, signup, database):
    from concurrent.futures import ThreadPoolExecutor

    owner, mine = signup("match-choice")
    coach, theirs = signup("match-choice-coach")
    client.put(f"/api/v1/athletes/{owner}/coaches/{coach}", headers=mine,
               json={"role": "head", "can_read_health": False})
    plan = make_plan(client, mine)["id"]
    day = "2026-12-01"
    runs = [add_workout(client, mine, plan, day=day, sport="running", dsl=dsl).json()
            for dsl in ("20m Z2", "30m Z2")]
    with database.begin() as db:
        def activity(minutes, athlete=owner, sport="run", start: str | None = "2026-11-30T23:30Z"):
            return str(db.scalar(text("""
                INSERT INTO activities(owner_id,sport,start_at,duration_sec)
                VALUES (:owner,:sport,:start,:duration) RETURNING id
            """), dict(owner=athlete, sport=sport, start=start, duration=minutes * 60)))

        a, b = activity(20), activity(30)
        invalid = [activity(10, coach), activity(10, sport="bike"), activity(10, start=None)]
    zone = "Europe/Berlin"

    def read():
        return client.get("/api/v1/calendar/week", headers=mine,
                          params={"date": day, "timezone": zone}).json()["days"][1]

    def pairs():
        return {m["workout_id"]: m["activity_id"] for m in read()["matches"]}

    def path(i):
        return f"/api/v1/calendar/{owner}/plans/{plan}/workouts/{runs[i]['id']}"

    def save(i, target=b, revision=None, headers=mine, timezone=zone):
        return client.put(path(i) + "/match", headers=headers, json={
            "version": runs[i]["updated_at"], "revision": revision, "timezone": timezone,
            "mode": target if target in ("auto", "unlinked") else "manual",
            "activity_id": None if target in ("auto", "unlinked") else target,
        }).status_code

    def revision(i):
        return next(w["choice"]["revision"] for w in read()["planned"] if w["id"] == runs[i]["id"])

    x, y = (r["id"] for r in runs)
    assert pairs() == {x: a, y: b}
    assert save(0, headers=theirs) == 403
    assert save(0, timezone="UTC") == 422
    for target in invalid:
        assert save(0, target) == 422
    assert save(0) == 204
    assert pairs() == {x: b, y: a}
    assert save(1) == save(0, "auto") == 409
    assert save(0, a, revision(0)) == 204
    assert pairs() == {x: a, y: b}
    assert save(0, "unlinked", revision(0)) == 204
    assert pairs() == {y: b}
    assert save(0, "auto", revision(0)) == 204
    assert pairs() == {x: a, y: b}
    versions = [revision(i) for i in range(2)]
    with ThreadPoolExecutor(2) as pool:
        results = list(pool.map(lambda i: save(i, b, versions[i]), range(2)))
    assert sorted(results) == [204, 409]
    winner = results.index(204)
    assert pairs()[runs[winner]["id"]] == b
    assert client.post(path(winner) + "/apply", headers=mine, json={
        "version": runs[winner]["updated_at"], "date": "2026-12-02",
    }).is_success
    assert save(1 - winner, b, versions[1 - winner]) == 204
    with database.begin() as db:
        db.execute(text("UPDATE activities SET merged_into_id=:a WHERE id=:b"), {"a": a, "b": b})
    assert b not in pairs().values()
    assert save(1 - winner, b, revision(1 - winner)) == 422
    assert save(1 - winner, a, revision(1 - winner)) == 204
    assert client.post(path(1 - winner) + "/apply", headers=mine, json={
        "version": runs[1 - winner]["updated_at"], "skip": True,
    }).is_success
    assert not pairs()


def test_manual_matches_are_independent_and_cascade_on_removal(client, signup, database):
    paths = []
    for name in ("first", "second"):
        owner, headers = signup("manual-" + name)
        plan = make_plan(client, headers)["id"]
        run = add_workout(client, headers, plan, day="2026-12-01", sport="running").json()
        path = f"/api/v1/calendar/{owner}/plans/{plan}/workouts/{run['id']}"
        with database.begin() as db:
            activity = db.scalar(text("""
                INSERT INTO activities(owner_id,sport,start_at)
                VALUES (:owner,'run','2026-12-01T09:00Z') RETURNING id
            """), {"owner": owner})
        body = {"version": run["updated_at"], "timezone": "UTC", "revision": None,
                "mode": "manual", "activity_id": str(activity)}
        assert client.put(path + "/match", headers=headers, json=body).status_code == 204
        paths.append((path, headers, run, activity))
    path, headers, run, activity = paths[0]
    assert client.delete(path, headers=headers, params={"version": run["updated_at"]}).is_success
    with database.begin() as db:
        assert db.scalar(text("SELECT count(*) FROM workout_matches WHERE activity_id=:a"),
                         {"a": activity}) == 0
    _, headers, run, activity = paths[1]
    week = client.get("/api/v1/calendar/week", headers=headers, params={"date": "2026-12-01"})
    assert week.json()["days"][1]["matches"] == [
        {"workout_id": run["id"], "activity_id": str(activity), "manual": True}
    ]
