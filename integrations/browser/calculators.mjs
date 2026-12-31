function number(raw) {
  const text = raw.trim().replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const value = Number(text);
  return value >= 0.001 && value <= 1000000 ? value : null;
}

function seconds(raw) {
  const text = raw.trim();
  if (!/^\d{1,3}(:[0-5]\d){1,2}$/.test(text)) return null;
  return text.split(":").reduce((total, part) => total * 60 + Number(part), 0);
}

export function formatTime(value) {
  const seconds = Math.round(value);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return (hours ? hours + ":" : "") + String(minutes).padStart(hours ? 2 : 1, "0")
    + ":" + String(seconds % 60).padStart(2, "0");
}

export function calculate(tool, values) {
  if (tool === "pace" && values.length === 3) {
    const km = number(values[0]);
    const time = seconds(values[1]);
    const step = number(values[2]);
    if (!km || km > 500 || !time || ![1, 2, 5, 10].includes(step)) return null;
    const pace = time / km;
    const splits = Array.from({ length: Math.ceil(km / step) }, (_, index) => {
      const mark = Math.min((index + 1) * step, km);
      return [mark, mark === km ? time : mark * pace];
    });
    return { pace, speed: 3600 / pace, splits };
  }
  if (tool === "watts-per-kg" && values.length === 2) {
    const [watts, kg] = values.map(number);
    return watts && kg ? { ratio: watts / kg } : null;
  }
  if (tool === "triathlon" && values.length === 8) {
    const [metres, ride, distance] = values.slice(0, 3).map(number);
    const pace = seconds(values[3]);
    const kph = number(values[4]);
    const [runPace, first, second] = values.slice(5).map(seconds);
    if (!metres || !ride || !distance || !pace || !kph || !runPace || first === null || second === null) return null;
    const swim = metres * pace / 100;
    const bike = ride * 3600 / kph;
    const run = distance * runPace;
    return { swim, bike, run, total: swim + bike + run + first + second };
  }
  return null;
}
