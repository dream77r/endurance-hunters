"""Synthetic example only. No input, credentials, storage or client initialization."""

from datetime import UTC, date

from endurance_hunters import summarize


def main() -> None:
    rows = [
        {
            "start_at": "2026-01-05T08:00:00Z",
            "sport": "run",
            "duration_sec": 1800,
            "distance_m": 5000,
        },
        {
            "start_at": "2026-01-07T17:00:00Z",
            "sport": "bike",
            "duration_sec": 3600,
            "distance_m": None,
        },
    ]
    week = summarize(rows, date(2026, 1, 5), zone=UTC)
    for sport, totals in week.sports.items():
        print(sport, totals)
    print("Minutes remaining toward 120:", week.remaining_minutes(120))


if __name__ == "__main__":
    main()
