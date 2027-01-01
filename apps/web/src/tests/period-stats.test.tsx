import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../i18n";
import i18n from "../i18n";
import App from "../App";
import { saveSessionToken } from "../authSession";
import type { Activity, PeriodRecoverySummary } from "../api";
import { PeriodStatsView } from "../components/PeriodStatsView";
import { ShareCardModal } from "../components/ShareCardModal";
import {
  DEFAULT_PERIOD_SHARE_FIELDS,
  drawPeriodShareCard,
  type PeriodShareLabels,
} from "../components/shareCardCanvas";
import { buildPeriodSummary, getPeriodBounds } from "../periodStats";

function makeActivity(overrides: Partial<Activity> & { id: string }): Activity {
  return {
    owner_id: "u1",
    sport: "run",
    name: "Session",
    start_at: "2026-12-22T08:00:00Z",
    duration_sec: 3600,
    distance_m: 10000,
    tags: [],
    rpe: 6,
    interval_rpe: null,
    auto_share_blocked: false,
    auto_share_reason: null,
    has_relative_stream: false,
    merged_into_id: null,
    merged_activity_ids: [],
    created_at: "2026-12-22T09:00:00Z",
    ...overrides,
  };
}

const SAMPLE_ACTIVITIES: Activity[] = [
  // Current week (2026-12-21 .. 2026-12-27), anchor = 2026-12-26
  makeActivity({ id: "w1", sport: "run", name: "Easy Run", start_at: "2026-12-21T07:00:00Z", duration_sec: 3600, distance_m: 12000, rpe: 5 }),
  makeActivity({ id: "w2", sport: "bike", name: "Tempo Ride", start_at: "2026-12-22T07:00:00Z", duration_sec: 7200, distance_m: 60000, rpe: 7 }),
  makeActivity({ id: "w2b", sport: "swim", name: "Evening Swim", start_at: "2026-12-22T18:00:00Z", duration_sec: 1800, distance_m: 1500, rpe: 5 }),
  makeActivity({ id: "w3", sport: "run", name: "Intervals", start_at: "2026-12-23T07:00:00Z", duration_sec: 3600, distance_m: 11000, rpe: 8 }),
  // Previous week (2026-12-14 .. 2026-12-20)
  makeActivity({ id: "p1", sport: "bike", name: "Prev Ride", start_at: "2026-12-16T07:00:00Z", duration_sec: 7200, distance_m: 50000, rpe: 6 }),
  // Earlier in December
  makeActivity({ id: "m1", sport: "swim", name: "Pool", start_at: "2026-12-05T07:00:00Z", duration_sec: 2700, distance_m: 2000, rpe: 5 }),
  // Previous month (November 2026)
  makeActivity({ id: "n1", sport: "run", name: "Nov Long", start_at: "2026-11-18T07:00:00Z", duration_sec: 5400, distance_m: 18000, rpe: 6 }),
];

const RECOVERY_SAMPLE: PeriodRecoverySummary = {
  start: "2026-12-21",
  end: "2026-12-27",
  days_total: 7,
  sleep_minutes_avg: 440,
  sleep_minutes_median: 440,
  sleep_minutes_min: 390,
  sleep_minutes_max: 495,
  sleep_days: 6,
  hrv_ms_avg: 56.4,
  hrv_ms_median: 56,
  hrv_ms_min: 46,
  hrv_ms_max: 64,
  hrv_metric: "hrv_rmssd_ms",
  hrv_days: 6,
  resting_hr_avg: 47.2,
  resting_hr_median: 47,
  resting_hr_min: 44,
  resting_hr_max: 51,
  resting_hr_days: 7,
  stress_avg: 25.0,
  stress_median: 24,
  stress_min: 18,
  stress_max: 36,
  stress_days: 5,
  sleep_score_avg: 83.0,
  sleep_score_days: 6,
  body_battery_avg: 80.0,
  body_battery_days: 6,
  planned_duration_sec: 18000,
  planned_distance_m: 100000,
  planned_sessions: 4,
  completed_planned_sessions: 3,
};

const PERIOD_LABELS: PeriodShareLabels = {
  brand: "Endurance Hunters",
  kicker: "Неделя",
  duration: "Время",
  distance: "Дистанция",
  workouts: "Тренировки",
  activeDays: "Активные дни",
  streak: "Серия дней",
  comparisonPrev: "к прошлой",
  planFact: "План и факт",
  sportsHeading: "Виды спорта",
  rhythmHeading: "Ритм по дням",
  healthHeading: "Здоровье и восстановление",
  sleepAvg: "Ср. сон",
  hrvAvg: "Ср. HRV",
  restingHrAvg: "Ср. пульс покоя",
  stressAvg: "Ср. стресс",
  unitKm: "км",
  unitHour: "ч",
  unitMin: "мин",
  unitDays: "дн.",
  unitMs: "мс",
  unitBpm: "уд/мин",
  sportNames: {
    run: "Бег",
    bike: "Велосипед",
    swim: "Плавание",
    strength: "Силовая",
    nordic_ski: "Лыжи",
    roller_ski: "Лыжероллеры",
    ski_erg: "SkiErg",
    alpine_ski: "Горные лыжи",
    backcountry_ski: "Бэккантри",
    snowboard: "Сноуборд",
    hockey: "Хоккей",
    rowing: "Гребля",
    crossfit: "Кроссфит",
    other: "Тренировка",
  },
  weekdaysShort: ["пн", "вт", "ср", "чт", "пт", "сб", "вс"],
};

describe("periodStats pure aggregator", () => {
  it("computes accurate week, month, and 90-day bounds", () => {
    const week = getPeriodBounds("week", "2026-12-26", 0);
    expect(week.start).toBe("2026-12-21");
    expect(week.end).toBe("2026-12-27");
    expect(week.prevStart).toBe("2026-12-14");
    expect(week.prevEnd).toBe("2026-12-20");

    const month = getPeriodBounds("month", "2026-12-26", 0);
    expect(month.start).toBe("2026-12-01");
    expect(month.end).toBe("2026-12-31");
    expect(month.days).toBe(31);
    expect(month.prevStart).toBe("2026-11-01");
    expect(month.prevEnd).toBe("2026-11-30");

    const prevMonth = getPeriodBounds("month", "2026-12-26", -1);
    expect(prevMonth.start).toBe("2026-11-01");
    expect(prevMonth.end).toBe("2026-11-30");

    const d90 = getPeriodBounds("days90", "2026-12-26", 0);
    expect(d90.days).toBe(90);
    expect(d90.end).toBe("2026-12-26");
  });

  it("aggregates week totals, sport breakdown, streaks, and deltas honestly", () => {
    const week = buildPeriodSummary("week", "2026-12-26", 0, SAMPLE_ACTIVITIES, [], "ru");
    expect(week.totals.activityCount).toBe(4);
    expect(week.totals.activeDays).toBe(3);
    expect(week.totals.totalDurationSec).toBe(16200); // 4h 30m
    expect(week.totals.totalDistanceM).toBe(84500);
    expect(week.bestStreakDays).toBe(3);
    // Current 16200 vs prev 7200 = +125%
    expect(week.deltaDurationPct).toBeCloseTo(125, 1);
    expect(week.bySport.map((s) => s.sport)).toEqual(["run", "bike", "swim"]);
    // Tuesday (index 1) has 2 sessions: bike + swim
    const tuesday = week.days.find((d) => d.date === "2026-12-22");
    expect(tuesday?.count).toBe(2);
    expect(tuesday?.sessions.map((s) => s.sport)).toEqual(["bike", "swim"]);
    expect(week.longestSession?.id).toBe("w2");

    // Empty period stays honest null (never zero for missing duration/distance)
    const empty = buildPeriodSummary("week", "2026-12-26", -10, SAMPLE_ACTIVITIES, [], "ru");
    expect(empty.hasData).toBe(false);
    expect(empty.totals.totalDurationSec).toBeNull();
    expect(empty.totals.totalDistanceM).toBeNull();
    expect(empty.deltaDurationPct).toBeNull();

    // Duplicate IDs and merged child rows are never double-counted
    const dupActivities = [
      ...SAMPLE_ACTIVITIES,
      SAMPLE_ACTIVITIES[0],
      makeActivity({ id: "merged-child", merged_into_id: "w1", start_at: "2026-12-21T07:00:00Z", duration_sec: 3600 }),
    ];
    const dedupWeek = buildPeriodSummary("week", "2026-12-26", 0, dupActivities, [], "ru");
    expect(dedupWeek.totals.activityCount).toBe(4);
    expect(dedupWeek.totals.totalDurationSec).toBe(16200);
  });

  it("keeps observed volume-only discrepancy honest instead of inventing workouts", () => {
    // Production symptom: 4 workouts / 5 h 11 min shown without distance, sports
    // or a key workout. That came from daily recorded volume, not activity rows.
    const volumeOnly = [
      { date: "2026-12-21", minutes: 110, ctl: null, atl: null, tsb: null },
      { date: "2026-12-22", minutes: 75, ctl: null, atl: null, tsb: null },
      { date: "2026-12-23", minutes: 65, ctl: null, atl: null, tsb: null },
      { date: "2026-12-24", minutes: 61, ctl: null, atl: null, tsb: null },
    ];
    const summary = buildPeriodSummary("week", "2026-12-27", 0, [], volumeOnly, "ru");
    expect(summary.hasData).toBe(false);
    expect(summary.totals.activityCount).toBe(0);
    expect(summary.totals.totalDurationSec).toBeNull();
    expect(summary.totals.totalDistanceM).toBeNull();
    expect(summary.totals.activeDays).toBe(0);
    expect(summary.bySport).toEqual([]);
    expect(summary.longestSession).toBeNull();
    expect(summary.days.every((day) => day.count === 0 && day.minutes === 0)).toBe(true);

    // With real rows the same duration, distance, sports and key session appear.
    const real = [
      makeActivity({ id: "r1", sport: "bike", name: "Tempo Ride", start_at: "2026-12-21T07:00:00Z", duration_sec: 6600, distance_m: 46800 }),
      makeActivity({ id: "r2", sport: "run", name: "Easy Run", start_at: "2026-12-22T07:00:00Z", duration_sec: 4500, distance_m: 12400 }),
      makeActivity({ id: "r3", sport: "bike", name: "Intervals", start_at: "2026-12-23T07:00:00Z", duration_sec: 3900, distance_m: 29600 }),
      makeActivity({ id: "r4", sport: "swim", name: "Technique", start_at: "2026-12-24T07:00:00Z", duration_sec: 3660, distance_m: 2500 }),
    ];
    const full = buildPeriodSummary("week", "2026-12-27", 0, real, volumeOnly, "ru");
    expect(full.totals.activityCount).toBe(4);
    expect(full.totals.totalDurationSec).toBe(18660); // 5 h 11 min
    expect(full.totals.totalDistanceM).toBe(91300);
    expect(full.bySport.map((row) => row.sport)).toEqual(["bike", "run", "swim"]);
    expect(full.longestSession?.name).toBe("Tempo Ride");
    expect(full.longestSession?.distanceM).toBe(46800);
  });
});

describe("drawPeriodShareCard Canvas renderer", () => {
  afterEach(() => vi.unstubAllGlobals());

  beforeEach(() => {
    vi.stubGlobal("Path2D", class {
      constructor(readonly path: string) {}
    });
  });

  it.each(["clean", "journal", "dark", "photo"] as const)(
    "draws week & month cards cleanly in %s theme using JetBrains Mono",
    (theme) => {
      const lines: { text: string; font: string; width?: number }[] = [];
      const icons: string[] = [];
      const ctx = new Proxy(
        {
          font: "",
          stroke(shape?: { path: string }) {
            if (shape) icons.push(shape.path);
          },
          measureText: (text: string) => ({ width: text.length * 14 }),
          createLinearGradient: () => ({ addColorStop: vi.fn() }),
          fillText(text: string, _x: number, _y: number, width?: number) {
            lines.push({ text, font: this.font, width });
          },
        },
        { get: (target, key) => Reflect.get(target, key) ?? vi.fn() },
      );
      const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
      const weekSummary = buildPeriodSummary("week", "2026-12-26", 0, SAMPLE_ACTIVITIES, [], "ru");
      drawPeriodShareCard(canvas, {
        period: "week",
        summary: weekSummary,
        recovery: RECOVERY_SAMPLE,
        format: "story",
        theme,
        title: "Итоги недели",
        photo: null,
        labels: PERIOD_LABELS,
        fields: { ...DEFAULT_PERIOD_SHARE_FIELDS, sleepAvg: true, hrvAvg: true },
        includeLink: true,
      });
      // Four sessions (including two on Tuesday), then three legend entries.
      const [run, bike, swim] = icons;
      expect(new Set(icons).size).toBe(3);
      expect(icons.slice(0, 4)).toEqual([run, bike, swim, run]);
      expect(icons.slice(4).sort()).toEqual([run, bike, swim].sort());
      icons.length = 0;
      expect(lines.some((line) => line.text === "Endurance Hunters")).toBe(true);
      expect(lines.some((line) => line.text.includes("Ср. сон"))).toBe(true);
      expect(lines.some((line) => line.text === "План и факт")).toBe(true);
      expect(lines.some((line) => line.text === "×2")).toBe(true);
      expect(lines.every((line) => line.font.includes("JetBrains Mono") && line.width == null)).toBe(true);

      lines.length = 0;
      const monthSummary = buildPeriodSummary("month", "2026-12-26", 0, SAMPLE_ACTIVITIES, [], "ru");
      drawPeriodShareCard(canvas, {
        period: "month",
        summary: monthSummary,
        recovery: RECOVERY_SAMPLE,
        format: "post",
        theme,
        title: "Декабрь",
        photo: null,
        labels: { ...PERIOD_LABELS, kicker: "Месяц" },
        fields: DEFAULT_PERIOD_SHARE_FIELDS,
        rhythmStyle: "calendar",
      });
      expect(icons.sort()).toEqual([run, bike, swim].sort());
      expect(lines.some((line) => line.text === "Декабрь")).toBe(true);
      expect(lines.some((line) => line.text === "×2")).toBe(true);

      lines.length = 0;
      drawPeriodShareCard(canvas, {
        period: "month",
        summary: monthSummary,
        recovery: null,
        format: "story",
        theme,
        title: "Декабрь по неделям",
        photo: null,
        labels: { ...PERIOD_LABELS, kicker: "Месяц" },
        fields: DEFAULT_PERIOD_SHARE_FIELDS,
        rhythmStyle: "bars",
      });
      expect(lines.some((line) => line.text === "Декабрь по неделям")).toBe(true);
    },
  );
});

describe("ShareCardModal period sharing & customization", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("switches between workout, week, and month modes with dark style and private recovery toggles", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/state-window/summary")) return Response.json(RECOVERY_SAMPLE);
        if (String(url).includes("/activities?limit=500")) return Response.json({ items: SAMPLE_ACTIVITIES });
        return Response.json({});
      }),
    );

    render(
      <ShareCardModal
        activities={SAMPLE_ACTIVITIES}
        initialMode="week"
        initialDate="2026-12-26"
        hasFullHistory
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByRole("dialog", { name: "Карточка недели" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Светлый" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Тёмный" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Тёмный" }));

    // Health & recovery median+range toggles are visible by default on period cards
    const avgHrv = await screen.findByRole("button", { name: /^HRV 56 мс$/ });
    expect(avgHrv).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(avgHrv);
    expect(avgHrv).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: /^Стресс 24$/ })).toHaveAttribute("aria-pressed", "true");
    // Plan vs Fact toggle is available when the period has planned sessions
    const planFactBtn = screen.getByRole("button", { name: "План и факт" });
    expect(planFactBtn).toHaveAttribute("aria-pressed", "true");

    // Switch to Month mode and verify rhythm style selector (Calendar / By weeks)
    fireEvent.click(screen.getByRole("button", { name: "Месяц" }));
    expect(screen.getByRole("dialog", { name: "Карточка месяца" })).toBeInTheDocument();
    const byWeeks = screen.getByRole("button", { name: "По неделям" });
    expect(byWeeks).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(byWeeks);
    expect(byWeeks).toHaveAttribute("aria-pressed", "true");
  });
});

describe("PeriodStatsView and /stats route", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  afterEach(() => {
    localStorage.clear();
    history.replaceState(null, "", "/");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("renders weekly/monthly/90d stats, recovery averages, and opens the share modal", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (String(url).includes("/state-window/summary")) return Response.json(RECOVERY_SAMPLE);
        return Response.json({});
      }),
    );

    render(
      <PeriodStatsView
        activities={SAMPLE_ACTIVITIES}
        volume={[]}
        today="2026-12-26"
        locale="ru"
        hasSession
      />,
    );

    expect(screen.getByText("4 ч 30 мин")).toBeVisible();
    expect(screen.getByText("+125% к прошлой неделе")).toBeVisible();
    expect(await screen.findByText("56 мс")).toBeVisible();
    expect(screen.getByText(/46–64 мс/)).toBeVisible();
    expect(screen.getByText("90%")).toBeVisible();
    expect(screen.getByText("Tempo Ride")).toBeVisible();

    // Switch to Month tab and verify clean calendar with ×2 multi-session indicator
    fireEvent.click(screen.getByRole("button", { name: "Месяц" }));
    expect(screen.getByText("×2")).toBeVisible();
    const shareMonthButtons = screen.getAllByRole("button", { name: "Поделиться месяцем" });
    expect(shareMonthButtons.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(screen.getByRole("button", { name: "По неделям" }));

    // Open share modal directly for the active month
    fireEvent.click(shareMonthButtons[0]);
    expect(await screen.findByRole("dialog", { name: "Карточка месяца" })).toBeInTheDocument();
  });

  it("exposes Statistics in primary nav and routes /stats with tab switch to Pro Analytics", async () => {
    saveSessionToken("test-token", "athlete-1");
    history.replaceState(null, "", "/stats");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const path = String(url);
        if (path.includes("/state-window/summary")) return Response.json(RECOVERY_SAMPLE);
        if (path.includes("/activities?limit=")) return Response.json({ items: SAMPLE_ACTIVITIES });
        if (path.includes("recorded-volume") || path.includes("/social/cards")) return Response.json([]);
        if (path.includes("power-peaks")) return Response.json({ windows_sec: [], power_watts: [] });
        if (path.endsWith("/performance")) {
          return Response.json({ samples: 0, windows_sec: [], pace_sec_km: [], zones_seconds: null, score: null, drift_pct: null });
        }
        if (path.includes("/thresholds")) return Response.json({ thresholds: [] });
        return Response.json({});
      }),
    );

    render(<App />);
    const navLink = screen.getByRole("link", { name: "Статистика" });
    expect(navLink).toHaveAttribute("href", "/stats");
    expect(navLink).toHaveAttribute("aria-current", "page");

    expect(await screen.findByRole("tab", { name: "Итоги" })).toHaveAttribute("aria-selected", "true");
    const proTab = screen.getByRole("tab", { name: "Динамика" });
    fireEvent.click(proTab);
    await waitFor(() => expect(window.location.pathname).toBe("/pro"));
    expect(proTab).toBeInTheDocument();
    expect(proTab).toHaveAttribute("aria-selected", "true");
  });
});
