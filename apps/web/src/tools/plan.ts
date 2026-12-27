function timestamp(seconds: number) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(n => String(n).padStart(2, "0")).join(":");
}

export function buildPlan(distance: number, total: number, step: number, pause: number, start: string) {
  if (!(distance > 0 && distance <= 200 && Number.isInteger(total) && total > 0 && total <= 3599999 &&
    Number.isInteger(step) && step >= 1 && step <= 50 && Number.isInteger(pause) && pause >= 0 && pause <= 900 &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(start))) return null;
  const offset = Number(start.slice(0, 2)) * 3600 + Number(start.slice(-2)) * 60;
  const stops = (Math.ceil(distance / step) - 1) * pause;
  const moving = total - stops;
  if (moving <= 0 || moving / distance < 1 || moving / distance > 3599999) return null;
  const points = Array.from({ length: Math.ceil(distance / step) }, (_, index) => {
    const km = Math.min(distance, (index + 1) * step);
    const arrive = Math.round(moving * km / distance) + pause * index;
    const localTime = offset + arrive;
    return { km, arrive, leave: km === distance ? arrive : arrive + pause,
      local: timestamp(localTime % 86400), day: Math.floor(localTime / 86400) };
  });
  return { moving, stops, points, pace: moving / distance };
}

export function planCSV(plan: NonNullable<ReturnType<typeof buildPlan>>, headings: string[]) {
  const rows = plan.points.map(p => [p.km, timestamp(p.arrive), timestamp(p.leave), p.local, p.day].join(","));
  return [headings.join(","), ...rows].join("\r\n") + "\r\n";
}
