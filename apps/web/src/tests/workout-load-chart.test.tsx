import { render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";

import { WorkoutLoadChart } from "../components/WorkoutLoadChart";
import i18n from "../i18n";
import { parseLoadTarget, parseWorkoutLoad, segmentsFromCompliance, thresholdsForDate } from "../workoutLoad";
import { MIXED_CYCLING_DSL, MIXED_CYCLING_STEPS } from "./mixedCyclingFixture";

afterEach(async () => {
  await i18n.changeLanguage("ru");
});

it("parses order, duration, repeats, rest and explicit zones from plan targets", () => {
  const segments = parseWorkoutLoad("15m Z2\n5x (8m Z4 / 4m Z1)\n10m Z1", "cycling");
  expect(segments).not.toBeNull();
  expect(segments).toHaveLength(12);
  expect(segments?.slice(0, 3).map(item => [item.durationSec, item.zone, item.recovery])).toEqual([
    [900, 2, false],
    [480, 4, false],
    [240, 1, true],
  ]);
  expect(segments?.[3]).toMatchObject({ durationSec: 480, zone: 4, recovery: false, repeatIndex: 2, repeatCount: 5 });
  expect(segments?.[11]).toMatchObject({ durationSec: 600, zone: 1, recovery: false });
});

it("keeps short intervals and explicit rest distinct", () => {
  const segments = parseWorkoutLoad("10x (20s Z5 / 40s Z1)\n8x (100m CSS-2s / 20s rest)", "running");
  // Distance steps have no duration, so no time-proportional graph is invented.
  expect(segments).toBeNull();

  const timed = parseWorkoutLoad("10x (20s Z5 / 40s Z1)", "running");
  expect(timed).toHaveLength(20);
  expect(timed?.slice(0, 2).map(item => [item.durationSec, item.zone, item.recovery])).toEqual([
    [20, 5, false],
    [40, 1, true],
  ]);
  const rest = parseWorkoutLoad("5x (1m 150W / 30s rest)", "cycling");
  expect(rest?.[1]).toMatchObject({ durationSec: 30, zone: null, recovery: true, targetRaw: "rest" });
});

it("maps percentage targets with available zone bounds and leaves unknown or absolute targets without zones", () => {
  expect(parseLoadTarget("90% FTP")).toMatchObject({ kind: "percent", zone: 4 });
  expect(parseLoadTarget("60% FTP")).toMatchObject({ kind: "percent", zone: 2 });
  expect(parseLoadTarget("103% LTHR")).toMatchObject({ kind: "percent", zone: 5 });
  expect(parseLoadTarget("150m LT2")).toMatchObject({ kind: "unknown", zone: null });
  expect(parseLoadTarget("150-170W")).toMatchObject({ kind: "power", zone: null });
  expect(parseLoadTarget("Pace 4:30/km")).toMatchObject({ kind: "pace", zone: null });

  expect(parseLoadTarget("150-170W", "cycling")).toMatchObject({ kind: "power", zone: null });
  expect(parseLoadTarget("150W", "cycling", { ftp_watts: 250 })).toMatchObject({ kind: "power", zone: 2 });
  expect(parseLoadTarget("160W", "cycling", { ftp_watts: 250, cycling_cp_watts: 200 })).toMatchObject({ kind: "power", zone: 3 });
  expect(parseLoadTarget("250W", "running", { running_cp_watts: 250, ftp_watts: 400 })).toMatchObject({ kind: "power", zone: 4 });
  expect(parseLoadTarget("150 bpm", "cycling", { cycling_threshold_hr_bpm: 160, threshold_hr_bpm: 170 }))
    .toMatchObject({ kind: "hr", zone: 3 });
  expect(parseLoadTarget("150 bpm", "cycling", { max_hr_bpm: 190 })).toMatchObject({ kind: "hr", zone: 3 });
  expect(parseLoadTarget("Pace 4:30/km", "running", { threshold_pace_sec_km: 240 }))
    .toMatchObject({ kind: "pace", zone: 3 });
  expect(parseLoadTarget("Pace 4:30/km", "cycling", { threshold_pace_sec_km: 240 }))
    .toMatchObject({ kind: "pace", zone: null });
  expect(parseLoadTarget("CSS-2s", "swimming", { css_mps: 1 })).toMatchObject({ kind: "css", zone: 4 });
  expect(parseLoadTarget("CSS-2s", "cycling", { css_mps: 1 })).toMatchObject({ kind: "css", zone: null });
  expect(parseLoadTarget("150-170 LT2", "cycling", { max_hr_bpm: 190 })).toMatchObject({ kind: "unknown", zone: null });
  expect(parseLoadTarget("90-95% FTP", "cycling", { ftp_watts: 250 })).toMatchObject({ kind: "unknown", zone: null });
  expect(parseLoadTarget("150-170", "running", { max_hr_bpm: 190 })).toMatchObject({ kind: "unknown", zone: null });
  expect(parseLoadTarget("HR 150-170", "running", { running_threshold_hr_bpm: 170 }))
    .toMatchObject({ kind: "hr", zone: 4 });
  expect(parseLoadTarget("150-170 bpm", "running", { threshold_hr_bpm: 170 }))
    .toMatchObject({ kind: "hr", zone: 4 });
  expect(parseLoadTarget("150W + HR 160", "cycling", { ftp_watts: 250, max_hr_bpm: 190 }))
    .toMatchObject({ kind: "power", zone: 2 });
  expect(thresholdsForDate([
    { metric: "ftp_watts", value: 250, effective_from: "2026-12-01" },
    { metric: "ftp_watts", value: 270, effective_from: "2027-01-10" },
    { metric: "ftp_watts", value: 260, effective_from: "2027-01-01" },
  ], "2027-01-02")).toEqual({ ftp_watts: 260 });

  const segments = parseWorkoutLoad("150m LT2", "cycling");
  expect(segments).toEqual([{
    durationSec: 9000, distanceM: null, zone: null, recovery: false, targetRaw: "LT2",
    targetKind: "unknown", repeatIndex: undefined, repeatCount: undefined,
  }]);
});

it("does not invent a chart when durations or structure are missing", () => {
  expect(parseWorkoutLoad("", "cycling")).toBeNull();
  expect(parseWorkoutLoad("W28 Long 150min LT2", "cycling")).toBeNull();
  expect(parseWorkoutLoad("10m Z2\n5km open", "running")).toBeNull();
  expect(parseWorkoutLoad("15m Z1\n5km open\n10m Z1", "running")).toBeNull();
  expect(segmentsFromCompliance([])).toBeNull();
});

it("keeps homogeneous distance charts and resolves mixed swim time only from existing rules", () => {
  const distances = parseWorkoutLoad("200meters Z1\n400meters Z2", "swimming");
  expect(distances).toHaveLength(2);
  expect(distances?.[0]).toMatchObject({ durationSec: null, distanceM: 200, zone: 1 });
  expect(distances?.[1]).toMatchObject({ durationSec: null, distanceM: 400, zone: 2 });

  const mixed = "200meters Z1\n6x (100meters Z2 / 20s rest)\n200meters Z1";
  expect(parseWorkoutLoad(mixed, "swimming")).toBeNull();
  const resolved = parseWorkoutLoad(mixed, "swimming", { css_mps: 1 });
  expect(resolved).toHaveLength(14);
  expect(resolved?.every(segment => segment.durationSec != null && segment.durationSec > 0)).toBe(true);
  expect(resolved?.[1].durationSec).toBe(116);
  expect(resolved?.[2]).toMatchObject({ durationSec: 20, recovery: true });
  expect(parseWorkoutLoad("5km Pace 4:30/km", "running")).toEqual([{
    durationSec: 1350, distanceM: 5000, zone: null, recovery: false, targetRaw: "Pace 4:30/km",
    targetKind: "pace", repeatIndex: undefined, repeatCount: undefined,
  }]);
});

it("renders time-proportional work and recovery bars with zone labels and distinct patterns", () => {
  render(<WorkoutLoadChart dsl={"15m Z2\n5x (10m Z4 / 5m Z1)"} sport="cycling" />);
  const chart = screen.getByRole("img", { name: /График нагрузки тренировки/ });
  expect(chart).toBeVisible();
  const segments = chart.querySelectorAll<HTMLElement>(".today-load-seg");
  expect(segments).toHaveLength(11);
  expect(segments[0].dataset.role).toBe("work");
  expect(segments[0].dataset.zone).toBe("2");
  expect(segments[0].style.flexGrow).toBe("900");
  expect(segments[1].dataset.zone).toBe("4");
  expect(segments[2].dataset.zone).toBe("1");
  expect(segments[2].dataset.role).toBe("recovery");
  expect(segments[2].style.background).toContain("repeating-linear-gradient");
  expect(segments[0].style.background).not.toContain("repeating-linear-gradient");
  expect(segments[1].style.height).toBe("80%");
  expect(segments[2].style.height).toBe("20%");
  expect(chart.getAttribute("aria-label"))
    .toContain("График нагрузки тренировки: 15 мин Работа Z2, 10 мин Работа Z4, 5 мин Восстановление Z1");
  expect(screen.getByText("Работа")).toBeVisible();
  expect(screen.getAllByText("Восстановление").length).toBeGreaterThan(0);
  expect(screen.getAllByText("Z4").length).toBeGreaterThan(0);
});

it("draws distance by homogeneous distance units without inventing time", () => {
  render(<WorkoutLoadChart dsl={"200meters Z1\n400meters Z2"} sport="swimming" />);
  const chart = screen.getByRole("img", { name: /200 м Работа Z1, 400 м Работа Z2/ });
  const segments = chart.querySelectorAll<HTMLElement>(".today-load-seg");
  expect(segments).toHaveLength(2);
  expect(segments[0].style.flexGrow).toBe("200");
  expect(segments[1].style.flexGrow).toBe("400");
  expect(segments[0].dataset.zone).toBe("1");
});

it("shows unknown zones neutrally instead of assigning a made-up zone", async () => {
  render(<WorkoutLoadChart dsl={"150m LT2"} sport="cycling" />);
  const chart = screen.getByRole("img", { name: /150 мин Работа LT2 без зоны/ });
  expect(chart).toBeVisible();
  const segment = chart.querySelector<HTMLElement>(".today-load-seg");
  expect(segment?.dataset.zone).toBe("");
  expect(segment?.dataset.role).toBe("work");
  expect(segment?.style.background).toContain("repeating-linear-gradient");
  expect(chart.querySelectorAll(".today-load-seg[data-zone='2']")).toHaveLength(0);
  expect(chart.querySelector("span[style*='Z2']")).toBeNull();

  await i18n.changeLanguage("en");
  render(<WorkoutLoadChart dsl={"30s LT2"} sport="cycling" />);
  expect(screen.getByRole("img", { name: /30 s Work LT2 no zone/ })).toBeVisible();
});

it("uses sport thresholds and keeps units apart in the rendered chart", () => {
  render(<WorkoutLoadChart dsl={"10m 150W\n5x (4m 100% FTP / 2m Z1)"} sport="cycling"
    thresholds={{ ftp_watts: 250 }} />);
  const chart = screen.getByRole("img", { name: /График нагрузки тренировки/ });
  const segments = chart.querySelectorAll<HTMLElement>(".today-load-seg");
  expect(segments[0].dataset.zone).toBe("2");
  expect(segments[1].dataset.zone).toBe("4");
  expect(segments[2].dataset.zone).toBe("1");
  expect(segments[2].dataset.role).toBe("recovery");
});

it("uses compliance durations and status hooks when a completed workout is matched", () => {
  render(<WorkoutLoadChart dsl={"3x (5m Z4 / 2m Z1)"} sport="running" complianceSteps={[
    { index: 0, duration_sec: 300, measured_sec: 300, in_target_sec: 280, in_target_pct: 93.3, step_score_pct: 93.3, mean_value: 260, zone: 4, is_work: true, status: "hit" },
    { index: 1, duration_sec: 120, measured_sec: 120, in_target_sec: 110, in_target_pct: 91.7, step_score_pct: 91.7, mean_value: 150, zone: 1, is_work: false, status: "partial" },
  ]} />);
  const chart = screen.getByRole("img");
  const segments = chart.querySelectorAll<HTMLElement>(".today-load-seg");
  expect(segments).toHaveLength(2);
  expect(segments[0].dataset.stepStatus).toBe("hit");
  expect(segments[1].dataset.stepStatus).toBe("partial");
  expect(segments[0].style.flexGrow).toBe("300");
  expect(segments[1].dataset.role).toBe("recovery");
});

it("keeps explicit Z2 aerobic work and readable watt targets in a completed mixed cycling workout", () => {
  const { rerender } = render(<WorkoutLoadChart
    dsl={MIXED_CYCLING_DSL}
    sport="cycling"
    complianceSteps={MIXED_CYCLING_STEPS}
  />);
  const chart = screen.getByRole("img", { name: /График нагрузки тренировки/ });
  const segments = chart.querySelectorAll<HTMLElement>(".today-load-seg");
  expect(segments).toHaveLength(14);
  expect(chart.querySelectorAll(".today-load-seg[data-role='recovery']")).toHaveLength(5);
  expect(chart.querySelectorAll(".today-load-seg[data-role='work']")).toHaveLength(9);
  expect(chart.querySelectorAll(".today-load-seg[data-zone='2'][data-role='work']")).toHaveLength(2);
  expect(chart.querySelectorAll(".today-load-seg[data-zone='1'][data-role='work']")).toHaveLength(2);
  expect(chart.querySelectorAll(".today-load-seg[data-role='recovery'][data-zone='2']")).toHaveLength(0);

  const powerSegments = Array.from(chart.querySelectorAll<HTMLElement>(".today-load-seg[data-power]"));
  expect(powerSegments.every(segment => segment.dataset.zone === "")).toBe(true);
  const workPower = chart.querySelector<HTMLElement>(".today-load-seg[data-role='work'][data-power='215']");
  const recoveryPower = chart.querySelector<HTMLElement>(".today-load-seg[data-role='recovery'][data-power='130']");
  const rangePower = chart.querySelector<HTMLElement>(".today-load-seg[data-role='work'][data-power='215']");
  expect(workPower).not.toBeNull();
  expect(recoveryPower).not.toBeNull();
  expect(rangePower).not.toBeNull();
  expect(workPower!.style.height).not.toBe(recoveryPower!.style.height);

  const ariaLabel = chart.getAttribute("aria-label") ?? "";
  expect(ariaLabel).toContain("91 мин Работа Z2");
  expect(ariaLabel).toContain("10 мин Работа Z2");
  expect(ariaLabel).toContain("30 с Работа 215 Вт");
  expect(ariaLabel).toContain("10 мин Работа 210–220 Вт");
  expect(ariaLabel).not.toContain("91 мин Восстановление");
  expect(chart).toHaveTextContent("3× 30 с · 215 Вт");
  expect(chart).toHaveTextContent("3× 1 мин · 130 Вт");
  expect(chart).toHaveTextContent("2× 10 мин · 210–220 Вт");
  expect(chart).toHaveTextContent("2× 7 мин · 140–145 Вт");
  expect(chart).toHaveTextContent("91 мин · Z2");
  expect(chart).not.toHaveTextContent("215 Вт · Z");
  expect(chart.querySelectorAll(".today-load-seg[data-role='recovery'][data-zone='2']")).toHaveLength(0);

  rerender(<WorkoutLoadChart
    dsl={MIXED_CYCLING_DSL}
    sport="cycling"
    complianceSteps={MIXED_CYCLING_STEPS}
    thresholds={{ cycling_cp_watts: 240 }}
  />);
  const withThreshold = screen.getByRole("img", { name: /График нагрузки тренировки/ });
  expect(withThreshold.querySelectorAll(".today-load-seg[data-zone='3']")).toHaveLength(5);
  expect(withThreshold.querySelector(".today-load-seg[data-power='215']")?.getAttribute("data-zone")).toBe("3");
  expect(withThreshold.querySelector(".today-load-seg[data-power='142.5']")?.getAttribute("data-zone")).toBe("2");
  expect(withThreshold).toHaveTextContent("30 с · 215 Вт · Z3");
  expect(withThreshold).toHaveTextContent("10 мин · 210–220 Вт · Z3");
});
