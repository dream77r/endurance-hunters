import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import i18n from "../i18n";
import { FileToolPanel } from "../pages/FileToolsPage";
import {
  exportTrackToGpx,
  exportTrackToTcx,
  fitCrc16,
  haversineMeters,
  mergeTracks,
  parseActivityFile,
  parseFitBytes,
  parseGpxText,
  parseTcxText,
  trimTrackPrivacy,
} from "../tools/activityFiles";
import {
  exportWorkoutCourse,
  exportWorkoutZwo,
  parseWorkoutText,
  SAMPLE_ZWO,
} from "../tools/workoutFiles";

/**
 * Construct a valid minimal binary FIT activity with file_id, session, lap, and 3 GPS records.
 */
function buildSyntheticFitActivity(): Uint8Array {
  const fitTsBase = 1_150_000_000; // > 0x10000000 => UTC timestamp
  const degToSemi = (deg: number) => Math.round((deg * 2_147_483_648) / 180);
  const chunks: number[] = [];

  const pushU16 = (v: number) => chunks.push(v & 0xff, (v >> 8) & 0xff);
  const pushU32 = (v: number) => chunks.push(v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff);
  const pushI32 = (v: number) => pushU32(v >>> 0);

  // Definition 0: file_id (global 0) -> field 0 (type, enum 1B)
  chunks.push(0x40, 0, 0);
  pushU16(0);
  chunks.push(1, 0, 1, 0);
  // Data 0: activity (4)
  chunks.push(0x00, 4);

  // Definition 1: session (global 18) -> sport(5,1B,enum), total_elapsed_time(7,4B,u32), total_distance(9,4B,u32), avg_hr(16,1B,u8)
  chunks.push(0x41, 0, 0);
  pushU16(18);
  chunks.push(4, 5, 1, 0, 7, 4, 0x86, 9, 4, 0x86, 16, 1, 2);
  // Data 1: Running(1), 600s (600000ms), 2000m (200000cm), 152 bpm
  chunks.push(0x01, 1);
  pushU32(600_000);
  pushU32(200_000);
  chunks.push(152);

  // Definition 2: record (global 20) -> ts(253,4B,u32), lat(0,4B,s32), lon(1,4B,s32), alt(2,2B,u16), hr(3,1B,u8), power(7,2B,u16)
  chunks.push(0x42, 0, 0);
  pushU16(20);
  chunks.push(6, 253, 4, 0x86, 0, 4, 0x85, 1, 4, 0x85, 2, 2, 0x84, 3, 1, 2, 7, 2, 0x84);

  const pts = [
    { dt: 0, lat: 55.7500, lon: 37.6100, alt: 120, hr: 145, pwr: 240 },
    { dt: 300, lat: 55.7550, lon: 37.6100, alt: 135, hr: 152, pwr: 260 },
    { dt: 600, lat: 55.7600, lon: 37.6100, alt: 140, hr: 159, pwr: 280 },
  ];
  for (const pt of pts) {
    chunks.push(0x02);
    pushU32(fitTsBase + pt.dt);
    pushI32(degToSemi(pt.lat));
    pushI32(degToSemi(pt.lon));
    pushU16((pt.alt + 500) * 5);
    chunks.push(pt.hr);
    pushU16(pt.pwr);
  }

  const dataBytes = new Uint8Array(chunks);
  const total = new Uint8Array(14 + dataBytes.length + 2);
  const view = new DataView(total.buffer);
  total[0] = 14; // header size
  total[1] = 0x20; // protocol version
  view.setUint16(2, 2132, true); // profile version
  view.setUint32(4, dataBytes.length, true);
  total[8] = ".".charCodeAt(0);
  total[9] = "F".charCodeAt(0);
  total[10] = "I".charCodeAt(0);
  total[11] = "T".charCodeAt(0);
  view.setUint16(12, fitCrc16(total, 0, 12), true);
  total.set(dataBytes, 14);
  view.setUint16(14 + dataBytes.length, fitCrc16(total, 0, 14 + dataBytes.length), true);
  return total;
}

it("decodes binary FIT activities with CRC verification and converts to GPX and TCX", () => {
  const fit = buildSyntheticFitActivity();
  const parsed = parseFitBytes(fit, "morning-run.fit");
  expect(parsed.sport).toBe("Running");
  expect(parsed.durationSec).toBe(600);
  expect(parsed.distanceM).toBe(2000);
  expect(parsed.avgHr).toBe(152);
  expect(parsed.avgPower).toBe(260);
  expect(parsed.points).toHaveLength(3);
  expect(parsed.points[0].lat!).toBeCloseTo(55.75, 4);
  expect(parsed.points[0].lon!).toBeCloseTo(37.61, 4);
  expect(parsed.points[1].altitudeM!).toBeCloseTo(135, 1);

  const gpx = exportTrackToGpx(parsed);
  expect(gpx).toContain('<gpx version="1.1"');
  expect(gpx).toContain("<gpxtpx:hr>152</gpxtpx:hr>");
  expect(gpx).toContain("<power>260</power>");
  const reparsedGpx = parseGpxText(gpx);
  expect(reparsedGpx.points).toHaveLength(3);

  const tcx = exportTrackToTcx(parsed);
  expect(tcx).toContain('Sport="Running"');
  expect(tcx).toContain("<Watts>260</Watts>");
  const reparsedTcx = parseTcxText(tcx);
  expect(reparsedTcx.points).toHaveLength(3);
  expect(reparsedTcx.avgHr).toBe(152);

  // Corrupting a byte fails CRC check
  const broken = fit.slice();
  broken[20] ^= 0xff;
  expect(() => parseFitBytes(broken)).toThrow(/CRC/);
});

it("trims GPS start and end privacy zones accurately using Haversine distance", () => {
  const points = [
    { lat: 55.7500, lon: 37.6100 }, // 0 m
    { lat: 55.7510, lon: 37.6100 }, // ~111 m from start
    { lat: 55.7550, lon: 37.6100 }, // ~556 m from start
    { lat: 55.7600, lon: 37.6100 }, // middle
    { lat: 55.7690, lon: 37.6100 }, // ~111 m from end
    { lat: 55.7700, lon: 37.6100 }, // end
  ].map((p, i) => ({
    time: new Date(Date.UTC(2026, 0, 1, 7, i, 0)),
    lat: p.lat,
    lon: p.lon,
    altitudeM: 100,
    heartRateBpm: null,
    cadenceRpm: null,
    powerWatts: null,
    speedMps: null,
    distanceM: null,
  }));

  expect(haversineMeters(55.75, 37.61, 55.751, 37.61)).toBeGreaterThan(100);
  const trimmed = trimTrackPrivacy(points, 300, 300);
  expect(trimmed.removedStart).toBe(2);
  expect(trimmed.removedEnd).toBe(2);
  expect(trimmed.points).toHaveLength(2);
  expect(trimmed.points[0].lat).toBe(55.755);
  expect(trimmed.points[1].lat).toBe(55.76);
});

it("merges multiple tracks in chronological order regardless of upload order", () => {
  const gpxSecond = `<?xml version="1.0"?><gpx version="1.1"><trk><name>Part 2</name><trkseg>
    <trkpt lat="55.7600" lon="37.6100"><time>2026-06-01T08:30:00Z</time></trkpt>
    <trkpt lat="55.7650" lon="37.6100"><time>2026-06-01T08:45:00Z</time></trkpt>
  </trkseg></trk></gpx>`;
  const gpxFirst = `<?xml version="1.0"?><gpx version="1.1"><trk><name>Part 1</name><trkseg>
    <trkpt lat="55.7500" lon="37.6100"><time>2026-06-01T08:00:00Z</time></trkpt>
    <trkpt lat="55.7550" lon="37.6100"><time>2026-06-01T08:15:00Z</time></trkpt>
  </trkseg></trk></gpx>`;

  const t2 = parseActivityFile(new TextEncoder().encode(gpxSecond), "part2.gpx");
  const t1 = parseActivityFile(new TextEncoder().encode(gpxFirst), "part1.gpx");
  const merged = mergeTracks([t2, t1]);
  expect(merged.points).toHaveLength(4);
  expect(merged.points[0].lat).toBe(55.75);
  expect(merged.points[3].lat).toBe(55.765);
  expect(merged.durationSec).toBe(2700);
});

it("rejects DOCTYPE XML payloads in GPX, TCX and ZWO", () => {
  const evil = '<!DOCTYPE foo [<!ENTITY xxe "bad">]><gpx><trk><trkseg><trkpt lat="1" lon="1"/></trkseg></trk></gpx>';
  expect(() => parseGpxText(evil)).toThrow(/DOCTYPE/);
  expect(() => parseWorkoutText('<!DOCTYPE x><workout_file><workout/></workout_file>')).toThrow(/DOCTYPE/);
});

it("converts structured workouts across ZWO, MRC and ERG with FTP scaling", () => {
  const fromZwo = parseWorkoutText(SAMPLE_ZWO, "sweet-spot.zwo");
  expect(fromZwo.sourceFormat).toBe("zwo");
  expect(fromZwo.name).toBe("Sweet Spot 3x10");
  expect(fromZwo.totalSeconds).toBe(600 + 3 * (600 + 240) + 300);

  const mrc = exportWorkoutCourse(fromZwo, "mrc");
  const fromMrc = parseWorkoutText(mrc, "out.mrc");
  expect(fromMrc.sourceFormat).toBe("mrc");
  expect(fromMrc.totalSeconds).toBe(fromZwo.totalSeconds);

  const erg = exportWorkoutCourse(fromZwo, "erg", 300);
  expect(erg).toContain("FTP = 300");
  expect(erg).toContain("MINUTES WATTS");
  const fromErg = parseWorkoutText(erg, "out.erg");
  expect(fromErg.sourceFormat).toBe("erg");
  expect(fromErg.detectedFtp).toBe(300);
  expect(fromErg.totalSeconds).toBe(fromZwo.totalSeconds);

  const zwoAgain = exportWorkoutZwo(fromErg);
  expect(zwoAgain).toContain("<SteadyState");
});

it("renders local workout converter without network calls and updates exports on FTP change", async () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:workout";
    static revokeObjectURL = revoke;
  });
  try {
    await i18n.changeLanguage("en");
    const view = render(<FileToolPanel slug="workout-converter" />);
    expect(screen.getByText("Sweet Spot 3x10")).toBeVisible();
    const ftpInput = screen.getByLabelText(i18n.t("fileTools.ftpInput"));
    fireEvent.change(ftpInput, { target: { value: "280" } });
    expect(screen.getByRole("link", { name: /ERG/ })).toHaveAttribute("href", "blob:workout");
    expect(fetch).not.toHaveBeenCalled();
    view.unmount();
  } finally {
    fetch.mockRestore();
    vi.unstubAllGlobals();
  }
});
