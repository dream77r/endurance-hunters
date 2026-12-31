"""Prevalence among people who opted into the public challenge standings."""

from collections import Counter, defaultdict
from datetime import date, timedelta

# Same thresholds as the personal collection. Only return percentages for
# cohorts with at least three members on either side of the threshold.
SPORTS = {
    "running": (
        "run",
        (1000, 5000, 10000, 21097.5, 42195, 50000, 100000),
        (100000, 500000, 1000000, 5000000),
        "first_5k",
        5000,
    ),
    "cycling": (
        "bike",
        (10000, 25000, 50000, 100000, 160934.4, 200000),
        (500000, 1000000, 5000000, 10000000),
        "century_ride",
        100000,
    ),
    "swimming": (
        "swim",
        (500, 1000, 1500, 1900, 3800, 5000, 10000),
        (10000, 50000, 100000, 500000),
        "swim_1k",
        1000,
    ),
}


class MedalStats:
    def __init__(self) -> None:
        self.peers: Counter[str] = Counter()
        self.hits: Counter[str] = Counter()
        self.days: dict[str, dict[date, set[str]]] = defaultdict(lambda: defaultdict(set))
        self.counts: Counter[str] = Counter()

    def add(self, person: str, sport: str, total: int, longest: int, days: list[date]) -> None:
        name, distances, totals, award, goal = SPORTS[sport]
        scores = {name + str(n): longest >= n for n in distances}
        scores.update({"total" + name.title() + str(n): total >= n for n in totals})
        scores[award] = total >= goal
        self.peers.update(scores.keys())
        self.hits.update(k for k, won in scores.items() if won)
        self.counts[person] += len(days)
        for day in days:
            self.days[person][day].add(sport)

    def percentages(self) -> dict[str, float]:
        hits = self.hits.copy()
        for person, dates in self.days.items():
            weeks: dict[date, set[str]] = defaultdict(set)
            months: dict[int, set[int]] = defaultdict(set)
            for day, sports in dates.items():
                weeks[day - timedelta(days=day.weekday())].update(sports)
                months[day.year].add(day.month)
            longest = length = 0
            for week in sorted(weeks):
                length = length + 1 if week - timedelta(days=7) in weeks else 1
                longest = max(length, longest)
            ordered = sorted(dates)
            hits.update(
                "sessions" + str(n)
                for n in (1, 10, 25, 50, 100, 250, 500, 1000)
                if self.counts[person] >= n
            )
            hits.update("days" + str(n) for n in (30, 100, 365, 1000) if len(dates) >= n)
            hits.update("weeks" + str(n) for n in (4, 12, 26, 52) if longest >= n)
            special = {
                "trio": any(len(s) == 3 for s in dates.values()),
                "multi": any(len(s) == 3 for s in weeks.values()),
                "fullYear": any(len(m) == 12 for m in months.values()),
                "comeback": any(
                    (b - a).days > 30 for a, b in zip(ordered[:-1], ordered[1:], strict=True)
                ),
                "newYear": any((d.month, d.day) == (1, 1) for d in dates),
                "finale": any((d.month, d.day) == (12, 31) for d in dates),
                "leap": any((d.month, d.day) == (2, 29) for d in dates),
                "weekend": any(d.weekday() == 6 and d - timedelta(days=1) in dates for d in dates),
            }
            hits.update(k for k, won in special.items() if won)
        result: dict[str, float] = {}
        for key, count in hits.items():
            size = self.peers.get(key, len(self.days))
            if size >= 30 and 3 <= count <= size - 3:
                result[key] = round(100 * count / size, 1)
        return result
