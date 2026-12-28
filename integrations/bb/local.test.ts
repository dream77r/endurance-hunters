import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { cases } from "./cases.ts";
import { calculate, tools } from "./registry.ts";

const run = (script: string, args: string[], input = "") => spawnSync(process.execPath,
  ["--experimental-strip-types", script, ...args], {encoding: "utf8", input, timeout: 10000});

test("packaged CLI works offline with either Codex package", () => {
  for (const plugin of ["endurance-hunters", "endurance-hunters-calculators"]) {
    const cli = "plugins/" + plugin + "/skills/sports-tools/scripts/cli.ts";
    const result = run(cli, ["endurance_running_pace"], '{"durationSeconds":12600,"distanceKm":42.195}');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /4:59 min\/km/);
    assert.match(result.stdout, /\/en\/tools\/pace/);
  }
});

test("stdio handshake, discovery, all calculations, invalid input and recovery", () => {
  const msg = (id: number, method: string, params = {}) => JSON.stringify({jsonrpc:"2.0",id,method,params});
  const init = msg(1, "initialize", {protocolVersion:"2025-11-25", capabilities:{},clientInfo:{name:"test",version:"1"}});
  const call = (id: number, name: string, args: unknown) => msg(id, "tools/call", {name, arguments: args});
  const input = [msg(0,"tools/list"), init, '{"jsonrpc":"2.0","method":"notifications/initialized"}',
    msg(2,"tools/list"), "{", call(3,"endurance_watts_per_kg",{massKg:0,watts:210}), msg(4,"resources/read"),
    ...cases.map(([name, args], i) => call(i+5, "endurance_"+name, args))].join("\n") + "\n";
  const result = run("mcp.ts", [], input);
  assert.equal(result.status, 0, result.stderr);
  const [early, session, list, malformed, invalid, denied, ...answers] = result.stdout.trim().split("\n").map(s => JSON.parse(s));
  assert.ok(early.error);
  assert.equal(session.result.protocolVersion, "2025-11-25");
  assert.deepEqual(Object.keys(session.result.capabilities), ["tools"]);
  assert.equal(list.result.tools.length, 23);
  assert.equal(answers.length, 23);
  assert.equal(malformed.error.code, -32700);
  assert.ok(invalid.result.isError);
  assert.equal(denied.error.code, -32601);
  for (const [i, [id,args]] of cases.entries()) {
    const name = "endurance_"+id;
    const schema = list.result.tools.find((t: {name:string}) => t.name === name).inputSchema;
    assert.deepEqual(schema.required.sort(), Object.keys(args).sort());
    assert.equal(schema.additionalProperties, false);
    assert.equal(answers[i].result.content[0].text, calculate(name,args));
  }
});

test("no guesses for missing values or impossible sets", () => {
  assert.equal(tools.size, cases.length);
  for (const [id,args] of cases) {
    for (const extra of [{url:"https://example.org"}, {language:"xyz"}, {[Object.keys(args)[0]]:null}]) {
      assert.throws(() => calculate("endurance_"+id,{...args,...extra}));
    }
  }
  assert.throws(() => calculate("endurance_pace_converter", {value:120,unit:2}));
  assert.throws(() => calculate("endurance_swim_css", {time400Seconds:380,time200Seconds:190}));
  assert.throws(() => calculate("endurance_average_speed", {distanceKm:10,movingSeconds:99,elapsedSeconds:2}));
  assert.throws(() => calculate("endurance_cutoff_pace", {distanceKm:10,remainingSeconds:99,stopsSeconds:99}));
  assert.throws(() => calculate("endurance_track_laps", {distanceM:1.5,lapM:400,secondsPerKm:300}));
});

test("match browser rounding and running limits", () => {
  assert.match(calculate("endurance_cycling_work",{watts:107,durationSeconds:25}), /^2\.68 kJ/);
  assert.match(calculate("endurance_watts_per_kg",{watts:267.5,massKg:100}), /^2\.68 W\/kg/);
  assert.match(calculate("endurance_running_pace",{distanceKm:500,durationSeconds:180000}), /^6:00 min\/km/);
  assert.throws(() => calculate("endurance_running_pace",{distanceKm:501,durationSeconds:180000}));
  assert.throws(() => calculate("endurance_running_pace",{distanceKm:5,durationSeconds:3600000}));
});
