import { describe, expect, it } from "vitest";

import en from "../locales/en.json";
import ru from "../locales/ru.json";

function flatten(value: Record<string, unknown>, prefix = ""): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (child !== null && typeof child === "object") {
      Object.assign(result, flatten(child as Record<string, unknown>, path));
    } else {
      result[path] = String(child);
    }
  }
  return result;
}

describe("locales parity", () => {
  const russian = flatten(ru);
  const english = flatten(en);

  it("has exactly the same key set in ru and en", () => {
    expect(Object.keys(russian).sort()).toEqual(Object.keys(english).sort());
  });

  it("translates every activity sport returned by ingestion in both languages", () => {
    for (const code of [
      "run", "bike", "swim", "t1", "t2", "transition", "multisport", "other", "unknown",
      "nordic_ski", "roller_ski", "ski_erg", "alpine_ski", "backcountry_ski", "snowboard",
      "hockey", "rowing", "crossfit",
    ]) {
      expect(russian[`sport.${code}`]).toBeTruthy();
      expect(english[`sport.${code}`]).toBeTruthy();
    }
    expect(russian["sport.run"]).toBe(russian["sport.running"]);
    expect(english["sport.run"]).toBe(english["sport.running"]);
  });

  it("translates the main HTTP error codes in both languages", () => {
    for (const code of ["401", "403", "404", "422", "429", "503", "default"]) {
      expect(russian[`errors.${code}`], `ru errors.${code}`).toBeTruthy();
      expect(english[`errors.${code}`], `en errors.${code}`).toBeTruthy();
    }
  });

  it("has a non-empty string for every key", () => {
    const emptyRu = Object.entries(russian)
      .filter(([, value]) => value.trim().length === 0)
      .map(([key]) => key);
    const emptyEn = Object.entries(english)
      .filter(([, value]) => value.trim().length === 0)
      .map(([key]) => key);
    expect(emptyRu).toEqual([]);
    expect(emptyEn).toEqual([]);
  });
});
