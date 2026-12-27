/**
 * Local, dependency-free FIT / GPX / TCX activity parser, exporter,
 * GPS privacy trimmer and chronological track merger (AGPL-3.0-only).
 * Zero network calls, zero proprietary FIT SDK code.
 */

export type ActivityFormat = "fit" | "gpx" | "tcx";

export interface TrackSample {
  time: Date | null;
  lat: number | null;
  lon: number | null;
  altitudeM: number | null;
  heartRateBpm: number | null;
  cadenceRpm: number | null;
  powerWatts: number | null;
  speedMps: number | null;
  distanceM: number | null;
}

export interface ParsedTrack {
  format: ActivityFormat;
  name: string;
  sport: string | null;
  startTime: Date | null;
  durationSec: number | null;
  distanceM: number | null;
  avgHr: number | null;
  maxHr: number | null;
  avgPower: number | null;
  elevationGainM: number | null;
  laps: number;
  points: TrackSample[];
}

export interface PrivacyTrimResult {
  points: TrackSample[];
  removedStart: number;
  removedEnd: number;
  totalLocatedBefore: number;
  totalLocatedAfter: number;
}

const FIT_EPOCH_UNIX_SEC = 631_065_600; // 1989-12-31T00:00:00Z
const SEMICIRCLE_TO_DEG = 180 / 2_147_483_648;
const MAX_FILE_BYTES = 20_000_000;

const FIT_SPORTS: Record<number, string> = {
  0: "Generic",
  1: "Running",
  2: "Cycling",
  3: "Transition",
  4: "Fitness",
  5: "Swimming",
  10: "Training",
  11: "Walking",
  12: "Cross Country Skiing",
  15: "Rowing",
  17: "Hiking",
  18: "Multisport",
};

const CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401,
  0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
];

export function fitCrc16(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0;
  for (let i = start; i < end; i++) {
    const byte = bytes[i];
    let tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[byte & 0xf];
    tmp = CRC_TABLE[crc & 0xf];
    crc = (crc >> 4) & 0x0fff;
    crc = crc ^ tmp ^ CRC_TABLE[(byte >> 4) & 0xf];
  }
  return crc;
}

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const sinLat = Math.sin(dLat / 2);
  const sinLon = Math.sin(dLon / 2);
  const a = sinLat * sinLat + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * sinLon * sinLon;
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, Math.max(0, a))));
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function finiteNumber(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function validLat(v: number | null): number | null {
  return v !== null && Number.isFinite(v) && Math.abs(v) <= 90 ? v : null;
}

function validLon(v: number | null): number | null {
  return v !== null && Number.isFinite(v) && Math.abs(v) <= 180 ? v : null;
}

function parseIsoDate(raw: string | null | undefined): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^[\dT:.+Z-]+$/.test(trimmed)) return null;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

function summarizePoints(
  points: TrackSample[],
  overrides: Partial<Pick<ParsedTrack, "sport" | "startTime" | "durationSec" | "distanceM" | "avgHr" | "maxHr" | "avgPower" | "elevationGainM" | "laps">> = {},
) {
  const timed = points.filter(p => p.time !== null);
  const startTime = overrides.startTime ?? (timed.length > 0 ? timed[0].time : null);
  let durationSec = overrides.durationSec ?? null;
  if (durationSec === null && timed.length >= 2) {
    const span = (timed[timed.length - 1].time!.getTime() - timed[0].time!.getTime()) / 1000;
    if (span >= 0) durationSec = span;
  }

  let distanceM = overrides.distanceM ?? null;
  if (distanceM === null) {
    const lastDist = [...points].reverse().find(p => p.distanceM !== null)?.distanceM ?? null;
    if (lastDist !== null) {
      distanceM = lastDist;
    } else {
      let sum = 0;
      let prev: { lat: number; lon: number } | null = null;
      let hadSegment = false;
      for (const p of points) {
        if (p.lat !== null && p.lon !== null) {
          if (prev) {
            sum += haversineMeters(prev.lat, prev.lon, p.lat, p.lon);
            hadSegment = true;
          }
          prev = { lat: p.lat, lon: p.lon };
        }
      }
      if (hadSegment) distanceM = sum;
    }
  }

  const hrs = points.map(p => p.heartRateBpm).filter((v): v is number => v !== null);
  const avgHr = overrides.avgHr ?? (hrs.length > 0 ? Math.round(hrs.reduce((a, b) => a + b, 0) / hrs.length) : null);
  const maxHr = overrides.maxHr ?? (hrs.length > 0 ? Math.max(...hrs) : null);

  const powers = points.map(p => p.powerWatts).filter((v): v is number => v !== null);
  const avgPower = overrides.avgPower ?? (powers.length > 0 ? Math.round(powers.reduce((a, b) => a + b, 0) / powers.length) : null);

  let elevationGainM = overrides.elevationGainM ?? null;
  if (elevationGainM === null) {
    let gain = 0;
    let prevAlt: number | null = null;
    let hadAlt = false;
    for (const p of points) {
      if (p.altitudeM !== null) {
        if (prevAlt !== null) {
          hadAlt = true;
          if (p.altitudeM > prevAlt) gain += p.altitudeM - prevAlt;
        }
        prevAlt = p.altitudeM;
      }
    }
    if (hadAlt) elevationGainM = Math.round(gain);
  }

  return {
    sport: overrides.sport ?? null,
    startTime,
    durationSec,
    distanceM,
    avgHr,
    maxHr,
    avgPower,
    elevationGainM,
    laps: overrides.laps ?? 0,
  };
}

interface FitFieldDef {
  num: number;
  size: number;
  baseType: number;
}

interface FitMesgDef {
  globalNum: number;
  littleEndian: boolean;
  fields: FitFieldDef[];
  devBytes: number;
}

function readFitScalar(view: DataView, offset: number, size: number, baseType: number, le: boolean): number | null {
  const typeId = baseType & 0x1f;
  if (offset + size > view.byteLength) return null;
  switch (typeId) {
    case 0: // enum
    case 2: // uint8
    case 10: { // uint8z
      if (size < 1) return null;
      const v = view.getUint8(offset);
      if (typeId === 10 ? v === 0 : v === 0xff) return null;
      return v;
    }
    case 1: { // sint8
      if (size < 1) return null;
      const v = view.getInt8(offset);
      return v === 0x7f ? null : v;
    }
    case 3: { // sint16
      if (size < 2) return null;
      const v = view.getInt16(offset, le);
      return v === 0x7fff ? null : v;
    }
    case 4: // uint16
    case 11: { // uint16z
      if (size < 2) return null;
      const v = view.getUint16(offset, le);
      if (typeId === 11 ? v === 0 : v === 0xffff) return null;
      return v;
    }
    case 5: { // sint32
      if (size < 4) return null;
      const v = view.getInt32(offset, le);
      return v === 0x7fffffff ? null : v;
    }
    case 6: // uint32
    case 12: { // uint32z
      if (size < 4) return null;
      const v = view.getUint32(offset, le);
      if (typeId === 12 ? v === 0 : v === 0xffffffff) return null;
      return v;
    }
    case 8: { // float32
      if (size < 4) return null;
      const v = view.getFloat32(offset, le);
      return Number.isFinite(v) ? v : null;
    }
    case 9: { // float64
      if (size < 8) return null;
      const v = view.getFloat64(offset, le);
      return Number.isFinite(v) ? v : null;
    }
    default:
      return null;
  }
}

function fitTimestampToDate(fitSeconds: number | null): Date | null {
  if (fitSeconds === null || fitSeconds < 0x10000000) return null;
  return new Date((fitSeconds + FIT_EPOCH_UNIX_SEC) * 1000);
}

/**
 * Parse a binary FIT activity file (supports chained FIT frames and compressed timestamps).
 */
export function parseFitBytes(bytes: Uint8Array, name = "activity.fit"): ParsedTrack {
  if (bytes.byteLength < 14 || bytes.byteLength > MAX_FILE_BYTES) {
    throw new Error("Invalid FIT file size");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const points: TrackSample[] = [];
  let sport: string | null = null;
  let startTime: Date | null = null;
  let durationSec: number | null = null;
  let distanceM: number | null = null;
  let avgHr: number | null = null;
  let maxHr: number | null = null;
  let avgPower: number | null = null;
  let elevationGainM: number | null = null;
  let laps = 0;
  let parsedFrames = 0;

  let cursor = 0;
  while (cursor < bytes.byteLength) {
    if (cursor + 12 > bytes.byteLength) throw new Error("Truncated FIT header");
    const headerSize = bytes[cursor];
    if (headerSize < 12 || cursor + headerSize > bytes.byteLength) {
      throw new Error("Invalid FIT header size");
    }
    const sig = String.fromCharCode(
      bytes[cursor + 8],
      bytes[cursor + 9],
      bytes[cursor + 10],
      bytes[cursor + 11],
    );
    if (sig !== ".FIT") throw new Error("Missing .FIT signature");

    const dataSize = view.getUint32(cursor + 4, true);
    const dataStart = cursor + headerSize;
    const dataEnd = dataStart + dataSize;
    if (dataEnd + 2 > bytes.byteLength) throw new Error("Truncated FIT data");

    if (headerSize >= 14) {
      const headerCrc = view.getUint16(cursor + 12, true);
      if (headerCrc !== 0 && headerCrc !== fitCrc16(bytes, cursor, cursor + 12)) {
        throw new Error("FIT header CRC mismatch");
      }
    }
    const fileCrc = view.getUint16(dataEnd, true);
    const crcStart = headerSize >= 14 && view.getUint16(cursor + 12, true) !== 0 ? dataStart : cursor;
    const computedFull = fitCrc16(bytes, cursor, dataEnd);
    const computedData = fitCrc16(bytes, crcStart, dataEnd);
    if (fileCrc !== 0 && fileCrc !== computedFull && fileCrc !== computedData) {
      throw new Error("FIT file CRC mismatch");
    }

    const definitions = new Map<number, FitMesgDef>();
    let lastTimestamp: number | null = null;
    let pos = dataStart;

    while (pos < dataEnd) {
      const recordHeader = bytes[pos++];
      const isCompressedTs = (recordHeader & 0x80) !== 0;
      const isDefinition = !isCompressedTs && (recordHeader & 0x40) !== 0;

      if (isDefinition) {
        const hasDevFields = (recordHeader & 0x20) !== 0;
        const localNum = recordHeader & 0x0f;
        if (pos + 5 > dataEnd) throw new Error("Truncated FIT definition");
        pos += 1; // reserved
        const arch = bytes[pos++];
        const littleEndian = arch === 0;
        const globalNum = view.getUint16(pos, littleEndian);
        pos += 2;
        const fieldCount = bytes[pos++];
        if (pos + fieldCount * 3 > dataEnd) throw new Error("Truncated FIT fields");
        const fields: FitFieldDef[] = [];
        for (let i = 0; i < fieldCount; i++) {
          fields.push({
            num: bytes[pos++],
            size: bytes[pos++],
            baseType: bytes[pos++],
          });
        }
        let devBytes = 0;
        if (hasDevFields) {
          if (pos >= dataEnd) throw new Error("Truncated FIT dev field count");
          const devCount = bytes[pos++];
          if (pos + devCount * 3 > dataEnd) throw new Error("Truncated FIT dev fields");
          for (let i = 0; i < devCount; i++) {
            pos += 1; // field num
            devBytes += bytes[pos++];
            pos += 1; // dev data index
          }
        }
        definitions.set(localNum, { globalNum, littleEndian, fields, devBytes });
        continue;
      }

      const localNum = isCompressedTs ? (recordHeader >> 5) & 0x03 : recordHeader & 0x0f;
      const def = definitions.get(localNum);
      if (!def) throw new Error(`Unknown FIT local message ${localNum}`);

      let compressedTs: number | null = null;
      if (isCompressedTs && lastTimestamp !== null) {
        const offset5 = recordHeader & 0x1f;
        compressedTs = (lastTimestamp & ~0x1f) + offset5;
        if (offset5 < (lastTimestamp & 0x1f)) compressedTs += 0x20;
        lastTimestamp = compressedTs;
      }

      const values = new Map<number, number>();
      for (const field of def.fields) {
        if (pos + field.size > dataEnd) throw new Error("Truncated FIT data record");
        if (def.globalNum === 18 || def.globalNum === 20 || def.globalNum === 0) {
          const val = readFitScalar(view, pos, field.size, field.baseType, def.littleEndian);
          if (val !== null) values.set(field.num, val);
        }
        pos += field.size;
      }
      pos += def.devBytes;
      if (pos > dataEnd) throw new Error("FIT record exceeds frame");

      const tsField = values.get(253);
      if (tsField !== undefined) lastTimestamp = tsField;

      if (def.globalNum === 0) {
        const fileType = values.get(0);
        // 4 = activity; ignore if absent, reject non-activity primary files
        if (parsedFrames === 0 && fileType !== undefined && fileType !== 4) {
          throw new Error("FIT file is not an activity");
        }
      } else if (def.globalNum === 18) {
        // Session message
        const sportCode = values.get(5);
        if (sportCode !== undefined && sport === null) {
          sport = FIT_SPORTS[sportCode] ?? `Sport ${sportCode}`;
        }
        const st = values.get(2);
        if (st !== undefined && startTime === null) startTime = fitTimestampToDate(st);
        const elapsed = values.get(7) ?? values.get(8);
        if (elapsed !== undefined) durationSec = (durationSec ?? 0) + elapsed / 1000;
        const dist = values.get(9);
        if (dist !== undefined) distanceM = (distanceM ?? 0) + dist / 100;
        const aHr = values.get(16);
        if (aHr !== undefined && avgHr === null) avgHr = aHr;
        const mHr = values.get(17);
        if (mHr !== undefined) maxHr = maxHr === null ? mHr : Math.max(maxHr, mHr);
        const aPwr = values.get(20);
        if (aPwr !== undefined && avgPower === null) avgPower = aPwr;
        const ascent = values.get(22);
        if (ascent !== undefined) elevationGainM = (elevationGainM ?? 0) + ascent;
      } else if (def.globalNum === 19) {
        laps += 1;
      } else if (def.globalNum === 20) {
        // Record message
        const rawTs = tsField ?? compressedTs;
        const rawLat = values.get(0);
        const rawLon = values.get(1);
        const rawEnhAlt = values.get(78);
        const rawAlt = values.get(2);
        const rawEnhSpeed = values.get(73);
        const rawSpeed = values.get(6);
        const rawDist = values.get(5);

        const altitudeM =
          rawEnhAlt !== undefined
            ? rawEnhAlt / 5 - 500
            : rawAlt !== undefined
              ? rawAlt / 5 - 500
              : null;
        const speedMps =
          rawEnhSpeed !== undefined
            ? rawEnhSpeed / 1000
            : rawSpeed !== undefined
              ? rawSpeed / 1000
              : null;

        points.push({
          time: fitTimestampToDate(rawTs ?? null),
          lat: validLat(rawLat !== undefined ? rawLat * SEMICIRCLE_TO_DEG : null),
          lon: validLon(rawLon !== undefined ? rawLon * SEMICIRCLE_TO_DEG : null),
          altitudeM,
          heartRateBpm: values.get(3) ?? null,
          cadenceRpm: values.get(4) ?? null,
          powerWatts: values.get(7) ?? null,
          speedMps,
          distanceM: rawDist !== undefined ? rawDist / 100 : null,
        });
      }
    }

    parsedFrames += 1;
    cursor = dataEnd + 2;
  }

  if (points.length === 0 && durationSec === null && distanceM === null) {
    throw new Error("FIT file contains no activity records");
  }

  const summary = summarizePoints(points, {
    sport,
    startTime,
    durationSec,
    distanceM,
    avgHr,
    maxHr,
    avgPower,
    elevationGainM,
    laps,
  });

  return { format: "fit", name, points, ...summary };
}

function parseXmlDoc(source: string): Document {
  if (/<!DOCTYPE/i.test(source)) throw new Error("DOCTYPE is not allowed");
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("Malformed XML");
  return doc;
}

function firstText(parent: Element, localName: string): string | null {
  return parent.getElementsByTagNameNS("*", localName)[0]?.textContent?.trim() ?? null;
}

export function parseGpxText(source: string, name = "track.gpx"): ParsedTrack {
  const doc = parseXmlDoc(source);
  if (doc.documentElement.localName !== "gpx") throw new Error("Not a GPX document");
  const trackName = firstText(doc.documentElement, "name") || name;
  const sport = firstText(doc.documentElement, "type");
  const points: TrackSample[] = [];
  for (const pt of Array.from(doc.getElementsByTagNameNS("*", "trkpt"))) {
    const lat = validLat(finiteNumber(pt.getAttribute("lat")));
    const lon = validLon(finiteNumber(pt.getAttribute("lon")));
    if (lat === null || lon === null) continue;
    points.push({
      time: parseIsoDate(firstText(pt, "time")),
      lat,
      lon,
      altitudeM: finiteNumber(firstText(pt, "ele")),
      heartRateBpm: finiteNumber(firstText(pt, "hr")),
      cadenceRpm: finiteNumber(firstText(pt, "cad")),
      powerWatts: finiteNumber(firstText(pt, "power")),
      speedMps: null,
      distanceM: null,
    });
  }
  if (points.length === 0) throw new Error("GPX file contains no valid trackpoints");
  return {
    format: "gpx",
    name: trackName,
    points,
    ...summarizePoints(points, { sport }),
  };
}

export function parseTcxText(source: string, name = "activity.tcx"): ParsedTrack {
  const doc = parseXmlDoc(source);
  if (doc.documentElement.localName !== "TrainingCenterDatabase") {
    throw new Error("Not a TCX document");
  }
  const activityEl = doc.getElementsByTagNameNS("*", "Activity")[0];
  const sport = activityEl?.getAttribute("Sport")?.trim() || null;
  const laps = doc.getElementsByTagNameNS("*", "Lap").length;
  const points: TrackSample[] = [];

  for (const pt of Array.from(doc.getElementsByTagNameNS("*", "Trackpoint"))) {
    const lat = validLat(finiteNumber(firstText(pt, "LatitudeDegrees")));
    const lon = validLon(finiteNumber(firstText(pt, "LongitudeDegrees")));
    const time = parseIsoDate(firstText(pt, "Time"));
    const altitudeM = finiteNumber(firstText(pt, "AltitudeMeters"));
    const hrNode = pt.getElementsByTagNameNS("*", "HeartRateBpm")[0];
    const heartRateBpm = hrNode ? finiteNumber(firstText(hrNode, "Value")) : null;
    const cadenceRpm = finiteNumber(firstText(pt, "Cadence")) ?? finiteNumber(firstText(pt, "RunCadence"));
    const powerWatts = finiteNumber(firstText(pt, "Watts"));
    const distanceM = finiteNumber(firstText(pt, "DistanceMeters"));
    const speedMps = finiteNumber(firstText(pt, "Speed"));

    if (lat === null && lon === null && time === null && heartRateBpm === null && powerWatts === null) {
      continue;
    }
    points.push({ time, lat, lon, altitudeM, heartRateBpm, cadenceRpm, powerWatts, speedMps, distanceM });
  }
  if (points.length === 0) throw new Error("TCX file contains no trackpoints");
  return {
    format: "tcx",
    name,
    points,
    ...summarizePoints(points, { sport, laps }),
  };
}

export function parseActivityFile(bytes: Uint8Array, filename: string): ParsedTrack {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_FILE_BYTES) {
    throw new Error("Unsupported file size");
  }
  const lower = filename.toLowerCase();
  if (lower.endsWith(".fit")) return parseFitBytes(bytes, filename);
  const text = new TextDecoder("utf-8").decode(bytes);
  if (lower.endsWith(".gpx")) return parseGpxText(text, filename);
  if (lower.endsWith(".tcx")) return parseTcxText(text, filename);
  // Fallback auto-detection by header
  if (bytes.byteLength >= 12 && bytes[8] === 0x2e && bytes[9] === 0x46 && bytes[10] === 0x49 && bytes[11] === 0x54) {
    return parseFitBytes(bytes, filename);
  }
  if (text.includes("<TrainingCenterDatabase")) return parseTcxText(text, filename);
  if (text.includes("<gpx")) return parseGpxText(text, filename);
  throw new Error("Expected a .fit, .gpx or .tcx file");
}

export function trimTrackPrivacy(
  points: TrackSample[],
  startRadiusM: number,
  endRadiusM: number,
): PrivacyTrimResult {
  const locatedIndices: number[] = [];
  for (let i = 0; i < points.length; i++) {
    if (points[i].lat !== null && points[i].lon !== null) locatedIndices.push(i);
  }
  if (locatedIndices.length === 0) {
    return {
      points: [],
      removedStart: 0,
      removedEnd: 0,
      totalLocatedBefore: 0,
      totalLocatedAfter: 0,
    };
  }

  const startOrigin = points[locatedIndices[0]];
  const endOrigin = points[locatedIndices[locatedIndices.length - 1]];

  let firstKeep = 0;
  if (startRadiusM > 0) {
    while (firstKeep < locatedIndices.length) {
      const p = points[locatedIndices[firstKeep]];
      if (haversineMeters(startOrigin.lat!, startOrigin.lon!, p.lat!, p.lon!) >= startRadiusM) {
        break;
      }
      firstKeep++;
    }
  }

  let lastKeep = locatedIndices.length - 1;
  if (endRadiusM > 0) {
    while (lastKeep >= firstKeep) {
      const p = points[locatedIndices[lastKeep]];
      if (haversineMeters(endOrigin.lat!, endOrigin.lon!, p.lat!, p.lon!) >= endRadiusM) {
        break;
      }
      lastKeep--;
    }
  }

  if (firstKeep > lastKeep) {
    return {
      points: [],
      removedStart: firstKeep,
      removedEnd: locatedIndices.length - firstKeep,
      totalLocatedBefore: locatedIndices.length,
      totalLocatedAfter: 0,
    };
  }

  const startIdx = locatedIndices[firstKeep];
  const endIdx = locatedIndices[lastKeep];
  const kept = points.slice(startIdx, endIdx + 1).filter(p => p.lat !== null && p.lon !== null);
  return {
    points: kept,
    removedStart: firstKeep,
    removedEnd: locatedIndices.length - 1 - lastKeep,
    totalLocatedBefore: locatedIndices.length,
    totalLocatedAfter: kept.length,
  };
}

export function mergeTracks(tracks: ParsedTrack[]): ParsedTrack {
  if (tracks.length === 0) throw new Error("Select at least one track");
  const sorted = [...tracks].sort((a, b) => {
    const ta = a.startTime?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const tb = b.startTime?.getTime() ?? Number.MAX_SAFE_INTEGER;
    return ta - tb;
  });

  const merged: TrackSample[] = [];
  let cumulativeDistanceOffset = 0;
  for (const track of sorted) {
    let trackMaxDist = 0;
    for (const p of track.points) {
      const dist = p.distanceM !== null ? cumulativeDistanceOffset + p.distanceM : null;
      if (p.distanceM !== null && p.distanceM > trackMaxDist) trackMaxDist = p.distanceM;
      merged.push({ ...p, distanceM: dist });
    }
    cumulativeDistanceOffset += trackMaxDist > 0 ? trackMaxDist : (track.distanceM ?? 0);
  }

  const hasAllTimes = merged.every(p => p.time !== null);
  if (hasAllTimes) {
    merged.sort((a, b) => a.time!.getTime() - b.time!.getTime());
  }

  const sports = new Set(sorted.map(t => t.sport).filter((s): s is string => Boolean(s)));
  const sport = sports.size === 1 ? [...sports][0] : sports.size > 1 ? "Multisport" : null;
  const totalDistance = sorted.every(t => t.distanceM !== null)
    ? sorted.reduce((acc, t) => acc + (t.distanceM ?? 0), 0)
    : null;
  const totalLaps = sorted.reduce((acc, t) => acc + Math.max(1, t.laps), 0);

  return {
    format: "gpx",
    name: "Endurance Hunters Merged Track",
    points: merged,
    ...summarizePoints(merged, { sport, distanceM: totalDistance, laps: totalLaps }),
  };
}

export function exportTrackToGpx(track: Pick<ParsedTrack, "name" | "sport" | "points">): string {
  const located = track.points.filter(p => p.lat !== null && p.lon !== null);
  if (located.length === 0) throw new Error("No GPS coordinates to export to GPX");

  const trkpts = located.map(p => {
    const ele = p.altitudeM !== null ? `<ele>${p.altitudeM.toFixed(1)}</ele>` : "";
    const time = p.time !== null ? `<time>${p.time.toISOString()}</time>` : "";
    const hasExt = p.heartRateBpm !== null || p.cadenceRpm !== null || p.powerWatts !== null;
    let ext = "";
    if (hasExt) {
      const hr = p.heartRateBpm !== null ? `<gpxtpx:hr>${Math.round(p.heartRateBpm)}</gpxtpx:hr>` : "";
      const cad = p.cadenceRpm !== null ? `<gpxtpx:cad>${Math.round(p.cadenceRpm)}</gpxtpx:cad>` : "";
      const pwr = p.powerWatts !== null ? `<power>${Math.round(p.powerWatts)}</power>` : "";
      const tpx = hr || cad ? `<gpxtpx:TrackPointExtension>${hr}${cad}</gpxtpx:TrackPointExtension>` : "";
      ext = `<extensions>${pwr}${tpx}</extensions>`;
    }
    return `<trkpt lat="${p.lat!.toFixed(7)}" lon="${p.lon!.toFixed(7)}">${ele}${time}${ext}</trkpt>`;
  });

  const safeName = escapeXml(track.name || "Endurance Hunters Track");
  const safeSport = track.sport ? `<type>${escapeXml(track.sport)}</type>` : "";
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<gpx version="1.1" creator="Endurance Hunters" xmlns="http://www.topografix.com/GPX/1/1" ' +
    'xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">\n' +
    `  <trk><name>${safeName}</name>${safeSport}<trkseg>\n` +
    trkpts.map(line => "    " + line).join("\n") +
    "\n  </trkseg></trk>\n</gpx>\n"
  );
}

function tcxSport(sport: string | null): "Running" | "Biking" | "Other" {
  const lower = (sport ?? "").toLowerCase();
  if (lower.includes("run")) return "Running";
  if (lower.includes("bik") || lower.includes("cycl")) return "Biking";
  return "Other";
}

export function exportTrackToTcx(track: Pick<ParsedTrack, "sport" | "startTime" | "durationSec" | "distanceM" | "points">): string {
  if (track.points.length === 0) throw new Error("No trackpoints to export to TCX");
  const start = track.startTime ?? track.points.find(p => p.time !== null)?.time ?? new Date(0);
  const startIso = start.toISOString();
  const totalSec = track.durationSec ?? 0;
  const totalDist = track.distanceM ?? 0;

  let cumulative = 0;
  let prev: { lat: number; lon: number } | null = null;
  const tps = track.points.map((p, index) => {
    const time = p.time ?? new Date(start.getTime() + index * 1000);
    let dist = p.distanceM;
    if (dist === null && p.lat !== null && p.lon !== null) {
      if (prev) cumulative += haversineMeters(prev.lat, prev.lon, p.lat, p.lon);
      prev = { lat: p.lat, lon: p.lon };
      dist = cumulative;
    }
    const pos =
      p.lat !== null && p.lon !== null
        ? `<Position><LatitudeDegrees>${p.lat.toFixed(7)}</LatitudeDegrees><LongitudeDegrees>${p.lon.toFixed(7)}</LongitudeDegrees></Position>`
        : "";
    const alt = p.altitudeM !== null ? `<AltitudeMeters>${p.altitudeM.toFixed(1)}</AltitudeMeters>` : "";
    const dst = dist !== null ? `<DistanceMeters>${dist.toFixed(1)}</DistanceMeters>` : "";
    const hr = p.heartRateBpm !== null ? `<HeartRateBpm><Value>${Math.round(p.heartRateBpm)}</Value></HeartRateBpm>` : "";
    const cad = p.cadenceRpm !== null ? `<Cadence>${Math.round(p.cadenceRpm)}</Cadence>` : "";
    const ext =
      p.powerWatts !== null
        ? `<Extensions><TPX xmlns="http://www.garmin.com/xmlschemas/ActivityExtension/v2"><Watts>${Math.round(p.powerWatts)}</Watts></TPX></Extensions>`
        : "";
    return `<Trackpoint><Time>${time.toISOString()}</Time>${pos}${alt}${dst}${hr}${cad}${ext}</Trackpoint>`;
  });

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2">\n' +
    `  <Activities><Activity Sport="${tcxSport(track.sport)}"><Id>${startIso}</Id>\n` +
    `    <Lap StartTime="${startIso}"><TotalTimeSeconds>${totalSec.toFixed(1)}</TotalTimeSeconds>` +
    `<DistanceMeters>${totalDist.toFixed(1)}</DistanceMeters><Intensity>Active</Intensity><TriggerMethod>Manual</TriggerMethod><Track>\n` +
    tps.map(line => "      " + line).join("\n") +
    "\n    </Track></Lap>\n  </Activity></Activities>\n</TrainingCenterDatabase>\n"
  );
}
