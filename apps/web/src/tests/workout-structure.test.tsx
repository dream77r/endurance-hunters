import { render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import {
  WorkoutStructureStages,
  WorkoutStructureSummary,
  flattenWorkoutStages,
  parseWorkoutStructure,
} from "../components/WorkoutStructure";
import i18n from "../i18n";

afterEach(async () => {
  await i18n.changeLanguage("ru");
});

it("parses order, durations, targets, repeats and rest from the plan DSL", () => {
  const structure = parseWorkoutStructure("10m Z2\n5x (5m Z4 / 3m Z1)\n10m Z1", "cycling");
  expect(structure.complete).toBe(true);
  expect(structure.stages).toHaveLength(3);
  expect(structure.stages[0]).toMatchObject({ durationSec: 600, role: "work" });
  expect(structure.stages[1]).toMatchObject({ kind: "repeat", repeat: 5 });
  expect(structure.stages[1].children).toHaveLength(2);
  expect(structure.stages[1].children?.[0]).toMatchObject({
    durationSec: 300, role: "work", target: { raw: "Z4", zone: 4 },
  });
  expect(structure.stages[1].children?.[1]).toMatchObject({
    durationSec: 180, role: "recovery", target: { raw: "Z1", zone: 1 },
  });
  expect(structure.stages[2]).toMatchObject({ durationSec: 600, target: { raw: "Z1" } });
  expect(flattenWorkoutStages(structure.stages)).toHaveLength(12);
});

it("keeps short intervals and explicit recovery steps intact", () => {
  const short = parseWorkoutStructure("10x (20s Z5 / 40s Z1)", "running");
  expect(short.complete).toBe(true);
  const [repeat] = short.stages;
  expect(repeat.repeat).toBe(10);
  expect(repeat.children?.map(child => [child.durationSec, child.role, child.target?.raw])).toEqual([
    [20, "work", "Z5"],
    [40, "recovery", "Z1"],
  ]);
  expect(flattenWorkoutStages(short.stages)).toHaveLength(20);

  const swim = parseWorkoutStructure("8x (100m CSS-2s / 20s rest)", "swimming");
  expect(swim.complete).toBe(true);
  const swimRepeat = swim.stages[0];
  expect(swimRepeat.children?.[0]).toMatchObject({
    distanceM: 100, durationSec: null, role: "work", target: { raw: "CSS-2s" },
  });
  expect(swimRepeat.children?.[1]).toMatchObject({
    durationSec: 20, role: "recovery", target: { kind: "rest" },
  });
});

it("does not infer zones or durations from an unknown label or workout name", () => {
  const labelled = parseWorkoutStructure("150m LT2", "cycling");
  expect(labelled.complete).toBe(true);
  const target = labelled.stages[0].target;
  expect(target).toMatchObject({ raw: "LT2", kind: "unknown", zone: null, level: null });
  expect(labelled.stages[0]).toMatchObject({ durationSec: 9000, distanceM: null });
  const fromName = parseWorkoutStructure("W28 Long 150min LT2", "cycling");
  expect(fromName.stages).toEqual([]);
  expect(fromName.unparsed).toEqual(["W28 Long 150min LT2"]);
  expect(fromName.complete).toBe(false);
});

it("marks incomplete plan text without inventing missing stages or targets", () => {
  expect(parseWorkoutStructure("", "running")).toMatchObject({ stages: [], complete: false });
  const partial = parseWorkoutStructure("30m Z2\nnot a step", "running");
  expect(partial.complete).toBe(false);
  expect(partial.stages).toHaveLength(1);
  expect(partial.unparsed).toEqual(["not a step"]);
  const missingTarget = parseWorkoutStructure("30m", "running");
  expect(missingTarget.complete).toBe(false);
  expect(missingTarget.hasMissingTarget).toBe(true);
  expect(missingTarget.stages[0].target).toBeNull();
});

it("renders a labelled summary and scale with work/recovery and original targets", async () => {
  const structure = parseWorkoutStructure("10m Z2\n5x (5m Z4 / 3m Z1)\n10m Z1", "cycling");
  render(<><WorkoutStructureSummary structure={structure} /><WorkoutStructureStages structure={structure} /></>);
  expect(screen.getByText("План тренировки")).toBeVisible();
  expect(screen.getByRole("list", { name: "Порядок этапов плана" })).toBeVisible();
  expect(screen.getByRole("list", { name: "Все этапы плана" })).toBeVisible();
  expect(screen.getByText(/5 × \(5 мин Z4/)).toBeVisible();
  expect(screen.getAllByText(/Работа/).length).toBeGreaterThan(0);
  expect(screen.getAllByText(/Восстановление/).length).toBeGreaterThan(0);
  expect(screen.getByText(/Ширина — длительность, высота — зона из плана/)).toBeVisible();
  expect(screen.getAllByText("Z4").length).toBeGreaterThan(0);
  expect(document.querySelectorAll(".today-structure-seg")).toHaveLength(12);
  for (const row of screen.getAllByRole("listitem")) {
    expect(row.textContent?.trim()).toBeTruthy();
  }

  await i18n.changeLanguage("en");
  render(<WorkoutStructureSummary structure={structure} />);
  expect(screen.getAllByText("Workout plan").length).toBeGreaterThan(0);
  expect(screen.getAllByText(/Width is duration/).length).toBeGreaterThan(0);
});

it("keeps an unknown target neutral in the chart instead of painting it as a zone", () => {
  const structure = parseWorkoutStructure("150m LT2", "cycling");
  render(<WorkoutStructureSummary structure={structure} />);
  expect(screen.getByText(/2 ч 30 мин/)).toBeVisible();
  expect(screen.getByText(/LT2/)).toBeVisible();
  expect(screen.getByText(/Цель из плана/)).toBeVisible();
  const segment = document.querySelector(".today-structure-seg");
  expect(segment?.getAttribute("data-level")).toBe("");
  expect(screen.queryByText("Z2")).toBeNull();
});
