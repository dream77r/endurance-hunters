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
