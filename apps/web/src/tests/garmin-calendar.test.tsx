import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { GarminCalendarSettings } from "../components/GarminCalendarSettings";
import { GarminDirectSettings } from "../components/GarminDirectSettings";
import { TrainingWeek } from "../components/TrainingWeek";
import { WeekPlanner } from "../components/WeekPlanner";
import i18n from "../i18n";
import { todayIso } from "../format";
import { CalendarAndNavigatorPage } from "../pages/CalendarAndNavigatorPage";
import { TodayWindowPage } from "../pages/TodayWindowPage";

afterEach(() => vi.unstubAllGlobals());

it("shows Garmin in today's schedule without local workouts or a made-up duration", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("/state-window")
    ? { date: todayIso(), metrics: {}, baselines: {}, load: { day: {} }, verdict: { signals_used: 0 },
        checkin: null, garmin_events: ["Pool technique"] } : [])));
  render(<TodayWindowPage hasSession />);
  const title = await screen.findByText("Pool technique");
  expect(title.parentElement).toHaveTextContent("Garmin");
  expect(title.closest("button, details, a")).toBeNull();
  expect(screen.queryByText(i18n.t("morning.noSessions"))).toBeNull();
  expect(screen.queryByText(i18n.t("planner.quick"))).toBeNull();
  expect(document.querySelector("time[datetime^='PT']")).toBeNull();
});

it.each(["owner", "head"])("renders a read-only Garmin card in the owner's day only (%s)", async role => {
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: "2026-12-" + (14 + i), planned: [], actual: [], garmin_events: i === 2 ? ["Track session"] : [],
  }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("/calendar/week?")
    ? { owner: "athlete", role, days, plan: null, blocks: [] } : [])));
  render(<TrainingWeek athlete={role === "owner" ? "" : "athlete"} planId="" selectAthlete={vi.fn()} onChanged={vi.fn()} />);
  await screen.findByText(i18n.t(role === "owner" ? "garminFeed.localSeason" : "planner.noSeason"));
  if (role === "owner") {
    const title = screen.getByText("Track session");
    expect(title.closest("li")).toHaveAttribute("data-day", "2026-12-16");
    expect(title.closest(".wk-card")).toHaveTextContent("Garmin");
    expect(title.closest(".wk-card")?.tagName).toBe("BUTTON");
  } else {
    expect(screen.queryByText("Track session")).toBeNull();
  }
});

it("groups a Garmin plan with its matching actual activity instead of showing it unmatched", async () => {
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: "2026-12-" + (14 + i), planned: [], matches: [],
    garmin_events: i === 6 ? ["Лёгкое вело 75 мин (150–170 Вт)"] : [],
    actual: i === 6 ? [{
      id: "a1", name: "Лёгкое вело 75 мин", sport: "bike", duration_sec: 4500,
    }] : [],
  }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("/calendar/week?")
    ? { owner: "athlete", role: "owner", days, plan: null, blocks: [] } : [])));
  render(<TrainingWeek athlete="" planId="" selectAthlete={vi.fn()} onChanged={vi.fn()} />);
  const plan = await screen.findByText("Лёгкое вело 75 мин (150–170 Вт)");
  const fact = screen.getByText("Лёгкое вело 75 мин");
  const group = plan.closest(".wk-match");
  expect(group).not.toBeNull();
  expect(group).toContainElement(fact);
  expect(group).toHaveTextContent(i18n.t("garminFeed.source"));
  expect(group).toHaveTextContent(i18n.t("calendar.actual"));
  expect(screen.queryByText(new RegExp(i18n.t("calendar.unmatchedActivity")))).toBeNull();
});

it("opens Garmin plan details with steps when the card is clicked", async () => {
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: "2026-12-" + (21 + i), planned: [], matches: [],
    garmin_events: i === 1 ? ["W27 Easy 75min 160W"] : [],
    actual: [],
  }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/integrations/garmin/calendar/workouts?")) {
      return Response.json({
        day: "2026-12-22",
        workouts: [{
          workout_id: 501, workout_uuid: null, name: "W27 Easy 75min 160W",
          sport: "bike", duration_sec: 4500, distance_m: null, description: null,
          steps: [
            { kind: "step", step_type: "warmup", duration_sec: 300, distance_m: null,
              target: null, description: null },
            { kind: "repeat", repeat: 4, steps: [
              { kind: "step", step_type: "interval", duration_sec: 540, distance_m: null,
                target: "190–210 W", description: null },
            ] },
          ],
        }],
      });
    }
    if (url.includes("/calendar/week?")) {
      return Response.json({ owner: "athlete", role: "owner", days, plan: null, blocks: [] });
    }
    return Response.json([]);
  }));
  render(<TrainingWeek athlete="" planId="" selectAthlete={vi.fn()} onChanged={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: /W27 Easy 75min 160W/ }));
  const dialog = await screen.findByRole("dialog");
  expect(await within(dialog).findByText("Повтор ×4")).toBeVisible();
  expect(within(dialog).getByText(/190–210 W/)).toBeVisible();
  expect(within(dialog).getByText(/1 ч 15 мин|75 мин|4500/)).toBeVisible();
});

it("shows a calendar hint explaining how Garmin plan is connected", async () => {
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: "2026-12-" + (21 + i), planned: [], actual: [], garmin_events: [],
  }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/calendar/week")) {
      return Response.json({ owner: "athlete", role: "owner", days, plan: null, blocks: [] });
    }
    if (url.includes("/calendar/athletes")) return Response.json([]);
    if (url.includes("/methodology/navigator")) {
      return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    }
    if (url.includes("/methodology/availability")) return Response.json({ availability: {} });
    if (url.includes("/thresholds")) return Response.json({ thresholds: [] });
    if (url.includes("/ai/proposals")) return Response.json({ proposals: [] });
    if (url.endsWith("/plans")) return Response.json({ plans: [] });
    return Response.json({ thresholds: [], workouts: [], proposals: [], collections: [], axes: {}, science: [] });
  }));
  render(<CalendarAndNavigatorPage hasSession />);
  expect(await screen.findByText(i18n.t("calendar.garminPlanHint"))).toBeVisible();
  expect(screen.getByRole("link", { name: i18n.t("calendar.garminPlanHintLink") }))
    .toHaveAttribute("href", "/settings#garmin");
});

it("links to Garmin Connect calendar so the user can publish it", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    connected: false, count: 0, updated_at: null, failed: false,
  })));
  render(<GarminCalendarSettings canSave />);
  fireEvent.click(await screen.findByText(i18n.t("garminFeed.title")));
  const link = await screen.findByRole("link", { name: i18n.t("garminFeed.openCalendar") });
  expect(link).toHaveAttribute("href", "https://connect.garmin.com/modern/calendar");
  expect(link).toHaveAttribute("target", "_blank");
});

it("offers Garmin Connect sign-in without a confusing token field", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    available: true, connected: false, updated_at: null,
  })));
  render(<GarminDirectSettings />);
  fireEvent.click(await screen.findByText(i18n.t("garminDirect.title")));
  expect(await screen.findByLabelText(i18n.t("garminDirect.email"))).toBeVisible();
  expect(screen.getByLabelText(i18n.t("garminDirect.password"))).toBeVisible();
  expect(screen.getByRole("button", { name: i18n.t("garminDirect.login") })).toBeEnabled();
  expect(screen.queryByText(/готовый токен/i)).toBeNull();
  expect(screen.queryByLabelText(/Токен Garmin Connect/)).toBeNull();
});

it("signs in with Garmin email, password and an MFA code", async () => {
  const requests: Array<{ path: string; method?: string; body?: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit = {}) => {
    requests.push({ path, method: options.method, body: options.body as string });
    if (path.endsWith("/integrations/garmin/direct") && (!options.method || options.method === "GET")) {
      return Response.json({ available: true, connected: false, updated_at: null });
    }
    if (path.endsWith("/integrations/garmin/direct/login")) {
      return Response.json({
        available: true, connected: false, mfa_required: true, challenge_id: "challenge-1234567890",
      });
    }
    if (path.endsWith("/integrations/garmin/direct/mfa")) {
      return Response.json({ available: true, connected: true, updated_at: "2026-12-20T10:00:00Z" });
    }
    return Response.json({});
  }));
  render(<GarminDirectSettings />);
  fireEvent.click(await screen.findByText(i18n.t("garminDirect.title")));
  fireEvent.change(await screen.findByLabelText(i18n.t("garminDirect.email")), {
    target: { value: "owner@example.org" },
  });
  fireEvent.change(screen.getByLabelText(i18n.t("garminDirect.password")), {
    target: { value: "secret-password" },
  });
  fireEvent.submit(screen.getByRole("button", { name: i18n.t("garminDirect.login") }).closest("form")!);
  fireEvent.change(await screen.findByLabelText(i18n.t("garminDirect.mfaCode")), {
    target: { value: "654321" },
  });
  fireEvent.submit(screen.getByRole("button", { name: i18n.t("garminDirect.confirmMfa") }).closest("form")!);
  expect(await screen.findByRole("status")).toHaveTextContent(/Garmin Connect/);
  const login = requests.find(item => item.path.endsWith("/direct/login"));
  const mfa = requests.find(item => item.path.endsWith("/direct/mfa"));
  expect(JSON.parse(login!.body!)).toEqual({
    email: "owner@example.org", password: "secret-password",
  });
  expect(JSON.parse(mfa!.body!)).toEqual({
    challenge_id: "challenge-1234567890", code: "654321",
  });
});

it("sends the week directly to Garmin Connect when it is connected", async () => {
  const requests: Array<{ path: string; method?: string }> = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit = {}) => {
    requests.push({ path, method: options.method });
    if (path.endsWith("/integrations/garmin/direct")) {
      return Response.json({ available: true, connected: true, updated_at: null });
    }
    if (path.includes("/calendar/templates")) return Response.json([]);
    if (path.includes("/calendar/week/garmin?")) {
      return Response.json({ sent: 1, skipped: 0, failed: 0, total: 1 });
    }
    return Response.json([]);
  }));
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: "2026-12-" + (21 + i),
    planned: i === 0 ? [{
      id: "w1", name: "Easy", sport: "running", duration_sec: 1800,
      status: "planned", dsl: "30m Z2", version: "2026-12-20T10:00:00Z",
    }] : [],
    actual: [],
  }));
  render(<WeekPlanner
    week={{ owner: "athlete", role: "owner", days, plan: {
      id: "p1", name: "Season", start: "2026-12-01", end: "2027-02-01",
    }, blocks: [] }}
    refresh={vi.fn()} navigate={vi.fn()} createSeason={vi.fn()} undo={null}
    setUndo={vi.fn()} pending={false} setPending={vi.fn()}
  />);
  await waitFor(() => expect(requests.some(r => r.path.endsWith("/integrations/garmin/direct"))).toBe(true));
  fireEvent.click(screen.getByRole("button", { name: i18n.t("planner.sendWeekWatch") }));
  await waitFor(() => expect(requests.some(r => r.path.includes("/calendar/week/garmin?"))).toBe(true));
  const sent = requests.find(r => r.path.includes("/calendar/week/garmin?"));
  expect(sent?.method).toBe("POST");
});

it.each([null, 3600, 5400])("separates recorded activities from a Garmin plan of %s seconds", async planned => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/activities?")) return Response.json({ items: [
      { id: "a", sport: "bike", start_at: todayIso() + "T08:00:00", distance_m: 26500, duration_sec: 4200 },
      { id: "b", sport: "run", start_at: "2000-01-01T08:00:00", distance_m: 9999 },
    ] });
    if (url.includes("/state-window")) return Response.json({
      date: todayIso(), metrics: {}, baselines: {}, checkin: null, verdict: { signals_used: 0 },
      load: { day: { planned_seconds: planned, actual_seconds: 4200 } }, garmin_events: ["Tempo 4x5"],
    });
    return Response.json([]);
  }));
  render(<TodayWindowPage hasSession />);
  const card = within(await screen.findByRole("region", { name: i18n.t("today.planTitle") }));
  expect(await card.findByText("Tempo 4x5")).toBeVisible();
  expect(card.getByText(i18n.t("sport.bike"))).toBeVisible();
  expect(card.getByText(/08:00/)).toBeVisible();
  expect(card.getByText(/26[.,]5/)).toBeVisible();
  expect(card.queryByText(i18n.t("sport.run"))).toBeNull();
  if (planned == null) {
    expect(card.getByText(i18n.t("today.durationMissing"))).toBeVisible();
  } else {
    const delta = (planned === 3600 ? "10 " : "20 ") + i18n.t("unit.minute");
    expect(card.getByText(i18n.t(planned === 3600 ? "today.abovePlan" : "today.belowPlan", { delta }))).toBeVisible();
  }
});

it("counts local workouts plus only the extra Garmin events returned by the API", async () => {
  const names = ["LT1 4x9", "База 75 мин", "LT2 5x5", "Лёгкая 60 мин", "Длительная 150 мин с LT2", "Восстановительная 45 мин"];
  const days = Array.from({ length: 7 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 11, 28 + i)).toISOString().slice(0, 10),
    planned: i ? [{ id: String(i), name: names[i - 1], status: "planned", sport: "cycling",
      duration_sec: 3600, dsl: "60m Z2", version: "v1" }] : [],
    garmin_events: i === 1 ? [names[0]] : [], actual: [], matches: [],
  }));
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("/calendar/week?")
    ? { owner: "athlete", role: "owner", days, plan: { id: "p", name: "Season" }, blocks: [] } : [])));
  render(<TrainingWeek athlete="" planId="" selectAthlete={vi.fn()} onChanged={vi.fn()} />);
  expect(await screen.findAllByText(names[0])).toHaveLength(2);
  for (const name of names.slice(1)) {
    expect(screen.getByText(name).closest("button")).toHaveAttribute("draggable", "true");
  }
  expect(screen.getByText(text => text.startsWith(i18n.t("planner.count", { count: 7 })))).toBeVisible();
});

it("preserves an extra same-name Garmin event returned by the morning API", async () => {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/calendar/sessions?")) return Response.json([
      { id: "w", owner: "a", plan_id: "p", name: "LT1 4x9", dsl: "60m Z2" },
    ]);
    if (url.includes("/state-window")) return Response.json({
      date: todayIso(), metrics: {}, baselines: {}, load: { day: {} }, verdict: { signals_used: 0 },
      checkin: null, garmin_events: ["LT1 4x9", "LT1 4x9 + Z2"],
    });
    return Response.json([]);
  }));
  render(<TodayWindowPage hasSession />);
  await screen.findByText("LT1 4x9 + Z2");
  expect(screen.getAllByText("LT1 4x9")).toHaveLength(2);
});
