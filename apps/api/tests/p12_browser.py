"""Opt-in P1.2 browser fixture. Use the same Mon–Fri time zone in Chrome and pytest."""

from datetime import datetime, timedelta

import uvicorn
from test_planning_guardrails import add_workout, make_plan


def test_serve(test_app, client, signup):
    _, headers = signup("p12")
    today = datetime.now().date()
    assert today.weekday() < 5, "Choose a Mon–Fri time zone for the three distinct dates"
    sunday = today + timedelta(days=6 - today.weekday())
    plan = make_plan(
        client, headers, start_date=str(sunday - timedelta(days=28)),
        end_date=str(sunday + timedelta(days=28)),
    )
    for day, name, dsl in [
        (today, "Intervals", "6x (5m Z4 / 5m Z1)"),
        (today + timedelta(days=1), "Easy", "30m Z2"),
        (sunday, "Sunday", "180m Z2"),
    ]:
        response = add_workout(
            client, headers, plan["id"], day=str(day), sport="running", name=name, dsl=dsl,
        )
        assert response.status_code == 201, response.text
    print(f"P1.2 · {today} – {sunday}", flush=True)
    uvicorn.run(test_app, host="127.0.0.1", port=8000, access_log=False)
