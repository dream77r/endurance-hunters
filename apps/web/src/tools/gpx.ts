function decimal(point: Element, tag: string) {
  const text = point.getElementsByTagNameNS("*", tag)[0]?.textContent?.trim();
  return text && /^[+-]?\d+(\.\d+)?$/.test(text) ? text : null;
}

// Construct a new track from validated scalar values only. Never copy XML fragments.
export function tcxToGpx(source: string) {
  if (/<!DOCTYPE/i.test(source)) throw new Error("DOCTYPE");
  const doc = new DOMParser().parseFromString(source, "application/xml");
  if (doc.documentElement.localName !== "TrainingCenterDatabase" || doc.querySelector("parsererror")) {
    throw new Error("TCX");
  }
  const segments: string[] = [];
  for (const track of doc.getElementsByTagNameNS("*", "Track")) {
    const points: string[] = [];
    for (const point of track.getElementsByTagNameNS("*", "Trackpoint")) {
      const lat = decimal(point, "LatitudeDegrees");
      const lon = decimal(point, "LongitudeDegrees");
      if (!lat || !lon || Math.abs(Number(lat)) > 90 || Math.abs(Number(lon)) > 180) continue;
      const elevation = decimal(point, "AltitudeMeters");
      const time = point.getElementsByTagNameNS("*", "Time")[0]?.textContent?.trim();
      const ele = elevation ? `<ele>${elevation}</ele>` : "";
      const stamp = time && /^[\dT:.+Z-]+$/.test(time) && Number.isFinite(Date.parse(time))
        ? `<time>${time}</time>` : "";
      points.push(`<trkpt lat="${lat}" lon="${lon}">${ele}${stamp}</trkpt>`);
    }
    if (points.length) segments.push(`<trkseg>${points.join("")}</trkseg>`);
  }
  if (!segments.length) throw new Error("GPS");
  return '<?xml version="1.0" encoding="UTF-8"?>' +
    '<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="Endurance Hunters">' +
    `<trk>${segments.join("")}</trk></gpx>`;
}
