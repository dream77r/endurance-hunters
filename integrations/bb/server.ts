import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

// Keep division and time formatting within the safe range for JS numbers.
const positive = z.number().min(0.001).max(1e9);
const nonnegative = z.number().nonnegative().max(1e9);

function clock(seconds: number, includeHours = true): string {
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const pad = (value: number) => String(value).padStart(2, "0");
  const prefix = includeHours
    ? `${Math.floor(minutes / 60)}:${pad(minutes % 60)}`
    : String(minutes);
  return `${prefix}:${pad(rounded % 60)}`;
}

export default function plugin(bb: BbPluginApi) {
  bb.agents.registerTool({
    name: "endurance_running_pace",
    description: "Calculate average running pace and speed from kilometres and seconds. Темп и скорость бега.",
    parameters: z.strictObject({ distanceKm: positive, durationSeconds: positive }),
    async execute({ distanceKm, durationSeconds }) {
      const pace = durationSeconds / distanceKm;
      return `${clock(pace, false)} min/km · ${(3600 / pace).toFixed(2)} km/h`;
    },
  });

  bb.agents.registerTool({
    name: "endurance_watts_per_kg",
    description: "Calculate cycling power per kilogram from watts and rider mass in kg. Удельная мощность в Вт/кг.",
    parameters: z.strictObject({ watts: nonnegative, massKg: positive }),
    async execute({ watts, massKg }) {
      return `${(watts / massKg).toFixed(2)} W/kg`;
    },
  });

  bb.agents.registerTool({
    name: "endurance_triathlon_splits",
    description: "Sum five separate triathlon durations in seconds. Require both transitions, even if zero. Этапы и финиш триатлона с обеими транзитными зонами.",
    parameters: z.strictObject({
      swimSeconds: positive,
      t1Seconds: nonnegative,
      bikeSeconds: positive,
      t2Seconds: nonnegative,
      runSeconds: positive,
    }),
    async execute({ swimSeconds, t1Seconds, bikeSeconds, t2Seconds, runSeconds }) {
      const splits = { Swim: swimSeconds, T1: t1Seconds, Bike: bikeSeconds, T2: t2Seconds, Run: runSeconds };
      const rows = ["Segment | Split | Elapsed (h:mm:ss)"];
      let elapsed = 0;
      for (const [segment, duration] of Object.entries(splits)) {
        elapsed += duration;
        rows.push(`${segment} | ${clock(duration)} | ${clock(elapsed)}`);
      }
      rows.push(`Finish ${clock(elapsed)}`);
      return rows.join("\n");
    },
  });
}
