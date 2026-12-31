import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { tools, calculate } from "./registry.ts";

export default function plugin(bb: BbPluginApi) {
  for (const [name, tool] of tools) {
    const fields: Record<string, z.ZodNumber> = {};
    for (const [key, { min, max, integer }] of Object.entries(tool.fields)) {
      fields[key] = (integer ? z.number().int() : z.number()).min(min).max(max);
    }
    bb.agents.registerTool({
      name,
      description: tool.description,
      parameters: z.strictObject({ ...fields, language: z.enum(["en", "ru"]).optional() }),
      async execute(args) {
        return calculate(name, args);
      },
    });
  }
}
