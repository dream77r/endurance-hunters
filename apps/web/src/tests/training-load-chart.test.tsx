import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import "../i18n";
import { TrainingLoadChart } from "../components/TrainingLoadChart";

const SHORT_SAMPLE = [
  { date: "2026-11-21", minutes: 60, ctl: 30, atl: 40, tsb: -5 },
  { date: "2026-11-28", minutes: 95, ctl: 34, atl: 62, tsb: -28 },
  { date: "2026-12-05", minutes: 0, ctl: 35, atl: 31, tsb: 4 },
  { date: "2026-12-12", minutes: 45, ctl: 38, atl: 50, tsb: -12 },
];

it("shows honest warmup status under 42 days and keeps polylines accurate", () => {
  render(
    <TrainingLoadChart
      volume={SHORT_SAMPLE}
      emptyLabel="нет данных"
      formatDate={(iso) => iso ?? "—"}
    />,
  );

  expect(screen.getByText("50 мин/д")).toBeVisible();
  expect(screen.getByText("38 мин/д")).toBeVisible();
  expect(screen.getByText("−12 мин")).toBeVisible();
  expect(screen.getByText("История 4/42 дн.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Загрузить историю" })).toHaveAttribute(
    "href",
    "/settings#device-files",
  );
  expect(document.querySelectorAll('[data-chart="ctl-atl-tsb"] polyline')).toHaveLength(3);
  expect(document.querySelectorAll("[data-strip-day]")).toHaveLength(4);
});

it("keeps missing values as empty label instead of zero", () => {
  render(
    <TrainingLoadChart
      volume={[
        { date: "2026-12-01", minutes: null, ctl: 0, atl: 1, tsb: null },
        { date: "2026-12-02", minutes: null, ctl: 1, atl: 2, tsb: null },
      ]}
      emptyLabel="нет данных"
      formatDate={(iso) => iso ?? "—"}
    />,
  );

  expect(screen.getByText("2 мин/д")).toBeVisible();
  expect(screen.getByText("1 мин/д")).toBeVisible();
  expect(screen.getByText("нет данных")).toBeVisible();
  expect(document.querySelectorAll('[data-chart="ctl-atl-tsb"] polyline')).toHaveLength(2);
});

it("switches ranges (2 wk / 1 mo / 3 mo) while keeping 42-day ratio accurate", () => {
  const days = Array.from({ length: 84 }, (_, i) => {
    const d = new Date(Date.UTC(2026, 8, 29 + i));
    const ctl = 50;
    const atl = i === 83 ? 55 : i >= 60 && i <= 65 ? 80 : 50;
    return {
      date: d.toISOString().slice(0, 10),
      minutes: i % 2 === 0 ? 70 : 30,
      ctl,
      atl,
      tsb: ctl - atl,
    };
  });

  render(
    <TrainingLoadChart
      volume={days}
      emptyLabel="нет данных"
      formatDate={(iso) => iso ?? "—"}
    />,
  );

  // Default 1 mo (30 days)
  expect(document.querySelectorAll("[data-strip-day]")).toHaveLength(30);
  expect(screen.getByText(/Оптимально · 1,1×/)).toBeVisible();
  expect(screen.queryByRole("link", { name: "Загрузить историю" })).toBeNull();
  expect(document.querySelector("[data-corridor]")).not.toBeNull();

  // Zoom in to 2 wk (14 days) — ratio stays 1,1× from full 84-day history
  fireEvent.click(screen.getByRole("tab", { name: "2 нед." }));
  expect(document.querySelectorAll("[data-strip-day]")).toHaveLength(14);
  expect(screen.getByText(/Оптимально · 1,1×/)).toBeVisible();

  // Zoom out to 3 mo (84 days) — shows overload strip days around day 60..65
  fireEvent.click(screen.getByRole("tab", { name: "3 мес." }));
  expect(document.querySelectorAll("[data-strip-day]")).toHaveLength(84);
  expect(document.querySelectorAll('[data-strip-day][data-zone="overload"]').length).toBe(6);

  // Inspecting a day on the strip updates the KPI readout
  const overloadCell = document.querySelector('[data-strip-day][data-zone="overload"]')!;
  fireEvent.click(overloadCell);
  expect(screen.getByText("80 мин/д")).toBeVisible();
  expect(screen.getByRole("button", { name: "К последнему" })).toBeVisible();
});
