// The same pure calculations back BB, the local CLI and the stdio MCP server.
import { calculators, fieldFor } from "./engine.ts";

type Range = { min: number; max: number; integer?: boolean };
type Tool = {
  slug: string;
  description: string;
  fields: Record<string, Range>;
  solve: (args: Record<string, number>) => string | null;
};

function clock(seconds: number, hours = true, wall = false): string {
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const pad = (value: number) => String(value).padStart(2, "0");
  const h = Math.floor(minutes / 60);
  const prefix = hours ? (wall ? pad(h) : h) + ":" + pad(minutes % 60) : String(minutes);
  return prefix + ":" + pad(rounded % 60);
}

// Intl rounds decimal ties consistently with the browser calculators.
const numeric = new Intl.NumberFormat("en", { useGrouping: false, maximumFractionDigits: 2 });
const fixed = new Intl.NumberFormat("en", { useGrouping: false, minimumFractionDigits: 2, maximumFractionDigits: 2 });
const positive = { min: 0.001, max: 1e9 };
const nonnegative = { min: 0, max: 1e9 };
export const tools = new Map<string, Tool>([
  ["endurance_running_pace", {
    slug: "pace", description: "Running pace and speed. Темп и скорость бега.",
    fields: { distanceKm: { min: 0.001, max: 500 }, durationSeconds: { min: 1, max: 3599999, integer: true } },
    solve({ distanceKm, durationSeconds }) {
      const pace = durationSeconds / distanceKm;
      return clock(pace, false) + " min/km · " + fixed.format(3600 / pace) + " km/h";
    },
  }],
  ["endurance_watts_per_kg", {
    slug: "watts-per-kg", description: "Cycling power per kilogram. Удельная мощность в Вт/кг.",
    fields: { watts: nonnegative, massKg: positive },
    solve: ({ watts, massKg }) => fixed.format(watts / massKg) + " W/kg",
  }],
  ["endurance_triathlon_splits", {
    slug: "triathlon", description: "Triathlon splits and finish. Include both transitions, even if zero. Триатлон с обеими транзитными зонами.",
    fields: { swimSeconds: positive, t1Seconds: nonnegative, bikeSeconds: positive, t2Seconds: nonnegative, runSeconds: positive },
    solve({ swimSeconds, t1Seconds, bikeSeconds, t2Seconds, runSeconds }) {
      const splits = { Swim: swimSeconds, T1: t1Seconds, Bike: bikeSeconds, T2: t2Seconds, Run: runSeconds };
      const rows = ["Segment | Split | Elapsed (h:mm:ss)"];
      let elapsed = 0;
      for (const [segment, duration] of Object.entries(splits)) {
        elapsed += duration;
        rows.push(segment + " | " + clock(duration) + " | " + clock(elapsed));
      }
      rows.push("Finish " + clock(elapsed));
      return rows.join("\n");
    },
  }],
]);

// Ordered input names and output labels correspond to the web calculator fields and formats.
const specs: Record<keyof typeof calculators, [string, string[], string[]]> = {
  "pace-converter": ["Convert pace or speed. Unit 0 = s/km, 1 = s/mi, 2 = km/h, 3 = mph. Конвертер темпа.",
    ["value", "unit"], ["min/km", "min/mi", "km/h", "mph"]],
  "race-predictor": ["Riegel race time estimate from a previous result. Прогноз по результату забега.",
    ["fromKm", "durationSeconds", "toKm"], ["estimated finish", "min/km"]],
  "negative-split": ["Two equal distances with a faster second half. Разница между половинами дистанции.",
    ["distanceKm", "totalSeconds", "gapSeconds"], ["first half", "second half", "min/km first", "min/km second"]],
  "track-laps": ["Full laps, remainder and lap time. Круги на стадионе.",
    ["distanceM", "lapM", "secondsPerKm"], ["laps", "m extra", "per lap"]],
  "running-distance": ["Distance from duration and pace. Дистанция по темпу и времени.",
    ["durationSeconds", "secondsPerKm"], ["km", "mi"]],
  "interval-training": ["Running repetitions with rest only between reps. Беговые интервалы с отдыхом между ними.",
    ["count", "distanceM", "secondsPerKm", "restSeconds"], ["per rep", "m of work", "work time", "total"]],
  "cycling-vam": ["Vertical ascent rate. Вертикальная скорость подъёма.",
    ["gainM", "durationSeconds"], ["m/h", "m/min"]],
  "bike-gearing": ["Gear ratio, development and speed. Передача, укладка и скорость. wheelMm = wheel circumference.",
    ["frontTeeth", "rearTeeth", "wheelMm", "rpm"], ["ratio", "m/rev", "km/h"]],
  "climb-gradient": ["Grade from rise and horizontal distance. Уклон подъёма.",
    ["gainM", "horizontalKm"], ["%", "degrees"]],
  "cycling-work": ["Mechanical work at average power. Механическая работа по средней мощности.",
    ["watts", "durationSeconds"], ["kJ", "Wh"]],
  "average-speed": ["Moving and overall speed, stopped time. Скорость в движении и с остановками.",
    ["distanceKm", "movingSeconds", "elapsedSeconds"], ["km/h moving", "km/h overall", "stopped"]],
  "ftp-percentage": ["Power target as percent of FTP. Мощность по проценту FTP.",
    ["ftpWatts", "percent"], ["W", "W absolute gap to FTP"]],
  "pool-lengths": ["Full pool lengths and out-and-back laps. Число бассейнов и остаток.",
    ["distanceM", "poolM"], ["lengths", "round trips", "m extra"]],
  "swim-css": ["Critical swim pace from 400 m and 200 m tests. Критическая скорость плавания CSS.",
    ["time400Seconds", "time200Seconds"], ["/100 m", "/50 m"]],
  "swim-send-off": ["Timed swim sets, rest and last start. Серия в бассейне со стартом по интервалу.",
    ["count", "distanceM", "secondsPer100m", "intervalSeconds"], ["per rep", "rest", "last start", "total"]],
  "swim-pace": ["Swim pace per 100, 50 and 25 metres. Темп плавания.",
    ["distanceM", "durationSeconds"], ["/100 m", "/50 m", "/25 m"]],
  "finish-time": ["Finish clock time. startSeconds = seconds since local midnight. Время финиша и смена дня.",
    ["startSeconds", "durationSeconds"], ["finish", "days later"]],
  "cutoff-pace": ["Pace required before cutoff after stops. Темп до отсечки с учётом остановок.",
    ["distanceKm", "remainingSeconds", "stopsSeconds"], ["moving time", "min/km", "km/h"]],
  "transition-time": ["Transition budget from target and combined leg times. Запас на транзитные зоны.",
    ["goalSeconds", "legsSeconds", "t1Seconds"], ["T1 + T2", "T2"]],
  "relay-time": ["Relay with three legs and two handoffs. Эстафета с тремя этапами и двумя передачами.",
    ["leg1Seconds", "handoff1Seconds", "leg2Seconds", "handoff2Seconds", "leg3Seconds"],
    ["start leg 2", "start leg 3", "finish"]],
};

function format(value: number, kind: string) {
  if (kind === "clock") return clock(value, true, true);
  if (kind === "number") return numeric.format(value);
  const ticks = Math.round(value * 10);
  if (kind === "split") return clock(Math.floor(ticks / 10), ticks >= 36000) + (ticks % 10 ? "." + ticks % 10 : "");
  return clock(value, value >= 3599.5);
}

for (const slug of Object.keys(specs) as (keyof typeof calculators)[]) {
  const [description, names, labels] = specs[slug];
  const calc = calculators[slug];
  if (names.length !== calc.fields.length || labels.length !== calc.formats.length) throw Error("Invalid field map " + slug);
  const fields: Record<string, Range> = {};
  names.forEach((name, i) => {
    const { min, max, kind } = calc.fields[i];
    fields[name] = slug === "pace-converter" && i === 0 ? { min: 0.1, max: 3600 }
      : { min, max, integer: kind !== "decimal" };
  });
  tools.set("endurance_" + slug.replaceAll("-", "_"), {
    slug, description, fields,
    solve(args) {
      const values = names.map(name => args[name]);
      if (slug === "pace-converter") {
        const field = fieldFor(slug, 0, values.map(String));
        if (args.value < field.min || args.value > field.max || (args.unit < 2 && !Number.isInteger(args.value))) return null;
      }
      const results = calc.solve(...values);
      return results && results.map((n, i) => format(n, calc.formats[i]) + " " + labels[i]).join(" · ");
    },
  });
}

export function calculate(name: string, input: unknown): string {
  const tool = tools.get(name);
  if (!tool || !input || typeof input !== "object" || Array.isArray(input)) throw Error("Invalid tool or input");
  const args = input as Record<string, unknown>;
  const { language, ...numbers } = args;
  if (language !== undefined && language !== "ru" && language !== "en") throw Error("Expected ru or en");
  if (Object.keys(numbers).some(key => !Object.hasOwn(tool.fields, key))) throw Error("Unknown field");
  for (const [key, {min, max, integer}] of Object.entries(tool.fields)) {
    const n = numbers[key];
    if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
      throw Error("Invalid " + key + " (" + min + "–" + max + ")");
    }
  }
  const answer = tool.solve(numbers as Record<string, number>);
  if (!answer) throw Error("Inconsistent values. Check durations, units and distance.");
  const prefix = language === "ru" ? "" : "/en";
  return answer + "\nhttps://endurance-hunters.ru" + prefix + "/tools/" + tool.slug;
}
