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


def test_garmin_extract_weight_rows_supports_range_and_date_weight_list():
    oldest, newest = date(2026, 10, 3), date(2026, 12, 31)
    range_payload = {
        "dailyWeightSummaries": [
            {
                "summaryDate": "2026-10-10",
                "latestWeight": {"weight": 86100, "timestampGMT": "2026-10-10T06:00:00.000"},
                "allWeightMetrics": [
                    {"weight": 86400, "timestampGMT": "2026-10-10T05:00:00.000"},
                    {"weight": 86100, "timestampGMT": "2026-10-10T06:00:00.000"},
                ],
            },
            {
                "summaryDate": "2026-12-27",
                "latestWeight": {"calendarDate": "2026-12-27", "weight": 84600, "timestampGMT": 50},
            },
            {
                "summaryDate": "2026-09-01",
                "latestWeight": {"weight": 88000},
            },
        ],
        "previousDateWeight": {"calendarDate": "2026-10-01", "weight": 87500},
    }
    rows = garmin_files.extract_weight_rows(range_payload, oldest, newest)
    payload = garmin_files.wellness_payload(rows)
    assert payload.daily_values == {
        date(2026, 10, 10): {"weight_kg": 86.1},
        date(2026, 12, 27): {"weight_kg": 84.6},
    }

    date_list_payload = {
        "dateWeightList": [
            {"calendarDate": "2026-11-15", "weight": 85200, "timestampGMT": 100},
            {"calendarDate": "2026-11-15", "weight": 85000, "timestampGMT": 200},
            {"calendarDate": "2026-11-16", "weight": 0, "timestampGMT": 300},
        ]
    }
    rows2 = garmin_files.extract_weight_rows(date_list_payload, oldest, newest)
    assert garmin_files.wellness_payload(rows2).daily_values == {
        date(2026, 11, 15): {"weight_kg": 85.0},
    }


def test_garmin_personal_falls_back_to_weight_range_on_400():
    calls = []

    def handler(request):
        if request.method == "POST":
            return httpx.Response(200, text="token")
        if "/weight-service/weight/" in request.url.path:
            calls.append(request.url.path)
            if "/weight/all/" in request.url.path:
                return httpx.Response(400)
            return httpx.Response(
                200,
                json={
                    "dailyWeightSummaries": [
                        {
                            "summaryDate": str(DAY),
                            "latestWeight": {"weight": 84600, "timestampGMT": 100},
                        }
                    ]
                },
            )
        return httpx.Response(204)

    with httpx.Client(base_url="https://test.invalid", transport=httpx.MockTransport(handler)) as c:
        rows, _, _ = garmin_personal.fetch(c, "test", DAY, DAY)
    payload = garmin_files.wellness_payload(rows)
    assert payload.daily_values == {DAY: {"weight_kg": 84.6}}
    assert calls == [
        f"/weight-service/weight/all/{DAY}/{DAY}",
        f"/weight-service/weight/range/{DAY}/{DAY}",
    ]


def test_garmin_personal_fetch_weights_chunks_90_days():
    calls = []
    oldest, newest = date(2026, 10, 3), date(2026, 12, 31)

    def handler(request):
        if request.method == "POST":
            return httpx.Response(200, text="token")
        calls.append(request.url.path)
        if request.url.path.endswith("/2026-10-03/2026-11-01"):
            return httpx.Response(
                200,
                json={
                    "dailyWeightSummaries": [
                        {"summaryDate": "2026-10-12", "latestWeight": {"weight": 86000}}
                    ]
                },
            )
        if request.url.path.endswith("/2026-11-02/2026-12-01"):
            if "/weight/range/" in request.url.path:
                return httpx.Response(400)
            return httpx.Response(200, json=[{"calendarDate": "2026-11-20", "weight": 85.4}])
        return httpx.Response(
            200,
            json={
                "dailyWeightSummaries": [
                    {"summaryDate": "2026-12-27", "latestWeight": {"weight": 84600}}
                ]
            },
        )

    with httpx.Client(base_url="https://test.invalid", transport=httpx.MockTransport(handler)) as c:
        rows = garmin_personal.fetch_weights(c, "test", oldest, newest)
    payload = garmin_files.wellness_payload(rows)
    assert payload.daily_values == {
        date(2026, 10, 12): {"weight_kg": 86.0},
        date(2026, 11, 20): {"weight_kg": 85.4},
        date(2026, 12, 27): {"weight_kg": 84.6},
    }
    assert calls == [
        "/weight-service/weight/range/2026-10-03/2026-11-01",
        "/weight-service/weight/range/2026-11-02/2026-12-01",
        "/weight-service/weight/all/2026-11-02/2026-12-01",
        "/weight-service/weight/range/2026-12-02/2026-12-31",
    ]


def test_garmin_connect_weight_range_chunks_and_normalizes():
    from endurance_api.integrations.garmin_connect import GarminConnectClient

    client = Mock()
    client._request.side_effect = [
        {
            "dailyWeightSummaries": [
                {"summaryDate": "2026-09-10", "latestWeight": {"weight": 86500}}
            ]
        },
        {
            "dailyWeightSummaries": [
                {"summaryDate": "2026-12-27", "latestWeight": {"weight": 84600}}
            ]
        },
    ]
    rows = GarminConnectClient.weight_range(client, date(2026, 9, 1), date(2026, 12, 31))
    assert garmin_files.wellness_payload(rows).daily_values == {
        date(2026, 9, 10): {"weight_kg": 86.5},
        date(2026, 12, 27): {"weight_kg": 84.6},
    }
    assert client._request.call_args_list[0].args == (
        "GET",
        "weight-service/weight/range/2026-09-01/2026-11-29?includeAll=true",
    )
    assert client._request.call_args_list[1].args == (
        "GET",
        "weight-service/weight/range/2026-11-30/2026-12-31?includeAll=true",
    )


def test_garmin_weight_sync_endpoint_direct_and_personal(monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from endurance_api.core.db import session
    from endurance_api.core.security import current_user
    from endurance_api.routers import integrations
    from endurance_api.services import garmin_delivery

    app = FastAPI()
    app.state.settings = Mock()
    app.state.settings.garmin_personal_enabled_for.return_value = False
    app.state.garmin_transport = None
    app.state.garmin_tokens = {}
    app.include_router(integrations.router)
    owner, db = uuid4(), Mock()
    app.dependency_overrides[current_user] = lambda: owner
    app.dependency_overrides[session] = lambda: db

    garmin = Mock()
    garmin.weight_range.return_value = [
        {"calendarDate": "2026-10-15", "weight": 86.2, "timestampGMT": 1},
        {"calendarDate": "2026-12-27", "weight": 84.6, "timestampGMT": 2},
    ]
    monkeypatch.setattr(garmin_delivery, "load_optional_client", Mock(return_value=garmin))
    save_token = Mock()
    monkeypatch.setattr(garmin_delivery, "save_client_token", save_token)
    ingest_mock = Mock(return_value=ow.ImportResult(created=2, updated=0, unchanged=0, skipped=0))
    monkeypatch.setattr(ow, "ingest", ingest_mock)

    with TestClient(app) as client:
        res = client.post(
            "/integrations/garmin/weight/sync",
            json={"days": 90, "newest": "2026-12-31"},
        )
        assert res.status_code == 200, res.text
        assert res.json() == {
            "created": 2,
            "updated": 0,
            "unchanged": 0,
            "skipped": 0,
            "days": 90,
            "readings": 2,
        }
        garmin.weight_range.assert_called_once_with(date(2026, 10, 3), date(2026, 12, 31))
        save_token.assert_called_once()

        # Without Direct Connect, fall back to Personal API when saved key exists.
        monkeypatch.setattr(garmin_delivery, "load_optional_client", Mock(return_value=None))
        app.state.settings.garmin_personal_enabled_for.return_value = True
        monkeypatch.setattr(integrations, "_stored_key", Mock(return_value="personal-key"))
        monkeypatch.setattr(integrations, "_garmin_pause_remaining", Mock(return_value=None))
        fetch_weights = Mock(
            return_value=[{"calendarDate": "2026-11-10", "weight": 85.1, "timestampGMT": 1}]
        )
        monkeypatch.setattr(garmin_personal, "fetch_weights", fetch_weights)
        res2 = client.post(
            "/integrations/garmin/weight/sync",
            json={"days": 90, "newest": "2026-12-31"},
        )
        assert res2.status_code == 200, res2.text
        assert res2.json()["readings"] == 1
        assert fetch_weights.call_args.args[1:4] == (
            "personal-key",
            date(2026, 10, 3),
            date(2026, 12, 31),
        )

        # Single-day preview also falls back to Personal API when Direct Connect is not linked.
        res_day = client.get("/integrations/garmin/weight?day=2026-11-10")
        assert res_day.status_code == 200, res_day.text
        assert res_day.json() == {"weights": [85.1]}

        # Neither Direct nor Personal connected -> 409.
        app.state.settings.garmin_personal_enabled_for.return_value = False
        res3 = client.post(
            "/integrations/garmin/weight/sync",
            json={"days": 90, "newest": "2026-12-31"},
        )
        assert res3.status_code == 409
