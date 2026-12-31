// Ordered by start time, including imports. No stream, location or athlete identity.
export type Fact = { id?: string; day: string; sport: string; seconds: number | null; meters: number | null; share: boolean };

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
  swim: [500, 1000, 1500, 1900, 2000, 3800, 5000, 10000],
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

const DAY = 86400000;
const numberDay = (day: string) => Date.parse(day) / DAY;
const monday = (day: number) => Math.floor((day + 3) / 7) * 7 - 3;
const iso = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);
export type Hit = { row: Fact; start?: string; end?: string };
export type Milestone = {
  id: string; kind: string; level: number; target: number; value: number | null; hits: Hit[];
};
type WeekRun = {
  start: string; end: string; length: number; count: number;
  meters: number | null; seconds: number | null; partial: boolean; firsts: Fact[];
};

// Rows are canonical activities in chronological order. An empty current week
// can still be completed until Sunday, so it does not break last week's run.
export function streaks(rows: Fact[], today: string) {
  const series: WeekRun[] = [];
  const thisMonday = monday(numberDay(today));
  let last = -Infinity;
  for (const row of rows) {
    const week = monday(numberDay(row.day));
    if (week > last + 7) {
      series.push({ start: iso(week), end: "", count: 0, length: 0, firsts: [],
        meters: null, seconds: null, partial: false });
    }
    const run = series[series.length - 1];
    if (week !== last) {
      run.length++;
      run.firsts.push(row);
      run.end = iso(week + 6);
    }
    last = week;
    run.count++;
    if (row.meters != null) run.meters = (run.meters ?? 0) + row.meters;
    if (row.seconds != null) run.seconds = (run.seconds ?? 0) + row.seconds;
    if (row.meters == null || row.seconds == null) run.partial = true;
  }
  const current = last === thisMonday || last === thisMonday - 7 ? series.at(-1) : undefined;
  const best = series.reduce<WeekRun | undefined>((b, r) => !b || r.length > b.length ? r : b, undefined);
  return { series, current, best, pending: !!current && last < thisMonday };
}

export function milestones(rows: Fact[], runs = streaks(rows, rows.at(-1)?.day ?? "1970-01-01").series) {
  const list: Milestone[] = [];
  function add(kind: string, targets: number[], value: number | null, qualify: (n: number) => Hit[]) {
    targets.forEach((target, i) => list.push({
      kind, target, id: kind + target, level: i + 1, value, hits: qualify(target),
    }));
  }
  const totals = {
    run: [100000, 500000, 1000000, 5000000],
    bike: [500000, 1000000, 5000000, 10000000],
    swim: [10000, 50000, 100000, 500000],
  };
  for (const sport of Object.keys(distances) as (keyof typeof distances)[]) {
    let total: number | null = null;
    let best: number | null = null;
    const outings: { row: Fact; meters: number; sum: number }[] = [];
    for (const row of rows) {
      if (row.sport !== sport || row.meters == null) continue;
      total = (total ?? 0) + row.meters;
      best = Math.max(best ?? 0, row.meters);
      outings.push({ row, meters: row.meters, sum: total });
    }
    add(sport, distances[sport], best, n => outings.filter(o => o.meters >= n).map(o => ({ row: o.row })));
    const key = "total" + sport[0].toUpperCase() + sport.slice(1);
    add(key, totals[sport], total, n => {
      const crossed = outings.find(o => o.sum >= n);
      return crossed ? [{ row: crossed.row }] : [];
    });
  }
  add("weeks", [4,12,26,52], runs.reduce((n, r) => Math.max(n, r.length), 0),
    n => runs.filter(r => r.length >= n).map(r => ({
      row: r.firsts[n-1], start: r.start, end: iso(numberDay(r.start) + 7 * n - 1),
    })));
  add("sessions", [1,10,25,50,100,250,500,1000], rows.length, n => rows[n-1] ? [{ row: rows[n-1] }] : []);

  const special: Record<string, Hit[]> = {
    trio: [], multi: [], fullYear: [], comeback: [], newYear: [], finale: [], leap: [], weekend: [],
  };
  const days: Fact[] = [];
  const sportsDay = new Set<string>();
  const sportsWeek = new Set<string>();
  const months = new Set<string>();
  let prev = -Infinity;
  function completed(set: Set<string>, key: string, count: number) {
    if (set.has(key)) return false;
    set.add(key);
    return set.size === count;
  }
  for (const row of rows) {
    const day = numberDay(row.day);
    const week = monday(day);
    if (week !== monday(prev)) sportsWeek.clear();
    if (day !== prev) {
      sportsDay.clear();
      if (days.at(-1)?.day.slice(0, 4) !== row.day.slice(0, 4)) months.clear();
      if (completed(months, row.day.slice(5,7), 12)) special.fullYear.push({ row });
      if (days.length && day - prev > 30) special.comeback.push({ row });
      if (day === week + 6 && prev === day - 1) special.weekend.push({ row, start: iso(prev), end: row.day });
      if (row.day.endsWith("-01-01")) special.newYear.push({ row });
      if (row.day.endsWith("-12-31")) special.finale.push({ row });
      if (row.day.endsWith("-02-29")) special.leap.push({ row });
      days.push(row);
    }
    if (Object.hasOwn(distances, row.sport)) {
      if (completed(sportsDay, row.sport, 3)) special.trio.push({ row });
      if (completed(sportsWeek, row.sport, 3)) special.multi.push({ row, start: iso(week), end: iso(week + 6) });
    }
    prev = day;
  }
  add("days", [30,100,365,1000], days.length, n => days[n-1] ? [{ row: days[n-1] }] : []);
  Object.entries(special).forEach(([id, hits], i) => list.push({
    kind: "special", target: 1, level: i+1, id, value: Number(!!hits.length), hits,
  }));
  return list;
}

export function nearest(list: Milestone[], active: number) {
  const seen = new Set<string>();
  return list.flatMap(a => {
    if (a.hits.length || a.kind === "special" || seen.has(a.kind)) return [];
    const value = a.kind === "weeks" ? active : a.value;
    if (!value) return [];
    seen.add(a.kind);
    return [{ ...a, value, ratio: value / a.target }];
  }).sort((a, b) => b.ratio - a.ratio).slice(0, 3);
}

// Filtering private imports may move an unlock into another year, or invent
// a comeback. Export only the real first occurrence if independently supported.
export function publicMedals(all: Milestone[], visible: Milestone[]) {
  const safe = new Map(visible.map(a => [a.id, a.hits[0]]));
  return all.filter(a => {
    const first = a.hits[0], other = safe.get(a.id);
    return first && other && first.row.share && first.row === other.row &&
      first.start === other.start && first.end === other.end;
  });
}
