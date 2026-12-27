import { positive, seconds } from "../race";
import type { LabSlug } from "./catalog";

type Field = {
  kind: "decimal" | "integer" | "duration" | "start" | "unit";
  initial: string;
  min: number;
  max: number;
};
export type Format = "time" | "split" | "clock" | "number";
type Calculator = {
  fields: Field[];
  formats: Format[];
  solve: (...args: number[]) => number[] | null;
};

const decimal = (value: number, min = 0.01, max = 2000): Field =>
  ({ kind: "decimal", initial: String(value), min, max });
const integer = (value: number, max = 100000, min = 1): Field =>
  ({ kind: "integer", initial: String(value), min, max });
const duration = (initial: string, min = 1, max = 3599999): Field =>
  ({ kind: "duration", initial, min, max });
const pace = (initial: string) => duration(initial, 60, 3600);
const mile = 1.609344;
const day = 86400;

export const calculators: Record<LabSlug, Calculator> = {
  "pace-converter": {
    fields: [pace("5:00"), { kind: "unit", initial: "0", min: 0, max: 3 }],
    formats: ["time", "time", "number", "number"],
    solve(value, unit) {
      const perKm = [value, value / mile, 3600 / value, 3600 / (value * mile)][unit];
      return [perKm, perKm * mile, 3600 / perKm, 3600 / perKm / mile];
    },
  },
  "race-predictor": {
    fields: [decimal(5, 3, 42.195), duration("25:00", 60, 86400), decimal(10, 3, 42.195)],
    formats: ["time", "time"],
    solve(from, time, to) {
      const estimate = Math.round(time * (to / from) ** 1.06 / 10) * 10;
      return [estimate, estimate / to];
    },
  },
  "negative-split": {
    fields: [decimal(10), duration("50:00"), duration("1:00")],
    formats: ["time", "time", "time", "time"],
    solve(km, total, gap) {
      const first = Math.ceil((total + gap) / 2);
      const second = total - first;
      return second > 0 ? [first, second, 2 * first / km, 2 * second / km] : null;
    },
  },
  "track-laps": {
    fields: [integer(5000), integer(400, 10000), pace("5:00")],
    formats: ["number", "number", "split"],
    solve: (meters, lap, perKm) => [Math.floor(meters / lap), meters % lap, lap * perKm / 1000],
  },
  "running-distance": {
    fields: [duration("45:00"), pace("5:00")],
    formats: ["number", "number"],
    solve: (total, perKm) => [total / perKm, total / perKm / mile],
  },
  "interval-training": {
    fields: [integer(6, 1000), integer(400), pace("4:00"), duration("1:30", 0)],
    formats: ["split", "number", "time", "time"],
    solve(count, meters, perKm, rest) {
      const rep = meters * perKm / 1000;
      return [rep, count * meters, count * rep, count * rep + (count - 1) * rest];
    },
  },
  "cycling-vam": {
    fields: [decimal(450, 0.1, 50000), duration("30:00")],
    formats: ["number", "number"],
    solve: (rise, time) => [rise * 3600 / time, rise * 60 / time],
  },
  "bike-gearing": {
    fields: [integer(40, 100), integer(16, 100), integer(2100, 4000, 500), decimal(90, 1, 300)],
    formats: ["number", "number", "number"],
    solve(front, rear, mm, rpm) {
      const rollout = front / rear * mm / 1000;
      return [front / rear, rollout, rollout * rpm * 0.06];
    },
  },
  "climb-gradient": {
    fields: [decimal(120, 0.1, 10000), decimal(2)],
    formats: ["number", "number"],
    solve(meters, km) {
      const ratio = meters / (1000 * km);
      return [ratio * 100, Math.atan(ratio) * 180 / Math.PI];
    },
  },
  "cycling-work": {
    fields: [decimal(200, 1, 4000), duration("1:30:00")],
    formats: ["number", "number"],
    solve: (watts, time) => [watts * time / 1000, watts * time / 3600],
  },
  "average-speed": {
    fields: [decimal(60, 0.01, 50000), duration("2:00:00"), duration("2:30:00")],
    formats: ["number", "number", "time"],
    solve: (km, moving, elapsed) => moving > elapsed ? null
      : [km * 3600 / moving, km * 3600 / elapsed, elapsed - moving],
  },
  "ftp-percentage": {
    fields: [decimal(250, 1, 2000), decimal(80, 0.1, 1000)],
    formats: ["number", "number"],
    solve: (ftp, percent) => [ftp * percent / 100, Math.abs(ftp - ftp * percent / 100)],
  },
  "pool-lengths": {
    fields: [integer(1500), integer(25, 200)],
    formats: ["number", "number", "number"],
    solve: (meters, length) => [Math.floor(meters / length), Math.floor(meters / (2 * length)), meters % length],
  },
  "swim-css": {
    fields: [duration("6:40", 120, 3600), duration("3:10", 60, 1800)],
    formats: ["split", "split"],
    solve: (long, short) => long <= 2 * short ? null : [(long - short) / 2, (long - short) / 4],
  },
  "swim-send-off": {
    fields: [integer(10, 1000, 2), integer(100), duration("1:45", 30, 1800), duration("2:00")],
    formats: ["split", "split", "time", "split"],
    solve(count, meters, per100, interval) {
      const swim = meters * per100 / 100;
      const last = (count - 1) * interval;
      return swim > interval ? null : [swim, interval - swim, last, last + swim];
    },
  },
  "swim-pace": {
    fields: [integer(1500), duration("27:30")],
    formats: ["split", "split", "split"],
    solve: (meters, time) => [100, 50, 25].map(length => length * time / meters),
  },
  "finish-time": {
    fields: [{ kind: "start", initial: "22:00", min: 0, max: day - 1 }, duration("3:30:00")],
    formats: ["clock", "number"],
    solve: (start, elapsed) => [(start + elapsed) % day, Math.floor((start + elapsed) / day)],
  },
  "cutoff-pace": {
    fields: [decimal(10), duration("1:05:00"), duration("5:00", 0)],
    formats: ["time", "time", "number"],
    solve(km, remaining, stops) {
      const moving = remaining - stops;
      return moving > 0 ? [moving, moving / km, km * 3600 / moving] : null;
    },
  },
  "transition-time": {
    fields: [duration("2:30:00"), duration("2:22:00"), duration("5:00", 0)],
    formats: ["time", "time"],
    solve: (goal, legs, t1) => legs + t1 >= goal ? null : [goal - legs, goal - legs - t1],
  },
  "relay-time": {
    fields: [duration("25:00"), duration("1:00", 0), duration("23:00"), duration("1:00", 0), duration("26:00")],
    formats: ["time", "time", "time"],
    solve(a, t1, b, t2, c) {
      const second = a + t1;
      const third = second + b + t2;
      return [second, third, third + c];
    },
  },
};

export function fieldFor(slug: LabSlug, index: number, values: string[]): Field {
  if (slug === "pace-converter" && index === 0 && Number(values[1]) >= 2) {
    return decimal(12, 0.1, 100);
  }
  return calculators[slug].fields[index];
}

export function parseField(field: Field, raw: string) {
  const text = raw.trim();
  let value: number | null;
  switch (field.kind) {
    case "start":
      value = /^([01]?\d|2[0-3]):[0-5]\d$/.test(text) ? seconds(text + ":00") : null;
      break;
    case "duration":
      value = seconds(text);
      break;
    case "unit":
    case "integer":
      value = /^\d+$/.test(text) ? Number(text) : null;
      break;
    case "decimal":
      value = positive(text);
  }
  return value !== null && value >= field.min && value <= field.max ? value : null;
}

export function calculate(slug: LabSlug, values: string[]) {
  const tool = calculators[slug];
  if (values.length !== tool.fields.length) return null;
  const numbers: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const value = parseField(fieldFor(slug, i, values), values[i]);
    if (value === null) return null;
    numbers.push(value);
  }
  return tool.solve(...numbers);
}
