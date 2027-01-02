import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { saveSessionToken } from "../authSession";
import { isoDayOffset, todayIso } from "../format";
import i18n from "../i18n";
import { TodayWindowPage } from "../pages/TodayWindowPage";
import { thresholdsForDate } from "../workoutLoad";
import { MIXED_CYCLING_COMPLIANCE, MIXED_CYCLING_DSL } from "./mixedCyclingFixture";

const today = todayIso();

function weekBody(session: Record<string, unknown>, compliance?: unknown) {
  const mondayOffset = -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7);
  const monday = isoDayOffset(today, mondayOffset);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = isoDayOffset(monday, index);
    const planned = date === today
      ? [{ ...session, duration_sec: session.duration_sec ?? 7200, status: "planned", choice: { mode: "auto", revision: null, sport: session.sport } }]
      : [];
    return {
      date,
      actual: date === today && compliance
        ? [{ id: "synthetic-activity", name: session.name, sport: "bike", time: "09:10", duration_sec: 8940, distance_m: 42000 }]
        : [],
      planned,
      matches: date === today && compliance
        ? [{ workout_id: session.id, activity_id: "synthetic-activity", compliance }]
        : [],
    };
  });
  return {
    owner: "local-user",
    role: "owner",
    plan: {
      id: "p",
      name: "План на выносливость",
      start: isoDayOffset(today, -14),
      end: isoDayOffset(today, 28),
      goal: "endurance",
    },
    blocks: [],
    days,
  };
}

function mockToday(thresholdsPayload: unknown, session: Record<string, unknown>, compliance?: unknown) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const path = String(url);
    if (path.includes("/thresholds")) return Response.json(thresholdsPayload);
    if (path.includes("/calendar/sessions")) return Response.json([session]);
    if (path.includes("/calendar/week")) return Response.json(weekBody(session, compliance));
    if (path.includes("/methodology")) return Response.json({ templates: [], science: [] });
    if (path.endsWith("/plans")) return Response.json({ plans: [] });
    if (path.includes("/activities")) return Response.json({ items: [] });
    if (path.includes("/integrations/")) return Response.json({});
    return Response.json({
      date: today,
      checkin: null,
      metrics: {},
      baselines: {},
      verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 3 },
      load: { day: { planned_seconds: null, actual_seconds: null }, week: {} },
    });
  }));
}

const easySession = {
  id: "easy", sport: "running", owner: "local-user", plan_id: "p",
  name: "Easy run", dsl: "45m Z2", version: "v1", duration_sec: 2700,
};

const mixedSession = {
  id: "mixed-thresholds", sport: "cycling", owner: "local-user", plan_id: "p",
  name: "Thresholds ride", dsl: MIXED_CYCLING_DSL, version: "v1", duration_sec: 9000,
};

describe("threshold contract resilience", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    localStorage.clear();
    sessionStorage.clear();
    saveSessionToken("local-token", "local-user");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("resolves valid date-only and ISO date-time rows while skipping broken records", () => {
    const past = isoDayOffset(today, -30);
    const future = isoDayOffset(today, 30);
    const rows = [
      null,
      undefined,
      5,
      "x",
      [],
      {},
      { metric: 7, value: 250, effective_from: `${past}T00:00:00Z` },
      { metric: "cycling_cp_watts", value: "240", effective_from: past },
      { metric: "cycling_cp_watts", value: 240, effective_from: null },
      { metric: "cycling_cp_watts", value: 240, effective_from: "2026-02-30" },
      { metric: "cycling_cp_watts", value: 240, effective_from: `${past}T25:00:00Z` },
      { metric: "cycling_cp_watts", value: 240, effective_from: `${past}T00:00:00Z` },
      { metric: "cycling_cp_watts", value: 999, effective_from: `${future}T00:00:00Z` },
      { metric: "ftp_watts", value: 250, effective_from: isoDayOffset(today, -40) },
      { metric: "ftp_watts", value: "280", effective_from: isoDayOffset(today, -5) },
      { metric: "threshold_hr_bpm", value: 170, effective_from: `${isoDayOffset(today, -10)}T12:30:00+03:00` },
      { metric: "running_cp_watts", value: 0, effective_from: isoDayOffset(today, -10) },
      { metric: "css_mps", value: Number.NaN, effective_from: isoDayOffset(today, -10) },
      { metric: "weight_kg", value: 72, effective_from: "не дата" },
    ];
    expect(() => thresholdsForDate(rows, today)).not.toThrow();
    expect(thresholdsForDate(rows, today)).toEqual({
      cycling_cp_watts: 240,
      ftp_watts: 250,
      threshold_hr_bpm: 170,
    });
    expect(thresholdsForDate(rows, isoDayOffset(today, -41))).toEqual({});
  });

  it.each([
    null,
    undefined,
    {},
    "ftp",
    7,
    { thresholds: { ftp_watts: 250 } },
    { thresholds: "ftp" },
    { thresholds: null },
  ])("returns empty thresholds for malformed top-level payload %j", (payload) => {
    const rows = (payload as { thresholds?: unknown } | null | undefined)?.thresholds;
    expect(() => thresholdsForDate(rows, today)).not.toThrow();
    expect(thresholdsForDate(rows, today)).toEqual({});
  });

  it("keeps an ordinary Today plan and chart when /thresholds has only broken rows", async () => {
    mockToday({
      thresholds: [
        null,
        undefined,
        5,
        "x",
        { metric: "ftp_watts", value: 250, effective_from: null },
        { metric: "ftp_watts", value: "250", effective_from: isoDayOffset(today, -1) },
        { metric: 7, value: 250, effective_from: isoDayOffset(today, -1) },
        { value: 250, effective_from: isoDayOffset(today, -1) },
        { metric: "ftp_watts", value: 250, effective_from: "не дата" },
      ],
    }, easySession);
    render(<TodayWindowPage hasSession />);
    expect(await screen.findByText("Easy run")).toBeVisible();
    expect(document.querySelector("[role=alert]")).toBeNull();
    expect(document.querySelectorAll(".today-session-item")).toHaveLength(1);
    const chart = screen.getByRole("img", { name: /График нагрузки тренировки/ });
    expect(chart).toHaveTextContent("45 мин · Z2");
    expect(screen.getByText(/Роль в неделе/)).toBeInTheDocument();
  });

  it("keeps an explicit-Z2 and watt chart with valid thresholds mixed with broken rows", async () => {
    const past = isoDayOffset(today, -30);
    const future = isoDayOffset(today, 30);
    mockToday({
      thresholds: [
        null,
        { metric: "cycling_cp_watts", value: "240", effective_from: past },
        { metric: "cycling_cp_watts", value: 240, effective_from: null },
        { metric: "cycling_cp_watts", value: 240, effective_from: `${past}T00:00:00Z` },
        { metric: "cycling_cp_watts", value: 999, effective_from: `${future}T00:00:00Z` },
        { metric: "ftp_watts", value: 250, effective_from: isoDayOffset(today, -40) },
        { metric: "running_cp_watts", value: 250, effective_from: "not-a-date" },
      ],
    }, mixedSession);
    render(<TodayWindowPage hasSession />);
    expect(await screen.findByText("Thresholds ride")).toBeVisible();
    expect(document.querySelector("[role=alert]")).toBeNull();
    const chart = screen.getByRole("img", { name: /График нагрузки тренировки/ });
    expect(chart.querySelectorAll(".today-load-seg[data-zone='2'][data-role='work']")).toHaveLength(2);
    expect(chart.querySelector<HTMLElement>(".today-load-seg[data-power='215']")?.dataset.zone).toBe("3");
    expect(chart).toHaveTextContent("30 с · 215 Вт · Z3");
    expect(chart).toHaveTextContent("10 мин · 210–220 Вт · Z3");
    expect(chart).toHaveTextContent("91 мин · Z2");
  });

  it("keeps the completed mixed cycling chart and plan commentary with mixed threshold rows", async () => {
    const past = isoDayOffset(today, -30);
    mockToday({
      thresholds: [
        null,
        { metric: "cycling_cp_watts", value: 240, effective_from: `${past}T00:00:00Z` },
        { metric: "cycling_cp_watts", value: "broken", effective_from: isoDayOffset(today, -1) },
        { metric: "cycling_cp_watts", value: 999, effective_from: "2099-01-01T00:00:00Z" },
      ],
    }, mixedSession, MIXED_CYCLING_COMPLIANCE);
    render(<TodayWindowPage hasSession />);
    const name = await screen.findByText("Thresholds ride");
    expect(name).toBeVisible();
    expect(document.querySelector("[role=alert]")).toBeNull();
    const chart = screen.getByRole("img", { name: /График нагрузки тренировки/ });
    expect(chart.querySelectorAll(".today-load-seg")).toHaveLength(14);
    expect(chart).toHaveTextContent("91 мин · Z2");
    expect(chart).toHaveTextContent("30 с · 215 Вт · Z3");
    fireEvent.click(name.closest("summary")!);
    expect(await screen.findByText(/Сумма шагов задания — 149 минут 30 секунд — на 30 секунд меньше плановой длительности/)).toBeVisible();
  });
});
