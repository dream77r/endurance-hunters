from datetime import UTC, date, datetime
from uuid import UUID
from zoneinfo import ZoneInfo

from endurance_api.models.activity import Activity
from endurance_api.models.planning import PlannedWorkout
from endurance_api.services.workout_matching import match_workouts

ZONE = ZoneInfo("Europe/Berlin")
OWNER = UUID(int=100)


def workout(key, duration, status="planned"):
    return PlannedWorkout(id=UUID(int=key), owner_id=OWNER, scheduled_date=date(2026, 12, 1),
                          sport="running", status=status, duration_sec=duration)


def activity(key, duration):
    return Activity(id=UUID(int=key), owner_id=OWNER, sport="run", duration_sec=duration,
                    start_at=datetime(2026, 11, 30, 23, 30, tzinfo=UTC))


def test_completed_precedes_closer_plan_and_skipped_is_excluded():
    plans = [workout(1, 600), workout(2, None, "completed"), workout(3, 600, "skipped")]
    run = activity(4, 600)
    assert match_workouts(plans, [run], ZONE) == {plans[1].id: run.id}
    assert match_workouts(plans[2:], [run], ZONE) == {}


def test_nearest_known_duration_then_stable_ids_even_with_missing_data():
    short, long, missing = workout(1, 10), workout(2, 900), workout(3, None)
    run, unknown, other = activity(4, 890), activity(5, None), activity(6, None)
    plans = [short, long, missing]
    facts = [run, unknown, other]
    expected = {long.id: run.id, short.id: unknown.id, missing.id: other.id}
    assert match_workouts(plans, facts, ZONE) == expected
    assert match_workouts(plans[::-1], facts[::-1], ZONE) == expected
    assert match_workouts([short, long], [run, activity(7, 850)], ZONE)[long.id] == run.id


def test_only_same_owner_local_date_sport_and_canonical_record():
    plan = workout(1, 600)
    bike, duplicate, foreign, undated = [activity(i, 600) for i in range(2, 6)]
    bike.sport = "bike"
    duplicate.merged_into_id = UUID(int=8)
    foreign.owner_id = UUID(int=9)
    undated.start_at = None
    assert match_workouts([plan], [bike, duplicate, foreign, undated], ZONE) == {}
    assert match_workouts([plan], [activity(8, 600)], ZoneInfo("UTC")) == {}
