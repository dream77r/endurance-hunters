import { tools } from "./registry.ts";

export function schemas() {
  return Array.from(tools, ([name, tool]) => {
    const properties: Record<string, object> = { language: { type: "string", enum: ["ru", "en"], description: "Language for the calculator link" } };
    for (const [key, field] of Object.entries(tool.fields)) {
      properties[key] = { type: field.integer ? "integer" : "number", minimum: field.min, maximum: field.max };
    }
    return {
      name, description: tool.description,
      inputSchema: { type: "object", properties, required: Object.keys(tool.fields), additionalProperties: false },
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false, idempotentHint: true },
    };
  });
}
