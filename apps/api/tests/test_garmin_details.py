from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from uuid import UUID

import httpx
import pytest
from cryptography.fernet import Fernet
from sqlalchemy import text

from endurance_api.services.garmin_details import decode_points, run_detail_due
from endurance_api.services.garmin_schedule import run_activity_due

FIT = (Path(__file__).parent / "fixtures/run_utc.fit").read_bytes()
START = datetime.fromtimestamp(1794294000, UTC)


def test_timed_fit_only():
    assert len(decode_points(FIT, START)) == 300
    with pytest.raises(ValueError):
        decode_points(FIT, datetime.fromtimestamp(1794294999, UTC))


def test_background_fit(client, signup, test_app, database):
    owner = UUID(signup("detail-owner")[0])
    vault = Fernet.generate_key()
    test_app.state.settings = replace(
        test_app.state.settings, garmin_personal_owner=owner, garmin_vault_key=vault.decode()
    )
    with database.begin() as db:
        db.execute(text("""
            INSERT INTO garmin_keys(owner_id, ciphertext, auto_sync)
            VALUES (:owner, :cipher, true)
        """), dict(owner=owner, cipher=Fernet(vault).encrypt(owner.bytes + b"example")))
    calls = []

    def handle(request):
        if request.method == "POST":
            return httpx.Response(200, text="example")
        if request.url.path.endswith("/search/activities"):
            return httpx.Response(200, json=[dict(
                activityId=123, activityType={"typeKey": "running"},
                duration=300, startTimeGMT=START.isoformat(), avgPower=125,
            )])
        assert request.url.path == "/download-service/files/activity/123"
        calls.append(123)
        if len(calls) == 1:
            return httpx.Response(429, headers={"Retry-After": "300"})
        return httpx.Response(200, content=FIT)

    test_app.state.garmin_transport = httpx.MockTransport(handle)
    run_activity_due(test_app)
    assert not calls
    run_detail_due(test_app)
    run_detail_due(test_app)
    assert calls == [123]
    with database.begin() as db:
        assert db.scalar(text("SELECT rate_limited_until > now() FROM garmin_keys "
                              "WHERE owner_id=:o"), dict(o=owner))
        db.execute(text("UPDATE garmin_keys SET rate_limited_until=NULL, auto_sync=false "
                        "WHERE owner_id=:o"), dict(o=owner))
        db.execute(text("UPDATE garmin_detail_jobs SET due_at=now() WHERE owner_id=:o"),
                   dict(o=owner))
    run_detail_due(test_app)
    assert calls == [123]
    with database.begin() as db:
        db.execute(text("UPDATE garmin_keys SET auto_sync=true WHERE owner_id=:o"), dict(o=owner))
    from endurance_api.routers import integrations
    integrations._LOCAL_PAUSES.pop(owner, None)
    run_detail_due(test_app)
    run_detail_due(test_app)
    assert calls == [123, 123]
    with database.connect() as db:
        assert db.scalar(text("""
            SELECT count(*) FROM activity_samples s JOIN activities a ON a.id=s.activity_id
            WHERE a.owner_id=:o AND a.garmin_metrics->>'avgPower'='125'
        """), dict(o=owner)) == 300
