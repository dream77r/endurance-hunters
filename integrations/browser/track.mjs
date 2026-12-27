// Retain only counts and elapsed seconds after inspecting the user's selection.
export function duration(stamps) {
  if (stamps.length < 2) return null;
  let first;
  let previous;
  for (const stamp of stamps) {
    if (!stamp || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(stamp)) return null;
    const date = stamp.slice(0, 10);
    const midnight = Date.parse(date + "T00:00:00Z");
    if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date) return null;
    const time = Date.parse(stamp);
    if (!Number.isFinite(time) || (previous !== undefined && time < previous)) return null;
    first ??= time;
    previous = time;
  }
  return (previous - first) / 1000;
}

function coordinate(text, limit) {
  return text && /^[+-]?\d+(?:\.\d+)?$/.test(text.trim()) && Math.abs(Number(text)) <= limit;
}

function child(parent, name) {
  if (!parent) return null;
  return Array.from(parent.children).find(node => node.localName === name);
}

function value(parent, name) {
  const node = child(parent, name);
  return node && !node.childElementCount ? node.textContent.trim() : null;
}

export async function inspectFile(file) {
  if (file.size > 5000000) return { error: "size" };
  const invalid = { error: "invalid" };
  try {
    const source = await file.text();
    if (/<!DOCTYPE|<!ENTITY|<\?(?!xml\s)/i.test(source)) return invalid;
    const doc = new DOMParser().parseFromString(source, "application/xml");
    const root = doc.documentElement.localName;
    const gpx = root === "gpx";
    if ((!gpx && root !== "TrainingCenterDatabase") || doc.querySelector("parsererror")) return invalid;
    const points = doc.getElementsByTagNameNS("*", gpx ? "trkpt" : "Trackpoint");
    const stamps = [];
    for (const point of points) {
      if (point.parentElement?.localName !== (gpx ? "trkseg" : "Track")) continue;
      const position = gpx ? null : child(point, "Position");
      const lat = gpx ? point.getAttribute("lat") : value(position, "LatitudeDegrees");
      const lon = gpx ? point.getAttribute("lon") : value(position, "LongitudeDegrees");
      if (coordinate(lat, 90) && coordinate(lon, 180)) {
        stamps.push(value(point, gpx ? "time" : "Time"));
      }
    }
    return stamps.length
      ? { count: stamps.length, skipped: points.length - stamps.length, seconds: duration(stamps) }
      : invalid;
  } catch {
    return invalid;
  }
}
