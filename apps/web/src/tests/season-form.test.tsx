import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { CalendarAndNavigatorPage } from "../pages/CalendarAndNavigatorPage";
import i18n from "../i18n";

const SEASONS = ["linear", "block", "reverse", "pyramid"] as const;
const DISTRIBUTIONS = ["polarized_80_20", "pyramidal", "sweet_spot", "norwegian_threshold"] as const;
const FOCI = ["endurance", "speed", "strength_power"] as const;

function mockEmptyCalendar(language = "ru") {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/calendar/athletes")) return Response.json([]);
    if (path.endsWith("/plans")) return Response.json({ plans: [] });
    if (path.includes("/thresholds")) return Response.json({ thresholds: [] });
    if (path.endsWith("/ai/proposals")) return Response.json({ proposals: [] });
    if (path.includes("/methodology/navigator")) {
      return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    }
    if (path.includes("/methodology/availability")) return Response.json({ availability: {} });
    if (path.includes("/methodology")) {
      return Response.json({
        locale: language,
        axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
        science: [],
        collections: [],
      });
    }
    return Response.json({ workouts: [], proposals: [] });
  }));
}

async function openManualSeason() {
  render(<CalendarAndNavigatorPage hasSession />);
  const manual = await screen.findByRole("button", { name: i18n.t("calendar.createManual") });
  fireEvent.click(manual);
  const season = screen.getByText(i18n.t("calendar.createTitle")).closest("details")!;
  await waitFor(() => expect(season).toHaveAttribute("open"));
  return season;
}

afterEach(async () => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
  await i18n.changeLanguage("ru");
});

it("offers the AI coach as the main action and manual season creation as secondary", async () => {
  mockEmptyCalendar();
  render(<CalendarAndNavigatorPage hasSession />);
  const coach = await screen.findByRole("link", { name: i18n.t("calendar.coachCta") });
  expect(coach).toBeVisible();
  expect(coach).toHaveAttribute("href", "/coach?onboarding=1");
  expect(coach).toHaveClass("bg-[#f06e50]");
  const manual = screen.getByRole("button", { name: i18n.t("calendar.createManual") });
  expect(manual).toBeVisible();
  expect(manual).toHaveClass("bg-[#f4f4f7]");

  fireEvent.click(manual);
  const season = screen.getByText(i18n.t("calendar.createTitle")).closest("details")!;
  await waitFor(() => expect(season).toHaveAttribute("open"));
  const form = within(season);
  expect(form.getByLabelText(i18n.t("calendar.name"))).toBeVisible();
  expect(form.getByLabelText(i18n.t("calendar.start"))).toBeVisible();
  expect(form.getByLabelText(i18n.t("calendar.end"))).toBeVisible();
  expect(form.getByLabelText(i18n.t("calendar.goal"))).toBeVisible();
  expect(form.getByLabelText(i18n.t("calendar.experience"))).toBeVisible();
  expect(form.getByText(i18n.t("methodology.guide.beginner_lt_1y.endurance"))).toBeVisible();
  expect(form.getByLabelText(i18n.t("calendar.season"))).not.toBeVisible();
  const advanced = form.getByText(i18n.t("calendar.advancedMethodology")).closest("details")!;
  expect(advanced).not.toHaveAttribute("open");
});

it("picks safe methodology from goal and experience until the athlete edits it manually", async () => {
  mockEmptyCalendar();
  const season = await openManualSeason();
  const form = within(season);
  const goal = form.getByLabelText(i18n.t("calendar.goal"));
  const experience = form.getByLabelText(i18n.t("calendar.experience"));

  fireEvent.change(goal, { target: { value: "speed" } });
  expect(form.getByText(i18n.t("methodology.guide.beginner_lt_1y.speed"))).toBeVisible();
  fireEvent.click(form.getByText(i18n.t("calendar.advancedMethodology")));
  const seasonStructure = form.getByLabelText(i18n.t("calendar.season")) as HTMLSelectElement;
  const distribution = form.getByLabelText(i18n.t("calendar.distribution")) as HTMLSelectElement;
  const focus = form.getByLabelText(i18n.t("calendar.focus")) as HTMLSelectElement;
  expect([seasonStructure.value, distribution.value, focus.value]).toEqual(["pyramid", "pyramidal", "speed"]);

  fireEvent.change(goal, { target: { value: "strength_power" } });
  expect(form.getByText(i18n.t("methodology.guide.beginner_lt_1y.strength_power"))).toBeVisible();
  expect([seasonStructure.value, distribution.value, focus.value]).toEqual(["linear", "pyramidal", "strength_power"]);

  fireEvent.change(goal, { target: { value: "endurance" } });
  expect(form.getByText(i18n.t("methodology.guide.beginner_lt_1y.endurance"))).toBeVisible();
  expect([seasonStructure.value, distribution.value, focus.value]).toEqual(["linear", "polarized_80_20", "endurance"]);

  fireEvent.change(experience, { target: { value: "amateur_1_3y" } });
  expect(form.getByText(i18n.t("methodology.guide.amateur_1_3y.endurance"))).toBeVisible();
  expect([seasonStructure.value, distribution.value, focus.value]).toEqual(["linear", "polarized_80_20", "endurance"]);

  fireEvent.change(seasonStructure, { target: { value: "reverse" } });
  fireEvent.change(goal, { target: { value: "speed" } });
  expect([seasonStructure.value, distribution.value, focus.value]).toEqual(["reverse", "polarized_80_20", "endurance"]);
});

it("warns a beginner about block structure and double threshold", async () => {
  mockEmptyCalendar();
  const season = await openManualSeason();
  const form = within(season);
  fireEvent.click(form.getByText(i18n.t("calendar.advancedMethodology")));
  const seasonStructure = form.getByLabelText(i18n.t("calendar.season"));
  const distribution = form.getByLabelText(i18n.t("calendar.distribution"));
  expect(form.queryByText(i18n.t("calendar.beginnerUnsafe"))).toBeNull();

  fireEvent.change(seasonStructure, { target: { value: "block" } });
  expect(form.getAllByText(i18n.t("calendar.beginnerUnsafe"))).toHaveLength(1);
  fireEvent.change(distribution, { target: { value: "norwegian_threshold" } });
  expect(form.getAllByText(i18n.t("calendar.beginnerUnsafe"))).toHaveLength(2);
  fireEvent.change(seasonStructure, { target: { value: "linear" } });
  expect(form.getAllByText(i18n.t("calendar.beginnerUnsafe"))).toHaveLength(1);
  fireEvent.change(distribution, { target: { value: "polarized_80_20" } });
  expect(form.queryByText(i18n.t("calendar.beginnerUnsafe"))).toBeNull();
});

it.each(["ru", "en"])("shows a one-line hint under each methodology select in %s", async (language) => {
  await i18n.changeLanguage(language);
  mockEmptyCalendar(language);
  const season = await openManualSeason();
  const form = within(season);
  fireEvent.click(form.getByText(i18n.t("calendar.advancedMethodology")));
  const seasonStructure = form.getByLabelText(i18n.t("calendar.season"));
  const distribution = form.getByLabelText(i18n.t("calendar.distribution"));
  const focus = form.getByLabelText(i18n.t("calendar.focus"));

  for (const value of SEASONS) {
    fireEvent.change(seasonStructure, { target: { value } });
    expect(form.getByText(i18n.t(`calendar.hints.season.${value}`))).toBeVisible();
  }
  for (const value of DISTRIBUTIONS) {
    fireEvent.change(distribution, { target: { value } });
    expect(form.getByText(i18n.t(`calendar.hints.distribution.${value}`))).toBeVisible();
  }
  for (const value of FOCI) {
    fireEvent.change(focus, { target: { value } });
    expect(form.getByText(i18n.t(`calendar.hints.focus.${value}`))).toBeVisible();
  }
});

it("updates the active plan experience via PATCH and refreshes the week", async () => {
  const existingPlan = {
    id: "plan-1",
    name: "Base cycling",
    goal: "endurance",
    experience: "beginner_lt_1y",
    season_structure: "linear",
    intensity_distribution: "polarized_80_20",
    workout_focus: "endurance",
    start_date: "2026-06-22",
    end_date: "2027-01-10",
  };
  let currentExperience = existingPlan.experience;
  let patchBody: Record<string, unknown> | null = null;
  let weekCalls = 0;

  vi.stubGlobal("fetch", vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/plans/plan-1") && init?.method === "PATCH") {
      patchBody = JSON.parse(String(init.body));
      currentExperience = String(patchBody?.experience ?? currentExperience);
      return Response.json({ ...existingPlan, experience: currentExperience });
    }
    if (url.endsWith("/calendar/athletes")) return Response.json([]);
    if (url.endsWith("/plans")) return Response.json({ plans: [existingPlan] });
    if (url.includes("/calendar/week")) {
      weekCalls += 1;
      return Response.json({
        plan: { id: existingPlan.id, name: existingPlan.name, start: existingPlan.start_date, end: existingPlan.end_date, experience: currentExperience },
        role: "owner",
        owner: "owner-1",
        blocks: [],
        days: [
          "2026-12-21",
          "2026-12-22",
          "2026-12-23",
          "2026-12-24",
          "2026-12-25",
          "2026-12-26",
          "2026-12-27",
        ].map((date) => ({ date, planned: [], garmin_events: [], actual: [], matches: [] })),
      });
    }
    if (url.includes("/thresholds")) return Response.json({ thresholds: [] });
    if (url.endsWith("/ai/proposals")) return Response.json({ proposals: [] });
    if (url.includes("/methodology/navigator")) {
      return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    }
    if (url.includes("/methodology/availability")) return Response.json({ availability: {} });
    if (url.includes("/methodology")) {
      return Response.json({
        locale: "ru",
        axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
        science: [],
        collections: [],
      });
    }
    return Response.json({ workouts: [], proposals: [] });
  }));

  render(<CalendarAndNavigatorPage hasSession />);
  const select = await screen.findByLabelText(i18n.t("calendar.planExperience")) as HTMLSelectElement;
  expect(select.value).toBe("beginner_lt_1y");
  const initialWeekCalls = weekCalls;

  fireEvent.change(select, { target: { value: "experienced_5y_plus" } });
  await waitFor(() => expect(patchBody).toEqual({ experience: "experienced_5y_plus" }));
  await waitFor(() => expect(select.value).toBe("experienced_5y_plus"));
  expect(await screen.findByText(i18n.t("calendar.experienceUpdated"))).toBeVisible();
  await waitFor(() => expect(weekCalls).toBeGreaterThan(initialWeekCalls));
});
