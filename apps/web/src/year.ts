// Ordered by start time, including imports. No stream, location or athlete identity.
export type Fact = { day: string; sport: string; seconds: number | null; meters: number | null; share: boolean };

export function recap(history: Fact[], year: number) {
  const rows = history.filter(r => r.day.startsWith(year + "-"));
  const jan = Date.UTC(year, 0, 1);
  const daily: number[] = Array((Date.UTC(year + 1, 0, 1) - jan) / 86400000).fill(0);
  const months: number[] = Array(12).fill(0);
  const dates = new Set<string>();
  for (const r of rows) {
    dates.add(r.day);
    daily[(Date.parse(r.day) - jan) / 86400000]++;
    months[Number(r.day.slice(5, 7)) - 1]++;
  }
  function total(metric: "seconds" | "meters") {
    let sum: number | null = null;
    for (const r of rows) {
      const value = r[metric];
      if (value != null) sum = (sum ?? 0) + value;
    }
    return sum;
  }
  return {
    year, daily, months, days: dates.size, count: rows.length, seconds: total("seconds"), meters: total("meters"),
    partial: rows.some(r => r.seconds == null || r.meters == null),
  };
}

export const distances = {
  run: [1000, 5000, 10000, 21097.5, 42195, 50000, 100000],
  bike: [10000, 25000, 50000, 100000, 160934.4, 200000],
  swim: [500, 1000, 1500, 1900, 3800, 5000, 10000],
};

export function records(history: Fact[]) {
  return (Object.keys(distances) as (keyof typeof distances)[]).map(sport => {
    let best: Fact | undefined;
    let previous: number | undefined;
    for (const r of history) {
      if (r.sport === sport && r.meters != null && r.meters > (best?.meters ?? 0)) {
        previous = best?.meters ?? undefined;
        best = r;
      }
    }
    return { sport, best, previous };
  });
}

export function milestones(history: Fact[]) {
  const dates = new Set<string>();
  const months = new Map<string, Set<string>>();
  const daily = new Map<string, Set<string>>();
  const weekly = new Map<number, Set<string>>();
  const totals = new Map<string, number>();
  function add<K>(map: Map<K, Set<string>>, key: K, value: string) {
    const set = map.get(key) ?? new Set<string>();
    set.add(value);
    map.set(key, set);
    return set.size;
  }
  let trio = false;
  let multi = false;
  let fullYear = false;
  let comeback = false;
  let previousDay: number | undefined;
  let last: number | undefined;
  let streak = 0;
  let longest = 0;
  for (const r of history) {
    // 1970-01-01 was Thursday. Work in UTC on already local calendar dates.
    const day = Date.parse(r.day) / 86400000;
    const week = Math.floor((day + 3) / 7);
    if (previousDay != null && day - previousDay > 30) comeback = true;
    previousDay = day;
    dates.add(r.day);
    if (add(months, r.day.slice(0, 4), r.day.slice(5, 7)) === 12) fullYear = true;
    if (Object.hasOwn(distances, r.sport)) {
      if (add(daily, r.day, r.sport) === 3) trio = true;
      if (add(weekly, week, r.sport) === 3) multi = true;
      if (r.meters != null) totals.set(r.sport, (totals.get(r.sport) ?? 0) + r.meters);
    }
    if (week === last) continue;
    streak = last != null && week === last + 1 ? streak + 1 : 1;
    longest = Math.max(longest, streak);
    last = week;
  }
  function series(kind: string, targets: number[], value: number | null) {
    return targets.map(target => ({ kind, target, value, id: kind + target }));
  }
  const special = {
    trio, multi, fullYear, comeback,
    newYear: history.some(r => r.day.endsWith("-01-01")),
    finale: history.some(r => r.day.endsWith("-12-31")),
    leap: history.some(r => r.day.endsWith("-02-29")),
    weekend: history.some(r => new Date(r.day).getUTCDay() === 0 &&
      dates.has(new Date(Date.parse(r.day) - 86400000).toISOString().slice(0, 10))),
  };
  return [
    ...records(history).flatMap(({ sport, best }) => series(sport, distances[sport], best?.meters ?? (totals.has(sport) ? 0 : null))),
    ...series("totalRun", [100000, 500000, 1000000, 5000000], totals.get("run") ?? null),
    ...series("totalBike", [500000, 1000000, 5000000, 10000000], totals.get("bike") ?? null),
    ...series("totalSwim", [10000, 50000, 100000, 500000], totals.get("swim") ?? null),
    ...series("days", [30, 100, 365, 1000], dates.size),
    ...Object.entries(special).map(([id, won]) => ({ id, kind: "special", target: 1, value: Number(won) })),
    ...series("weeks", [4, 12, 26, 52], longest),
    ...series("sessions", [1, 10, 25, 50, 100, 250, 500, 1000], history.length),
  ];
}
