export function positive(text: string) {
  const decimal = text.trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(decimal)) return null;
  const value = Number(decimal);
  return value > 0 && Number.isFinite(value) ? value : null;
}

export function seconds(text: string) {
  if (!/^\d{1,3}(:[0-5]\d){1,2}$/.test(text.trim())) return null;
  return text.trim().split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

export function clock(value: number) {
  const s = Math.round(value);
  const hours = Math.floor(s / 3600);
  const minutes = String(Math.floor(s / 60) % 60).padStart(hours ? 2 : 1, "0");
  return (hours ? hours + ":" : "") + minutes + ":" + String(s % 60).padStart(2, "0");
}

export function running(distance: number, duration: number, step: number) {
  const pace = duration / distance;
  const splits = Array.from({ length: Math.ceil(distance / step) }, (_, i) => {
    const km = Math.min((i + 1) * step, distance);
    return { km, elapsed: km === distance ? duration : km * pace };
  });
  return { pace, speed: 3600 / pace, splits };
}

export function triathlon(
  [metres, bikeKm, runKm]: readonly [number, number, number],
  swimSecondsPer100: number, bikeKph: number, runSecondsPerKm: number,
  t1: number, t2: number,
) {
  const swim = metres / 100 * swimSecondsPer100;
  const bike = bikeKm / bikeKph * 3600;
  const run = runKm * runSecondsPerKm;
  return [swim, bike, run, swim + t1 + bike + t2 + run];
}
