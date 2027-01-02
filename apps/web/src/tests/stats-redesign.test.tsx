import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../i18n";
import i18n from "../i18n";
import type { Activity, PeriodRecoverySummary } from "../api";
import { PeriodStatsView } from "../components/PeriodStatsView";

function activity(overrides: Partial<Activity> & { id: string }): Activity {
  return {
    owner_id: "synthetic",
    sport: "running",
    name: "Session",
    start_at: "2026-12-29T07:00:00Z",
    duration_sec: 3600,
    distance_m: 10000,
    tags: [],
    rpe: 6,
    interval_rpe: null,
    auto_share_blocked: false,
    auto_share_reason: null,
    exclude_from_analytics: false,
    analytics_threshold_date: null,
    has_relative_stream: false,
    merged_into_id: null,
    merged_activity_ids: [],
    created_at: "2026-12-29T09:00:00Z",
    ...overrides,
  } as Activity;
}

const ACTIVITIES: Activity[] = [
  activity({ id: "a1", sport: "cycling", name: "Темповая велотренировка", start_at: "2026-12-29T07:00:00Z", duration_sec: 6420, distance_m: 46800 }),
  activity({ id: "a2", sport: "running", name: "Ровный бег", start_at: "2026-12-30T07:00:00Z", duration_sec: 4500, distance_m: 12400 }),
  activity({ id: "a3", sport: "cycling", name: "Интервалы на велосипеде", start_at: "2026-12-31T07:00:00Z", duration_sec: 4140, distance_m: 29600 }),
  activity({ id: "a4", sport: "swimming", name: "Техника плавания", start_at: "2027-01-01T07:00:00Z", duration_sec: 3600, distance_m: 2500 }),
];

const RECOVERY: PeriodRecoverySummary = {
  start: "2026-12-28",
  end: "2027-01-03",
  days_total: 7,
  sleep_minutes_avg: 408.2,
  sleep_minutes_median: 396,
  sleep_minutes_min: 334,
  sleep_minutes_max: 500,
  sleep_days: 5,
  hrv_ms_avg: 50.4,
  hrv_ms_median: 50,
  hrv_ms_min: 45,
  hrv_ms_max: 56,
  hrv_metric: "hrv_rmssd_ms",
  hrv_days: 5,
  resting_hr_avg: 47.4,
  resting_hr_median: 47,
  resting_hr_min: 45,
  resting_hr_max: 51,
  resting_hr_days: 5,
  stress_avg: 24.2,
  stress_median: 24,
  stress_min: 20,
  stress_max: 30,
  stress_days: 5,
  sleep_score_avg: 84,
  sleep_score_days: 5,
  body_battery_avg: 79,
  body_battery_days: 5,
  planned_duration_sec: 29460,
  planned_distance_m: 129000,
  planned_sessions: 6,
  completed_planned_sessions: 4,
  days: [
    { date: "2026-12-28", sleep_minutes: 334, hrv_ms: 45, resting_hr: 51, stress: 30 },
    { date: "2026-12-29", sleep_minutes: 431, hrv_ms: 49, resting_hr: 48, stress: 20 },
    { date: "2026-12-30", sleep_minutes: 396, hrv_ms: 56, resting_hr: 45, stress: 22 },
    { date: "2026-12-31", sleep_minutes: 500, hrv_ms: 52, resting_hr: 47, stress: 25 },
    { date: "2027-01-01", sleep_minutes: 380, hrv_ms: 50, resting_hr: 46, stress: 24 },
    { date: "2027-01-02", sleep_minutes: null, hrv_ms: null, resting_hr: null, stress: null },
    { date: "2027-01-03", sleep_minutes: null, hrv_ms: null, resting_hr: null, stress: null },
  ],
};

const WEEK = {
  owner: "synthetic",
  role: "owner",
  plan: null,
  blocks: [],
  days: [
    ["2026-12-28", null],
    ["2026-12-29", { id: "p2", sport: "cycling", name: "Темповая велотренировка", duration_sec: 6600 }],
    ["2026-12-30", { id: "p3", sport: "running", name: "Ровный бег", duration_sec: 4500 }],
    ["2026-12-31", { id: "p4", sport: "cycling", name: "Интервалы на велосипеде", duration_sec: 3900 }],
    ["2027-01-01", { id: "p5", sport: "swimming", name: "Техника плавания", duration_sec: 3600 }],
    ["2027-01-02", { id: "p6", sport: "running", name: "Длительный бег", duration_sec: 7200 }],
    ["2027-01-03", { id: "p7", sport: "cycling", name: "Лёгкое вращение", duration_sec: 3660 }],
  ].map(([date, planned]) => ({
    date,
    actual: [],
    planned: planned ? [{ ...(planned as object), dsl: "30m Z2", status: "planned", version: "v1" }] : [],
    matches: [],
  })),
};

function mockFetch() {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/state-window/summary")) return Response.json(RECOVERY);
    if (url.includes("/calendar/week")) return Response.json(WEEK);
    if (url.includes("/performance")) {
      return Response.json({
        average_hr_bpm: 139,
        samples: 125,
        heart_rate_series: [
          { t: 0, bpm: 100 },
          { t: 1800, bpm: 145 },
          { t: 3600, bpm: 138 },
          { t: 6420, bpm: 132 },
        ],
      });
    }
    return Response.json({});
  });
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("stats A/B/C redesign", () => {
  it("shows plan vs fact, selectable days, real session HR and workout list without invented data", async () => {
    const fetchMock = mockFetch();
    vi.stubGlobal("fetch", fetchMock);
    render(
      <PeriodStatsView
        activities={ACTIVITIES}
        volume={[]}
        today="2027-01-01"
        locale="ru"
        hasSession
      />,
    );

    // 4 workouts, 5 h 11 min, distance, sport split and key workout come from rows.
    expect(screen.getByText("5 ч 11 мин")).toBeVisible();
    expect(screen.getByText("91,3 км")).toBeVisible();
    expect(screen.getAllByText("Темповая велотренировка").length).toBeGreaterThan(0);
    expect(await screen.findByText("139 уд/мин")).toBeVisible();
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/performance"))).toBe(true));
    expect(screen.getByRole("img", { name: "Пульс · уд/мин" })).toBeInTheDocument();

    // Plan and fact detail of the selected day are shown from calendar week + activities.
    expect(await screen.findByText("План 1:50 · Факт 1:47")).toBeVisible();
    // Switching day updates the review; rest/future day stays an honest placeholder.
    fireEvent.click(screen.getByRole("button", { name: /сб:.*Длительный бег/i }));
    expect(screen.getAllByText(/План 2:00 · Впереди/).length).toBeGreaterThan(0);
    expect(screen.getByText("Для разбора выберите день с выполненной тренировкой.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /ср:.*Ровный бег/i }));
    expect((await screen.findAllByText("Ровный бег")).length).toBeGreaterThan(0);

    // View B shows the completed workouts list and selects another session.
    fireEvent.click(screen.getByRole("tab", { name: /Тренировки/ }));
    expect(screen.getByRole("heading", { name: "Выполненные тренировки" })).toBeVisible();
    const log = screen.getByRole("heading", { name: "Выполненные тренировки" }).closest("article")!;
    fireEvent.click(within(log).getByRole("button", { name: /Плавание/ }));
    const headings = await screen.findAllByRole("heading", { name: "Техника плавания" });
    const sessionCard = headings[0].closest("article")!;
    expect(await within(sessionCard).findByText("1:00")).toBeVisible();

    // View C opens recovery full-width with smooth daily charts for each metric.
    fireEvent.click(screen.getByRole("tab", { name: /Восстановление/ }));
    expect(screen.getByRole("heading", { name: "Восстановление" })).toBeVisible();
    expect(screen.getAllByRole("img", { name: "Сон" }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("8:20")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /HRV/ }));
    expect(screen.getAllByRole("img", { name: "HRV" }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("45–56 мс")).toBeVisible();
  });

  it("renders honest empty states when recovery has no daily values or session has no HR samples", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/state-window/summary")) {
          return Response.json({ ...RECOVERY, days: RECOVERY.days?.map((day) => ({ ...day, sleep_minutes: null, hrv_ms: null, resting_hr: null, stress: null })) });
        }
        if (url.includes("/calendar/week")) return Response.json(WEEK);
        if (url.includes("/performance")) return Response.json({ average_hr_bpm: null, heart_rate_series: null, samples: 0 });
        return Response.json({});
      }),
    );
    render(
      <PeriodStatsView
        activities={ACTIVITIES}
        volume={[]}
        today="2027-01-01"
        locale="ru"
        hasSession
      />,
    );
    expect(await screen.findByText("В записи нет замеров пульса.")).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: /Восстановление/ }));
    expect(await screen.findByText("Дневных измерений за период нет.")).toBeVisible();
  });

  it("does not fabricate workouts, distance, sports or a key session from volume-only data", () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
    const volume = [
      { date: "2026-12-29", minutes: 110, ctl: null, atl: null, tsb: null },
      { date: "2026-12-30", minutes: 75, ctl: null, atl: null, tsb: null },
      { date: "2026-12-31", minutes: 65, ctl: null, atl: null, tsb: null },
      { date: "2027-01-01", minutes: 61, ctl: null, atl: null, tsb: null },
    ];
    render(
      <PeriodStatsView
        activities={[]}
        volume={volume}
        today="2027-01-01"
        locale="ru"
        hasSession
      />,
    );
    expect(screen.queryByText("5 ч 11 мин")).toBeNull();
    expect(screen.queryByText("4 / 7")).toBeNull();
    expect(screen.getAllByText("За выбранный период записей пока нет.").length).toBeGreaterThan(0);
  });
});

describe("stats view tabs accessibility", () => {
  it("uses roving tabindex and arrow keys to move between A/B/C views", () => {
    vi.stubGlobal("fetch", mockFetch());
    render(
      <PeriodStatsView
        activities={ACTIVITIES}
        volume={[]}
        today="2027-01-01"
        locale="ru"
        hasSession
      />,
    );
    const list = screen.getByRole("tablist", { name: "Вид сводки" });
    const tabs = within(list).getAllByRole("tab");
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
    tabs[0].focus();
    fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);
    expect(tabs[1]).toHaveFocus();
    fireEvent.keyDown(tabs[1], { key: "End" });
    expect(tabs[2]).toHaveAttribute("aria-selected", "true");
    expect(tabs[2]).toHaveFocus();
    fireEvent.keyDown(tabs[2], { key: "Home" });
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[0]).toHaveFocus();
  });
});
