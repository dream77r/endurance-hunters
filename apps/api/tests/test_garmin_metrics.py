from unittest.mock import Mock
from uuid import UUID, uuid4

from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.integrations import garmin_personal
from endurance_api.models.activity import Activity
from endurance_api.services import ingestion, performance

ROW = {
    "activityId": 123,
    "activityType": {"typeKey": "cycling"},
    "startTimeGMT": "2026-11-01T10:00:00Z",
    "duration": 120,
    "avgPower": 190,
    "normPower": 200,
    "trainingStressScore": 42.5,
    "intensityFactor": 0.8,
    "activityTrainingLoad": 55,
}


def test_partial_resync(monkeypatch):
    db = Mock(spec=Session)
    stored = Activity(id=uuid4(), owner_id=uuid4(), sport="bike")
    record = Mock(side_effect=[(stored, True), (stored, False), (stored, False)])
    monkeypatch.setattr(ingestion, "record_external_activity", record)
    assert garmin_personal.import_activities(db, stored.owner_id, [ROW]).imported == 1
    invalid = dict(
        ROW,
        avgPower=True,
        normPower=-1,
        trainingStressScore="21",
        intensityFactor=float("nan"),
        activityTrainingLoad=float("inf"),
    )
    assert garmin_personal.import_activities(db, stored.owner_id, [invalid]).existing == 1
    assert stored.garmin_metrics == {
        "avgPower": 190,
        "normPower": 200,
        "trainingStressScore": 42.5,
        "intensityFactor": 0.8,
        "activityTrainingLoad": 55,
    }
    partial = {k: v for k, v in ROW.items() if k not in ("normPower", "intensityFactor")}
    partial.update(avgPower=0, trainingStressScore=None, activityTrainingLoad=60)
    garmin_personal.import_activities(db, stored.owner_id, [partial])
    assert stored.garmin_metrics == {
        "avgPower": 0,
        "normPower": 200,
        "trainingStressScore": 42.5,
        "intensityFactor": 0.8,
        "activityTrainingLoad": 60,
    }


def test_summary_and_sample_priority():
    db = Mock(spec=Session)
    db.scalars.return_value.all.return_value = []
    stored = Activity(id=uuid4(), owner_id=uuid4(), sport="bike", duration_sec=120)
    stored.garmin_metrics = {
        "avgPower": 190,
        "normPower": 210,
        "trainingStressScore": 42.5,
        "intensityFactor": 0.8,
        "activityTrainingLoad": 55,
    }
    summary = performance.workout_metrics(db, stored)
    assert summary["samples"] == 0
    assert summary["average_power_watts"] == 190
    assert summary["np_watts"] == 210
    assert summary["score"] == 42.5
    assert summary["intensity_factor"] == 0.8
    assert summary["training_load"] == 55
    stored.relative_stream = {
        "points": [{"timestamp_offset_sec": i, "power_watts": 200} for i in range(120)]
    }
    measured = performance.workout_metrics(db, stored)
    assert measured["average_power_watts"] == measured["np_watts"] == 200
    assert measured["training_load"] == 55


def test_merged_sources_fill_gaps_without_overwriting_zero():
    db = Mock(spec=Session)
    members = Mock()
    members.all.return_value = [uuid4(), uuid4()]
    db.scalars.side_effect = [members, [{"avgPower": 200}, {"activityTrainingLoad": 55}]]
    stored = Activity(id=uuid4(), owner_id=uuid4(), sport="bike", garmin_metrics={"avgPower": 0})
    summary = performance.workout_metrics(db, stored)
    assert summary["average_power_watts"] == 0
    assert summary["training_load"] == 55
    assert summary["score"] is None


def test_merged_garmin_endpoint(client, signup, database):
    owner, headers = signup("garmin-metrics")
    _, other = signup("garmin-metrics-other")
    actor = UUID(owner)
    with Session(database) as db:
        garmin_personal.import_activities(db, actor, [ROW])
        source = db.scalars(select(Activity).where(Activity.owner_id == actor)).one()
        canonical = Activity(
            owner_id=actor, sport="bike", start_at=source.start_at, duration_sec=120, tags=[]
        )
        db.add(canonical)
        db.flush()
        source.merged_into_id = canonical.id
        path = f"/api/v1/activities/{canonical.id}/performance"
        db.commit()
    assert client.get(path, headers=other).status_code == 404
    data = client.get(path, headers=headers).json()
    assert data["samples"] == 0
    assert data["average_power_watts"] == 190
    assert data["np_watts"] == 200
    assert data["score"] == 42.5
    assert data["intensity_factor"] == 0.8
    assert data["training_load"] == 55
