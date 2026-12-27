import { expect, it } from "vitest";
import { clock, seconds, positive, running, triathlon } from "../tools/race";
import { tcxToGpx } from "../tools/gpx";

it("parses local decimals and unambiguous clock values", () => {
  expect(positive("21,0975")).toBe(21.0975);
  for (const invalid of ["", "0", "-1", "1e90", "1,1.1"]) expect(positive(invalid)).toBeNull();
  expect(seconds("60:05")).toBe(3605);
  expect(seconds("1:00:05")).toBe(3605);
  expect(seconds("2:60")).toBeNull();
  expect(seconds("0:60:00")).toBeNull();
  expect(clock(3599.6)).toBe("1:00:00");
});

it("keeps fractional finish distances and rounds cumulative times only once", () => {
  const run = running(21.0975, 6300, 5);
  expect(run.pace).toBeCloseTo(298.61, 1);
  expect(run.splits).toHaveLength(5);
  expect(run.splits.at(-1)).toEqual({ km: 21.0975, elapsed: 6300 });
  expect(run.splits.at(-2)?.elapsed).toBeCloseTo(5972.27, 1);
  expect(running(10, 3000, 1).speed).toBe(12);
});

it("accounts for both transitions and swim pace per hundred metres", () => {
  expect(triathlon([1500, 40, 10], 120, 30, 300, 180, 120)).toEqual([1800, 4800, 3000, 9900]);
});

it("exports GPS points and segment boundaries without private TCX fields", () => {
  const track = '<Track><Trackpoint><Time>2025-02-01T12:00:00Z</Time><Position><LatitudeDegrees>0</LatitudeDegrees><LongitudeDegrees>-2</LongitudeDegrees></Position><AltitudeMeters>3</AltitudeMeters><Notes>private</Notes></Trackpoint></Track>';
  const xml = tcxToGpx('<TrainingCenterDatabase xmlns="urn:tcx">' + track.repeat(2) + '</TrainingCenterDatabase>');
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  expect(doc.querySelectorAll("trkseg")).toHaveLength(2);
  expect(doc.querySelector("trkpt")?.getAttribute("lat")).toBe("0");
  expect(doc.querySelector("ele")?.textContent).toBe("3");
  expect(doc.querySelector("time")?.textContent).toBe("2025-02-01T12:00:00Z");
  expect(xml).not.toContain("private");
  for (const invalid of ["<bad", "<TrainingCenterDatabase/>", track.replace(">0<", ">91<"), "<!DOCTYPE x>" + track]) {
    expect(() => tcxToGpx(invalid)).toThrow();
  }
});
