import { fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";

import i18n from "../../i18n";
import { labSlugs, type LabSlug } from "./catalog";
import { calculate, calculators } from "./calculate";
import { LabCalculator } from "./index";

const examples: Record<LabSlug, number[]> = {
  "pace-converter": [300, 482.8032, 12, 12 / 1.609344],
  "race-predictor": [3130, 313],
  "negative-split": [1530, 1470, 306, 294],
  "track-laps": [12, 200, 120],
  "running-distance": [9, 9 / 1.609344],
  "interval-training": [96, 2400, 576, 1026],
  "cycling-vam": [900, 15],
  "bike-gearing": [2.5, 5.25, 28.35],
  "climb-gradient": [6, Math.atan(0.06) * 180 / Math.PI],
  "cycling-work": [1080, 300],
  "average-speed": [30, 24, 1800],
  "ftp-percentage": [200, 50],
  "pool-lengths": [60, 30, 0],
  "swim-css": [105, 52.5],
  "swim-send-off": [105, 15, 1080, 1185],
  "swim-pace": [110, 55, 27.5],
  "finish-time": [5400, 1],
  "cutoff-pace": [3600, 360, 10],
  "transition-time": [480, 180],
  "relay-time": [1560, 3000, 4560],
};

it("computes the worked example of every tool", () => {
  expect(Object.keys(examples).sort()).toEqual([...labSlugs].sort());
  for (const slug of labSlugs) {
    const result = calculate(slug, calculators[slug].fields.map(field => field.initial));
    expect(result, slug).toEqual(examples[slug].map(n => expect.closeTo(n, 5)));
  }
});

it("rejects incomplete, invalid and inconsistent entries", () => {
  for (const slug of labSlugs) {
    const values = calculators[slug].fields.map(field => field.initial);
    for (let i = 0; i < values.length; i++) {
      for (const value of ["", "-1", "1e10", "3:60", "NaN"]) {
        expect(calculate(slug, values.map((v, j) => i === j ? value : v)), slug).toBeNull();
      }
    }
  }
  expect(calculate("finish-time", ["24:00", "1:00:00"])).toBeNull();
  expect(calculate("negative-split", ["10", "30:00", "30:00"])).toBeNull();
  expect(calculate("swim-css", ["6:00", "3:10"])).toBeNull();
  expect(calculate("swim-send-off", ["10", "100", "2:00", "1:55"])).toBeNull();
  expect(calculate("pool-lengths", ["1550", "25.5"])).toBeNull();
  expect(calculate("average-speed", ["40", "1:30:00", "1:00:00"])).toBeNull();
  expect(calculate("transition-time", ["1:00:00", "55:00", "5:00"])).toBeNull();
});

it("handles partial laps, decimal commas, single reps and midnight", () => {
  expect(calculate("pool-lengths", ["1510", "25"])).toEqual([60, 30, 10]);
  expect(calculate("running-distance", ["45:00", "5:00"])?.[0]).toBe(9);
  expect(calculate("interval-training", ["1", "400", "4:00", "0:00"])).toEqual([96, 400, 96, 96]);
  expect(calculate("finish-time", ["22:30", "1:30:00"])).toEqual([0, 1]);
  expect(calculate("pace-converter", ["7,5", "2"])?.[0]).toBe(480);
});

it("includes translated examples in static HTML and recalculates on edit", async () => {
  for (const language of ["ru", "en"]) {
    await i18n.changeLanguage(language);
    for (const slug of labSlugs) {
      const html = renderToStaticMarkup(<LabCalculator slug={slug} />);
      expect(html).not.toContain("lab.");
      expect(html).toContain("<dd");
      expect(html).toContain(i18n.t("lab.example"));
    }
    const view = render(<LabCalculator slug="cycling-work" />);
    fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "100" } });
    expect(screen.getByRole("status")).toHaveTextContent("540");
    fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "" } });
    expect(screen.getByRole("status")).not.toHaveTextContent("540");
    view.unmount();
  }
});
