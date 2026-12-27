import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { calculate, formatTime } from "./calculators.mjs";

test("last split is an exact fractional distance", () => {
  const { pace, speed, splits } = calculate("pace", ["21,1", "1:45:30", "5"]);
  assert.equal(pace, 300);
  assert.equal(speed, 12);
  assert.deepEqual(splits, [[5, 1500], [10, 3000], [15, 4500], [20, 6000], [21.1, 6330]]);
  assert.equal(formatTime(3599.6), "1:00:00");
});

test("power ratio uses decimal weight", () => {
  assert.deepEqual(calculate("watts-per-kg", ["245", "61,25"]), { ratio: 4 });
});

test("triathlon includes exactly two transitions", () => {
  const args = ["1500", "40", "10", "2:00", "30", "5:00", "3:00", "2:00"];
  assert.deepEqual(calculate("triathlon", args), { swim: 1800, bike: 4800, run: 3000, total: 9900 });
  assert.equal(calculate("triathlon", [...args.slice(0, 6), "0:00", "0:00"]).total, 9600);
  for (let i = 0; i < args.length; i++) {
    assert.equal(calculate("triathlon", args.with(i, "bad")), null);
  }
});

test("malformed inputs cannot create unbounded lists or invalid results", () => {
  for (const values of [["501", "5:00", "1"], ["5", "1:60", "1"], ["5", "1:00", "0.00001"]]) {
    assert.equal(calculate("pace", values), null);
  }
  for (const bad of ["", "0", "-1", "Infinity", "5a", "2e9"]) {
    assert.equal(calculate("watts-per-kg", ["200", bad]), null);
  }
});

test("popup has no permissions, background process or site access", () => {
  const manifest = JSON.parse(readFileSync(new URL("manifest.json", import.meta.url)));
  assert.equal(manifest.manifest_version, 3);
  for (const key of ["permissions", "host_permissions", "background", "content_scripts"]) {
    assert.equal(key in manifest, false);
  }
  assert.match(manifest.content_security_policy.extension_pages, /connect-src 'none'/);
});

test("local track filtering rejects untrusted XML and caps bytes before reading", async () => {
  const { inspectFile } = await import("./track.mjs");
  let read = false;
  assert.equal((await inspectFile({ size: 5000001, text() { read = true; } })).error, "size");
  assert.equal(read, false);
  for (const xml of ["<!DOCTYPE gpx><gpx/>", "<!ENTITY x 'text'>", "<?xml-stylesheet href='x'?>"]) {
    assert.equal((await inspectFile({ size: xml.length, text: async () => xml })).error, "invalid");
  }
});

test("track duration requires valid ordered full timestamps for all usable points", async () => {
  const { duration } = await import("./track.mjs");
  const start = "2026-03-01T10:00:00+01:00";
  const end = "2026-03-01T09:01:15Z";
  assert.equal(duration([start, end]), 75);
  for (const dates of [[start], [start, null, end], [end, start], ["2026-02-29T10:00:00Z", end],
    ["2026-03-01T09:00:00", end]]) assert.equal(duration(dates), null);
});
