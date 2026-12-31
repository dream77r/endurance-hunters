import { expect, it } from "vitest";
import { recap, milestones } from "../year";

const run = { day: "2024-02-29", sport: "run", meters: 5000, seconds: 1800, share: true };

it("counts active dates once, isolates years and keeps missing values unknown", () => {
  const history = [run, { ...run, meters: null, seconds: null }, { ...run, day: "2023-01-01" }];
  expect(recap(history, 2024)).toMatchObject({ days: 1, count: 2, meters: 5000, seconds: 1800, partial: true });
  expect(recap([{ ...run, meters: null }], 2024).meters).toBeNull();
  expect(recap(Array(510).fill(run), 2024).count).toBe(510);
});

it("uses a single outing for distance awards and Monday weeks across New Year", () => {
  const list = milestones(["2023-12-25","2024-01-07","2024-01-08","2024-01-15"]
    .map(day => ({ ...run, day })));
  expect(list.find(a => a.id === "run10000")?.value).toBe(5000);
  expect(list.find(a => a.id === "weeks4")?.value).toBe(4);
});

it("distinguishes lifetime totals, distinct days and three sports on the same day", () => {
  const rides = Array(20).fill(run);
  const list = milestones([...rides, { ...run, sport: "swim" }, { ...run, sport: "bike" }]);
  expect(list).toHaveLength(56);
  expect(list.find(a => a.id === "totalRun100000")?.value).toBe(100000);
  expect(list.find(a => a.id === "days30")?.value).toBe(1);
  expect(list.find(a => a.id === "trio")?.value).toBe(1);
  expect(milestones(rides).find(a => a.id === "trio")?.value).toBe(0);
});

it("positions daily rays correctly in leap years", () => {
  const summary = recap([run, run, { ...run, day: "2024-12-31" }], 2024);
  expect(summary.daily).toHaveLength(366);
  expect(summary.daily[59]).toBe(2);
  expect(summary.daily[365]).toBe(1);
  expect(recap([], 2025).daily).toHaveLength(365);
});

it("does not present missing distance as zero progress", () => {
  const goal = milestones([{ ...run, meters: null }]).find(a => a.id === "run5000");
  expect(goal?.value).toBeNull();
});

it("gives successive milestones distinct artwork", async () => {
  const { patchUrl } = await import("../components/awardArt");
  expect(new Set(Array.from({ length: 8 }, (_, i) => patchUrl("run", i + 1))).size).toBe(8);
});

it("dates first crossings, not the most recent record or import", () => {
  const rows = [run, {...run, day: "2024-05-01", meters: 12000}, {...run, day: "2025-01-01", meters: 84000}];
  const list = milestones(rows);
  expect(list.find(a => a.id === "run5000")?.hits.map(h => h.row.day)).toEqual(rows.map(r => r.day));
  expect(list.find(a => a.id === "totalRun100000")?.hits[0].row.day).toBe("2025-01-01");
  expect(list.find(a => a.id === "sessions1")?.hits).toHaveLength(1);
});

it("keeps the first four-week period and splits old and ongoing records", async () => {
  const { streaks } = await import("../year");
  const rows = ["2023-12-27","2024-01-07","2024-01-08","2024-01-15","2024-01-16","2024-02-03"]
    .map(day => ({ ...run, day }));
  expect(milestones(rows).find(a => a.id === "weeks4")?.hits[0]).toMatchObject({
    start: "2023-12-25", end: "2024-01-21", row: { day: "2024-01-15" },
  });
  expect(streaks(rows,"2024-02-08")).toMatchObject({ best: { length: 4, count: 5 }, current: { length: 1 } });
  expect(streaks(rows,"2024-02-12").current).toBeUndefined();
});

it("ranks only the next goal per category and uses current weeks for remaining progress", async () => {
  const { nearest } = await import("../year");
  const rows = Array.from({ length: 26 }, (_, i) => ({
    ...run, day: new Date(Date.UTC(2024, 0, 1 + i * 7)).toISOString().slice(0, 10), meters: 4564.1,
  }));
  const next = nearest(milestones(rows), 0);
  expect(next).toHaveLength(3);
  expect(next.filter(a => a.kind === "run").map(a => a.target)).toEqual([5000]);
  expect(next.find(a => a.kind === "weeks")).toBeUndefined();
});

it("never shifts a hidden first or cumulative milestone into the shared album", async () => {
  const { publicMedals } = await import("../year");
  const rows = [{ ...run, share: false, meters: 96000 }, { ...run, day: "2025-01-01" }];
  const safe = publicMedals(milestones(rows), milestones(rows.slice(1)));
  expect(safe.map(a => a.id)).not.toContain("run5000");
  expect(safe.map(a => a.id)).not.toContain("totalRun100000");
  expect(safe.map(a => a.id)).toContain("newYear");
});
