import { expect, it } from "vitest";
import { buildPlan, planCSV } from "../tools/plan";

it("includes a partial finish, counts rests only before the finish and preserves the target", () => {
  const half = buildPlan(21.0975, 7200, 5, 30, "08:05")!;
  expect(half.points.map(p => p.km)).toEqual([5, 10, 15, 20, 21.0975]);
  expect(half.moving).toBe(7080);
  expect(half.points[0].leave - half.points[0].arrive).toBe(30);
  expect(half.points.at(-1)).toMatchObject({ arrive: 7200, leave: 7200, local: "10:05:00", day: 0 });
  const ten = buildPlan(10, 3000, 5, 60, "23:45")!;
  expect(ten.points[0].arrive).toBe(1470);
  expect(ten.points[1]).toMatchObject({local:"00:35:00", day:1});
  expect(planCSV(ten, ["km", "arrival", "leave", "clock", "day"])).toContain("10,00:50:00,00:50:00,00:35:00,1");
});

it("rejects impossible stops, invalid inputs and unbounded tables", () => {
  for (const args of [[10,300,1,60],[0,30,1,0],[5,100,0,0],[5,Infinity,1,0],[9000,60,1,0],[5,60,5,-5]]) {
    expect(buildPlan(args[0],args[1],args[2],args[3],"12:00")).toBeNull();
  }
  expect(buildPlan(10,3000,1,0,"28:00")).toBeNull();
});
