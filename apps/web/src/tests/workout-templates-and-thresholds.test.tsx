import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, expect, it, vi } from "vitest";

import i18n from "../i18n";
import { TrainingWeek } from "../components/TrainingWeek";
import { parseWorkoutProfile } from "../components/WorkoutProfileBar";
import { WorkoutTarget } from "../components/WorkoutTarget";
import { CalendarAndNavigatorPage } from "../pages/CalendarAndNavigatorPage";
import { MethodologyPage } from "../pages/MethodologyPage";
import { applyTemplateChannel } from "../workoutTemplates";

afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await i18n.changeLanguage("ru");
});

const SAMPLE_TEMPLATES = [
  {
    slug: "easy_run",
    sport: "running",
    category: "endurance",
    min_level: "beginner_lt_1y",
    title: "Лёгкий бег",
    summary: "Спокойная аэробная пробежка.",
    dsl: "30m Z2",
    duration_sec: 1800,
    distance_m: null,
    science_ids: ["seiler_polarized"],
    threshold_hint: [],
  },
  {
    slug: "threshold_4x8", sport: "cycling", category: "threshold", min_level: "amateur_1_3y",
    title: "Велопорог", summary: "Пороговые интервалы", dsl: "4x (8m Z4 / 4m Z1)",
    duration_sec: 2880, distance_m: null, science_ids: [], threshold_hint: [],
  },
  {
    slug: "bike_vo2_5x3",
    sport: "cycling",
    category: "vo2",
    min_level: "experienced_5y_plus",
    title: "Вело VO2max 5×3′",
    summary: "Пять тяжёлых отрезков выше порога.",
    dsl: "15m Z1\n5x (3m Z5 / 3m Z1)\n10m Z1",
    duration_sec: 3300,
    distance_m: null,
    science_ids: ["seiler_polarized"],
    threshold_hint: ["cycling_cp_watts", "ftp_watts"],
  },
];

it("rewrites Z1-Z5 channels with sport-specific percentages and leaves auto intact", () => {
  expect(applyTemplateChannel("50m Z2", "cycling", "auto")).toBe("50m Z2");
  expect(applyTemplateChannel("50m Z2", "cycling", "cp")).toBe("50m 70% CP");
  expect(applyTemplateChannel("10m Z4", "cycling", "ftp")).toBe("10m 97% FTP");
  expect(applyTemplateChannel("30m Z2", "running", "pace")).toBe("30m Pace Z2");
  expect(applyTemplateChannel("30m Z2", "running", "cp")).toBe("30m 84% CP");
  expect(applyTemplateChannel("30m Z2", "running", "hr")).toBe("30m HR Z2");
  expect(applyTemplateChannel("45m HR Z2", "running", "hr")).toBe("45m HR Z2");
  expect(applyTemplateChannel("200meters Z1", "swimming", "css")).toBe("200meters Pace Z1");
  expect(applyTemplateChannel("200meters Z1", "swimming", "hr")).toBe("200meters HR Z1");
});

it.each(["beginner_lt_1y", "amateur_1_3y", "experienced_5y_plus"])("shows VO2max with explicit confirmation for %s and respects target channel", async experience => {
  let submitted: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path.includes("/methodology?")) {
      return Response.json({
        locale: "ru",
        axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
        science: [],
        collections: [],
        templates: SAMPLE_TEMPLATES,
      });
    }
    if (path.endsWith("/profile")) {
      return Response.json({
        id: "u1",
        auth_method: "email",
        email: "a@example.com",
        target_preferences: { running: "auto", cycling: "cp", swimming: "auto" },
      });
    }
    if (path.endsWith("/entries")) {
      submitted = JSON.parse(String(init?.body));
      return Response.json({ snapshot_id: "snap" });
    }
    if (!path.includes("/week?")) return Response.json([]);
    return Response.json({
      owner: "athlete",
      role: "owner",
      plan: { id: "p", name: "Base", experience },
      blocks: [],
      days: Array.from({ length: 7 }, (_, i) => ({
        date: "2026-12-0" + (i + 1),
        planned: [],
        actual: [],
      })),
    });
  }));

  render(<TrainingWeek athlete="" selectAthlete={() => {}} planId="p" onChanged={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: /Добавить.*2026-12-04/ }));

  const dialog = screen.getByRole("dialog");
  await waitFor(() =>
    expect(within(dialog).getByRole("button", { name: /Лёгкий бег/ })).toBeVisible(),
  );
  fireEvent.change(within(dialog).getByLabelText("Тип тренировки"), { target: { value: "vo2" } });
  expect(within(dialog).getByRole("button", { name: /Вело VO2max/ })).toHaveTextContent("Высокая нагрузка");
  fireEvent.change(within(dialog).getByLabelText("По чему считать цель"), {
    target: { value: "cp" },
  });
  fireEvent.click(within(dialog).getByRole("button", { name: /Вело VO2max/ }));

  expect(await within(dialog).findByText(/Проверьте интенсивность/)).toBeVisible();
  expect(submitted).toBeUndefined();

  // Confirming schedules the workout with cycling CP percentages.
  fireEvent.click(within(dialog).getByRole("button", { name: "Подтвердить и добавить" }));
  await waitFor(() =>
    expect(submitted?.entries).toEqual([
      {
        name: "Вело VO2max 5×3′",
        date: "2026-12-04",
        sport: "cycling",
        dsl: "15m 50% CP\n5x (3m 112% CP / 3m 50% CP)\n10m 50% CP",
      },
    ]),
  );
});

it("supports open targets in the block editor without leaking open into HR/Pace zone selects", () => {
  const onChange = vi.fn();
  const { rerender } = render(<WorkoutTarget text="open" label="Цель" sport="cycling" change={onChange} />);
  expect(screen.getByLabelText("Цель")).toHaveValue("open");

  rerender(<WorkoutTarget text="HR Z2" label="Цель" sport="running" change={onChange} />);
  const hrZoneSelect = screen.getByLabelText("Зона");
  expect(within(hrZoneSelect).queryByRole("option", { name: /open/i })).toBeNull();
  expect(within(hrZoneSelect).getAllByRole("option")).toHaveLength(5);

  rerender(<WorkoutTarget text="Pace Z2" label="Цель" sport="running" change={onChange} />);
  const paceZoneSelect = screen.getByLabelText("Зона");
  expect(within(paceZoneSelect).queryByRole("option", { name: /open/i })).toBeNull();
  expect(within(paceZoneSelect).getAllByRole("option")).toHaveLength(5);
});

it("shows sport-specific HR thresholds, threshold guide, and saves target preferences", async () => {
  let patched: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith("/profile") && init?.method === "PATCH") {
      patched = JSON.parse(String(init.body));
      return Response.json({
        id: "u1",
        auth_method: "email",
        email: "a@example.com",
        target_preferences: { running: "auto", cycling: "cp", swimming: "auto" },
      });
    }
    if (path.endsWith("/profile")) {
      return Response.json({
        id: "u1",
        auth_method: "email",
        email: "a@example.com",
        target_preferences: { running: "auto", cycling: "auto", swimming: "auto" },
      });
    }
    if (path.endsWith("/calendar/athletes")) return Response.json([]);
    if (path.includes("/calendar/week?")) {
      return Response.json({
        plan: { id: "season", name: "Base", experience: "amateur_1_3y" },
        role: "owner",
        owner: "u1",
        blocks: [],
        days: Array.from({ length: 7 }, (_, i) => ({
          date: "2026-11-" + (16 + i),
          planned: [],
          actual: [],
        })),
      });
    }
    if (path.endsWith("/plans")) {
      return Response.json({
        plans: [{ id: "season", name: "Base", start_date: "2026-01-01", end_date: "2026-12-31" }],
      });
    }
    if (path.includes("/methodology/navigator")) {
      return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    }
    if (path.includes("/methodology/availability")) return Response.json({ availability: {} });
    return Response.json({ thresholds: [], workouts: [], proposals: [], collections: [], axes: {}, science: [] });
  }));

  render(<CalendarAndNavigatorPage hasSession />);

  // Sport-specific HR options exist in the threshold metric selector.
  const metricSelect = await screen.findByLabelText("Метрика");
  expect(within(metricSelect).getByRole("option", { name: /Бег: пороговый пульс/ })).toBeInTheDocument();
  expect(within(metricSelect).getByRole("option", { name: /Вело: макс. пульс/ })).toBeInTheDocument();
  expect(within(metricSelect).getByRole("option", { name: /Плавание: пороговый пульс/ })).toBeInTheDocument();

  // Threshold guide explains what thresholds are and that they change over time.
  expect(screen.getByText("Что такое пороги и как их найти?")).toBeInTheDocument();
  expect(screen.getByText(/Пороги меняются со временем/)).toBeInTheDocument();

  // Changing default cycling target basis calls PATCH /profile.
  const cyclingPref = screen.getByLabelText("Ориентир по умолчанию · Велосипед");
  fireEvent.change(cyclingPref, { target: { value: "cp" } });
  await waitFor(() =>
    expect(patched).toEqual({ target_preferences: { cycling: "cp" } }),
  );
});

it("renders curated templates and human titles in collections on MethodologyPage", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.includes("/methodology/navigator")) {
      return Response.json({
        experience: "beginner_lt_1y",
        goal: "endurance",
        recommended: {
          season_structure: "linear",
          intensity_distribution: "polarized_80_20",
          workout_focus: "endurance",
        },
        summary: "Summary",
        cautions: [],
        availability: {},
        science_cards: [],
        collections: [],
      });
    }
    if (path.includes("/methodology/availability")) return Response.json({ availability: {} });
    return Response.json({
      locale: "ru",
      axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
      science: [
        {
          id: "seiler_polarized",
          title: "Поляризованное распределение",
          summary: "80% времени в лёгкой зоне и 20% в высокой.",
          evidence_level: "high",
          sources: ["Seiler 2010"],
        },
      ],
      collections: [
        {
          slug: "base_builder",
          title: "Строим базу",
          description: "База",
          workouts: ["easy_run"],
          related_axes: [],
        },
      ],
      templates: SAMPLE_TEMPLATES,
    });
  }));

  render(<MethodologyPage />);
  expect(screen.getByRole("tab", { name: "Шаблоны тренировок" })).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByText("Готовые тренировки")).toBeVisible();
  expect(await screen.findAllByText("Лёгкий бег")).not.toHaveLength(0);
  expect(screen.queryByText("easy_run")).toBeNull();
  expect(document.querySelector(".lib-profile-bars")).toBeInTheDocument();
  const load = screen.getByLabelText("Нагрузка");
  expect(screen.getByText("Вело VO2max 5×3′").closest("article")).toHaveTextContent("Высокая нагрузка");
  expect(screen.getByText("Велопорог").closest("article")).toHaveTextContent("После базовой подготовки");
  fireEvent.change(load, { target: { value: "base" } });
  expect(screen.queryByText("Велопорог")).toBeNull();
  fireEvent.change(load, { target: { value: "build" } });
  expect(screen.getByText("Велопорог")).toBeVisible();
  expect(screen.queryByText("Вело VO2max 5×3′")).toBeNull();
  fireEvent.change(load, { target: { value: "all" } });
  expect(screen.getByText("Вело VO2max 5×3′")).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: "Наука и пороги" }));
  expect(await screen.findByText("Поляризованное распределение")).toBeVisible();
  expect(screen.getByText("Seiler 2010")).toBeVisible();
  expect(screen.getByText("Что такое пороги и как их найти?")).toBeVisible();
});

it("parses multi-step repeats and multi-block endurance profiles into accurate bar segments", () => {
  const overUnders = parseWorkoutProfile("5m Z1\n10m Z2\n3x (3m Z4 / 2m Z3 / 3m Z4 / 1m Z3 / 5m Z1)\n8m Z1");
  // 2 warmup + 3 * 5 repeat steps + 1 cooldown = 18 segments
  expect(overUnders).toHaveLength(18);
  expect(overUnders.slice(2, 7).map(s => s.zone)).toEqual([4, 3, 4, 3, 1]);

  const lt1Ons = parseWorkoutProfile("5m Z1\n10m Z2\n10x (20s Z5 / 40s Z1)\n5m Z2\n3x (40m Z2 / 5m Z1)\n10m Z2\n5m Z1");
  // 2 warmup + 20 on's + 1 transition + 6 blocks + 2 cooldown = 31 segments
  expect(lt1Ons).toHaveLength(31);
  expect(lt1Ons.filter(s => s.zone === 5)).toHaveLength(10);

  // Swim CSS distance syntax (100m CSS-2s) must parse as meters (~1 weight) and zone 4, not 100 minutes.
  const swim2500 = parseWorkoutProfile(
    "300meters Z1\n6x (50meters Z5 / 20s rest)\n3x (400meters Z2 / 30s rest)\n5x (100m CSS-2s / 20s rest)\n200meters Z1",
  );
  const cssSegments = swim2500.filter(s => s.label.includes("CSS"));
  expect(cssSegments).toHaveLength(5);
  expect(cssSegments.every(s => s.zone === 4 && s.weight === 1)).toBe(true);
});

it("schedules a triathlon brick template as two paired sessions on the same date", async () => {
  let submitted: { entries?: Array<Record<string, unknown>> } | undefined;
  const brickTemplate = {
    slug: "brick_703_tempo",
    sport: "cycling",
    category: "brick",
    min_level: "amateur_1_3y",
    title: "Брик 70.3: вел 90′ + бег 25′",
    summary: "Сдвоенная тренировка велосипед + бег сразу после.",
    dsl: "10m Z1\n10m Z2\n2x (25m Z3 / 5m Z2)\n10m Z2",
    duration_sec: 6900,
    distance_m: null,
    science_ids: ["seiler_polarized"],
    threshold_hint: [],
    brick_sessions: [
      {
        sport: "cycling",
        title: "Брик 70.3 · вел 90′",
        dsl: "10m Z1\n10m Z2\n2x (25m Z3 / 5m Z2)\n10m Z2",
        duration_sec: 5400,
        distance_m: null,
      },
      {
        sport: "running",
        title: "Брик 70.3 · бег 25′",
        dsl: "15m Z2\n10m Z3",
        duration_sec: 1500,
        distance_m: null,
      },
    ],
  };

  vi.stubGlobal("fetch", vi.fn(async (path: string, init?: RequestInit) => {
    if (path.includes("/methodology?")) {
      return Response.json({
        locale: "ru",
        axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
        science: [],
        collections: [],
        templates: [...SAMPLE_TEMPLATES, brickTemplate],
      });
    }
    if (path.endsWith("/profile")) {
      return Response.json({
        id: "u1",
        auth_method: "email",
        email: "a@example.com",
        target_preferences: { running: "auto", cycling: "ftp", swimming: "auto" },
      });
    }
    if (path.endsWith("/entries")) {
      submitted = JSON.parse(String(init?.body));
      return Response.json({ snapshot_id: "snap-brick" });
    }
    if (!path.includes("/week?")) return Response.json([]);
    return Response.json({
      owner: "athlete",
      role: "owner",
      plan: { id: "p", name: "Tri", experience: "experienced_5y_plus" },
      blocks: [],
      days: Array.from({ length: 7 }, (_, i) => ({
        date: "2026-12-0" + (i + 1),
        planned: [],
        actual: [],
      })),
    });
  }));

  render(<TrainingWeek athlete="" selectAthlete={() => {}} planId="p" onChanged={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: /Добавить.*2026-12-05/ }));

  const dialog = screen.getByRole("dialog");
  await waitFor(() =>
    expect(within(dialog).getByRole("button", { name: /Брик 70\.3/ })).toBeVisible(),
  );
  expect(within(dialog).getByRole("button", { name: /Брик 70\.3/ })).toHaveTextContent(
    "Велосипед + Бег",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: /Брик 70\.3/ }));
  expect(await within(dialog).findByText(/Брик 70\.3 · бег 25′/)).toBeVisible();
  fireEvent.click(within(dialog).getByRole("button", { name: "Подтвердить и добавить" }));

  await waitFor(() => expect(submitted?.entries).toHaveLength(2));
  expect(submitted?.entries).toEqual([
    {
      name: "Брик 70.3 · вел 90′",
      sport: "cycling",
      dsl: "10m Z1\n10m Z2\n2x (25m Z3 / 5m Z2)\n10m Z2",
      date: "2026-12-05",
    },
    {
      name: "Брик 70.3 · бег 25′",
      sport: "running",
      dsl: "15m Z2\n10m Z3",
      date: "2026-12-05",
    },
  ]);
});
