from datetime import date
from unittest.mock import Mock
from uuid import uuid4

import httpx
import pytest

from endurance_api.integrations import garmin_files, garmin_personal, garmin_reports
from endurance_api.integrations import open_wearables_adapter as ow
from endurance_api.models.planning import ThresholdVersion
from endurance_api.services import intervals_bridge

DAY = date(2026, 12, 1)


@pytest.mark.parametrize("extended", [False, True])
def test_garmin_sync_selects_latest_and_fetches_weight_once(extended):
    calls = []

    def handler(request):
        if request.method == "POST":
            return httpx.Response(200, text="token")
        if "/weight-service/weight/all/" in request.url.path:
            calls.append(request.url.path)
            return httpx.Response(
                200,
                json=[
                    {"calendarDate": str(DAY), "weight": 75.1, "timestampGMT": 20},
                    {"calendarDate": str(DAY), "weight": 72100, "timestampGMT": 10},
                    {"calendarDate": str(DAY), "weight": 0, "timestampGMT": 30},
                    {"calendarDate": "2026-12-04", "weight": 81100},
                ],
            )
        if "/usersummary/daily" in request.url.path:
            return httpx.Response(200, json={"calendarDate": str(DAY), "totalSteps": 500})
        return httpx.Response(204)

    reports = garmin_reports.HealthReports() if extended else None
    with httpx.Client(base_url="https://test.invalid", transport=httpx.MockTransport(handler)) as c:
        rows, _, _ = garmin_personal.fetch(c, "test", DAY, DAY, reports)
    payload = garmin_files.wellness_payload(rows)
    assert payload.daily_values == {DAY: {"weight_kg": 75.1}}
    assert calls == [f"/weight-service/weight/all/{DAY}/{DAY}"]


def test_intervals_metrics_ignore_temporary_weight_and_invalid_sleep(monkeypatch):
    capture = Mock(return_value=ow.ImportResult(0, 0, 0, 0))
    monkeypatch.setattr(ow, "ingest", capture)
    intervals_bridge.import_wellness(
        Mock(),
        uuid4(),
        [
            {
                "id": str(DAY),
                "weight": 72.45,
                "sleepSecs": -120,
                "restingHR": 48,
                "steps": 0,
                "sleepScore": 92,
                "spO2": 98,
                "respiration": 14.5,
            },
            {"id": "2026-12-02", "weight": 99, "tempWeight": True},
            {"id": "2026-12-03", "weight": 77},
        ],
        DAY,
        date(2026, 12, 2),
    )
    payload = capture.call_args.args[2]
    assert payload.daily_values == {
        DAY: {
            "weight_kg": 72.45,
            "steps": 0,
            "sleep_score": 92,
            "avg_spo2_pct": 98,
            "awake_respiration_rate": 14.5,
        }
    }
    assert payload.recovery[0].resting_heart_rate_bpm == 48


def test_sync_preserves_manual_and_respects_priority(monkeypatch):
    db, actor = Mock(), uuid4()
    monkeypatch.setattr(ow, "get_priority", lambda *_: [])
    db.scalars.return_value.all.return_value = []
    rows = [{"id": str(DAY), "weight": 72.4}]
    result = intervals_bridge.import_wellness(db, actor, rows, DAY, DAY)
    assert result.created == 1
    saved = db.add.call_args.args[0]
    assert isinstance(saved, ThresholdVersion)
    assert (saved.owner_id, saved.source, saved.value) == (actor, "intervals_icu", 72.4)
    db.scalars.return_value.all.return_value = [saved]
    assert intervals_bridge.import_wellness(db, actor, rows, DAY, DAY).unchanged == 1
    garmin = garmin_files.wellness_payload([{"calendarDate": str(DAY), "weight": 73000}])
    assert ow.ingest(db, actor, garmin).updated == 1
    assert saved.value == 73 and saved.source == "garmin"
    assert intervals_bridge.import_wellness(db, actor, rows, DAY, DAY).skipped == 1
    monkeypatch.setattr(ow, "get_priority", lambda *_: ["intervals_icu"])
    assert intervals_bridge.import_wellness(db, actor, rows, DAY, DAY).updated == 1
    saved.source = "manual"
    assert ow.ingest(db, actor, garmin).skipped == 1
    assert saved.value == 72.4
    db.add.assert_called_once()


def test_cloud_garmin_weight_uses_local_date_and_kg_only():
    db = Mock()
    db.scalars.return_value.all.return_value = []
    payload = ow.ImportPayload.model_validate(
        {
            "timeseries": [
                {
                    "source": {"provider": "garmin"},
                    "timestamp": "2026-11-30T23:00:00Z",
                    "zone_offset": "+01:00",
                    "type": "weight",
                    "unit": unit,
                    "value": value,
                }
                for unit, value in [("kg", 72), ("lb", 150), ("kg", 0)]
            ]
        }
    )
    assert ow.ingest(db, uuid4(), payload).created == 1
    assert db.add.call_args.args[0].effective_from == DAY


def test_cloud_day_averages_are_distinct_from_totals(monkeypatch):
    write = Mock()
    monkeypatch.setattr(ow, "_write", write)
    rows = [
        {
            "source": {"provider": "garmin"},
            "timestamp": "2026-12-01T00:00:00Z",
            "period_end": "2026-12-02T00:00:00Z",
            "type": key,
            "unit": unit,
            "value": value,
        }
        for key, unit, value in [
            ("oxygen_saturation", "percent", 97),
            ("respiratory_rate", "brpm", 15),
        ]
    ]
    ow.ingest(Mock(), uuid4(), ow.ImportPayload.model_validate({"timeseries": rows}))
    assert {call.kwargs["metric"]: call.kwargs["value"] for call in write.call_args_list} == {
        "avg_spo2_pct": 97,
        "awake_respiration_rate": 15,
    }
