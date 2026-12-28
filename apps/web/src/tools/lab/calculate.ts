import { positive, seconds } from "../race";
import type { LabSlug } from "./catalog";
import { calculators, fieldFor, type Field } from "./engine";
export { calculators, fieldFor, type Format } from "./engine";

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
