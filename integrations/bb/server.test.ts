import assert from "node:assert/strict";
import { after, test } from "node:test";
import { createFakePluginHost, experimental_scanPublicSdkOnly } from "@get-bb/plugin-sdk/testing";
import plugin from "./server.ts";
import { cases } from "./cases.ts";

const { bb, harness } = createFakePluginHost({ pluginId: "endurance-hunters" });
plugin(bb);
after(() => harness.lifecycle.dispose());
const call = async (name: string, args: unknown) => {
  const text = String(await harness.behavior.callAgentTool(name, args));
  return args && typeof args === "object" && "language" in args ? text : text.split("\nhttps://")[0];
};

test("10 km in 52:30 and a pace that rounds up to the next minute", async () => {
  assert.equal(await call("endurance_running_pace", { distanceKm: 10, durationSeconds: 3150 }),
    "5:15 min/km · 11.43 km/h");
  assert.equal(await call("endurance_running_pace", { distanceKm: 5, durationSeconds: 1499 }),
    "5:00 min/km · 12.01 km/h");
});

test("calculate power per kilogram including explicit zero watts", async () => {
  assert.equal(await call("endurance_watts_per_kg", { watts: 250, massKg: 75 }), "3.33 W/kg");
  assert.equal(await call("endurance_watts_per_kg", { watts: 0, massKg: 75 }), "0.00 W/kg");
});

const splits = { swimSeconds: 900, t1Seconds: 120, bikeSeconds: 2400, t2Seconds: 60, runSeconds: 1500 };

test("include each transition once and report cumulative times", async () => {
  assert.equal(await call("endurance_triathlon_splits", splits), [
    "Segment | Split | Elapsed (h:mm:ss)",
    "Swim | 0:15:00 | 0:15:00",
    "T1 | 0:02:00 | 0:17:00",
    "Bike | 0:40:00 | 0:57:00",
    "T2 | 0:01:00 | 0:58:00",
    "Run | 0:25:00 | 1:23:00",
    "Finish 1:23:00",
  ].join("\n"));
});

test("sum unrounded legs and allow explicit zero transitions", async () => {
  const result = await call("endurance_triathlon_splits", {
    swimSeconds: 900.4, t1Seconds: 0, bikeSeconds: 2400.4, t2Seconds: 0, runSeconds: 1500.4,
  });
  assert.match(String(result), /Finish 1:20:01$/);
});

test("reject missing, negative, non-finite, ambiguous or extraneous inputs", async () => {
  for (const distanceKm of [0, -1, NaN, Infinity, "10", Number.MIN_VALUE]) {
    await assert.rejects(call("endurance_running_pace", { distanceKm, durationSeconds: 60 }), /invalid/);
  }
  for (const args of [{ massKg: 70 }, { massKg: 0, watts: 200 }, { massKg: 70, watts: -1 }]) {
    await assert.rejects(call("endurance_watts_per_kg", args), /invalid/);
  }
  for (const overrides of [{ t1Seconds: undefined }, { t2Seconds: -1 }, { swimSeconds: 0 }, { name: "x" }]) {
    await assert.rejects(call("endurance_triathlon_splits", { ...splits, ...overrides }), /invalid/);
  }
});

test("use only the public SDK and no account or thread lookups", async () => {
  const scan = await experimental_scanPublicSdkOnly(import.meta.dirname);
  assert.deepEqual(scan.violations, []);
  assert.deepEqual(scan.privateDependencies, []);
  assert.deepEqual(harness.inspection.sdk.calls, []);
});



for (const [id, args, expected] of cases) {
  test(id + " calculates locally and offers the relevant calculator", async () => {
    const answer = String(await call("endurance_" + id, { ...args, language: "ru" }));
    assert.ok(answer.includes(expected), answer);
    const slug = id === "running_pace" ? "pace" : id === "triathlon_splits" ? "triathlon" : id.replaceAll("_", "-");
    assert.ok(answer.endsWith("https://endurance-hunters.ru/tools/" + slug), answer);
  });
}
