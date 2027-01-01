import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, expect, it, vi } from "vitest";

import i18n from "../i18n";
import { CalendarAndNavigatorPage } from "../pages/CalendarAndNavigatorPage";

afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await i18n.changeLanguage("ru");
});

it("opens the current season and displays a coach's scoped week", async () => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    urls.push(path);
    if (path.endsWith("/calendar/athletes")) return Response.json([{ id: "a1", label: "Athlete A", role: "running" }]);
    if (path.includes("/calendar/week?")) return Response.json({
      plan: { id: "season", name: "Base" }, role: path.includes("athlete_id=a1") ? "running" : "owner",
      blocks: [], days: Array.from({ length: 7 }, (_, i) => ({
        date: "2026-11-" + (16+i), planned: [], actual: i ? [] : [{ id:"r1", name:"Park jog", duration_sec:1800, sport:"run" }],
      })),
    });
    if (path.endsWith("/plans")) return Response.json({ plans: [
      { id:"past", name:"Old", start_date:"2000-01-01", end_date:"2001-12-31" },
      { id:"season", name:"Active", start_date:"2002-01-01", end_date:"2099-12-31" },
    ] });
    if (path.includes("/methodology/navigator")) return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    if (path.includes("/methodology/availability")) return Response.json({ availability: {} });
    return Response.json({ thresholds: [], workouts: [], proposals: [], collections: [], axes: {}, science: [] });
  }));
  render(<CalendarAndNavigatorPage hasSession />);
  expect(await screen.findByText(/Park jog/)).toBeVisible();
  expect(urls.filter(url => url.includes("/methodology/presets?"))).toHaveLength(1);
  expect(screen.getAllByRole("time")).toHaveLength(7);
  expect(screen.getByRole("option", { name: "Active" }).closest("select")).toHaveValue("season");
  fireEvent.change(screen.getByLabelText("Дневник атлета"), { target: { value: "a1" } });
  await waitFor(() => expect(urls.some(p=>p.includes("athlete_id=a1"))).toBe(true));
  expect(screen.queryByLabelText("Workout DSL")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Предыдущая неделя" }));
  await waitFor(() => expect(new Set(urls.filter(p=>p.includes("athlete_id=a1"))).size).toBe(2));
});

it("previews a change before applying and undoes the exact snapshot", async () => {
  const { SessionChange } = await import("../components/SessionChange");
  const calls: string[] = [];
  const before = { scheduled_date: "2026-12-02", workout_dsl: "55m Z2", duration_sec: 3300, status: "planned" };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    calls.push(path.split("/").pop()!);
    return Response.json({ before, after: { ...before, status: "skipped" }, snapshot_id: "snap" });
  }));
  render(<SessionChange base="/calendar/a/plans/p/workouts/w" name="Morning" day="2026-12-02"
    dsl="55m Z2" version="v1" rest onChanged={() => {}} onClose={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Посмотреть изменение" }));
  expect(await screen.findByText("55m Z2")).toBeVisible();
  expect(calls).toEqual(["preview"]);
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  fireEvent.click(await screen.findByRole("button", { name: "Отменить это изменение" }));
  await waitFor(() => expect(calls).toEqual(["preview", "apply", "undo"]));
});

it("schedules a library workout on the clicked day", async () => {
  const { TrainingWeek } = await import("../components/TrainingWeek");
  let submitted: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    if (path.endsWith("/entries")) {
      submitted = JSON.parse(String(init.body));
      return Response.json({ snapshot_id: "snap" });
    }
    if (!path.includes("/week?")) return Response.json([]);
    return Response.json({ owner: "athlete", role: "owner", plan: { id: "p", name: "Base" },
      blocks: [], days: Array.from({ length: 7 }, (_, i) => ({
        date: "2026-12-0" + (i + 1), planned: [], actual: [],
      })) });
  }));
  render(<TrainingWeek athlete="" selectAthlete={() => {}} planId="p" onChanged={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: /Добавить.*2026-12-04/ }));
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Лёгкий бег/ }));
  await waitFor(() => expect(submitted?.entries).toEqual([
    { name: "Лёгкий бег", date: "2026-12-04", sport: "running", dsl: "30m Z2" },
  ]));
});

it("removes only the confirmed card and offers undo", async () => {
  const { TrainingWeek } = await import("../components/TrainingWeek");
  let removed = false;
  const path = "/api/v1/calendar/a/plans/p/workouts/w2";
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url === path + "?version=v2" && init.method === "DELETE") {
      removed = true;
      return Response.json({ snapshot_id: "receipt" });
    }
    if (url === path + "/undo" && JSON.parse(String(init.body)).snapshot_id === "receipt") {
      removed = false;
      return Response.json({ restored: 1 });
    }
    if (!url.includes("/week?")) return Response.json([]);
    return Response.json({ owner: "a", role: "owner", plan: { id: "p", name: "Season" }, blocks: [],
      days: Array.from({ length: 7 }, (_, i) => ({ date: "2026-12-0" + (i + 1), actual: [],
        planned: i ? [] : (removed ? ["w1"] : ["w1", "w2"]).map(id => ({ id, name: "Пробежка",
          sport: "running", duration_sec: 900, dsl: "15m Z2", version: "v2", status: "planned" })) })) });
  }));
  render(<TrainingWeek athlete="" selectAthlete={() => {}} planId="p" onChanged={() => {}} />);
  const copies = () => screen.getAllByRole("button", { name: /Пробежка/ });
  await screen.findAllByRole("button", { name: /Пробежка/ });
  fireEvent.click(copies()[1]);
  fireEvent.click(screen.getByRole("button", { name: "Убрать из плана" }));
  fireEvent.click(screen.getByRole("button", { name: "Оставить" }));
  expect(removed).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Убрать из плана" }));
  fireEvent.click(screen.getByRole("button", { name: "Убрать занятие" }));
  await waitFor(() => expect(copies()).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(copies()).toHaveLength(2));
});

it("edits the power basis of each interval phase and keeps decimal percentages", async () => {
  const { WorkoutBlocks } = await import("../components/WorkoutBlocks");
  const { useState } = await import("react");
  function Editor() {
    const [dsl, setDsl] = useState("30m Z2\n4x (3m 105% FTP / 2m 55% CP)");
    return <WorkoutBlocks value={dsl} update={setDsl} disabled={false} sport="running" />;
  }
  render(<Editor />);
  const targets = screen.getAllByRole("combobox");
  expect(targets.map(e => (e as HTMLSelectElement).value)).toEqual(["Z2", "FTP", "CP"]);
  fireEvent.change(targets[0], { target: { value: "CP" } });
  fireEvent.change(screen.getAllByLabelText("% CP")[0], { target: { value: "92.5" } });
  fireEvent.change(targets[1], { target: { value: "CP" } });
  expect(screen.getByLabelText("Workout DSL")).toHaveValue("30m 92.5% CP\n4x (3m 105% CP / 2m 55% CP)");
});

it("offers running pace and a secondary heart rate in the structured editor", async () => {
  const { WorkoutBlocks } = await import("../components/WorkoutBlocks");
  const { useState } = await import("react");
  function Editor() {
    const [dsl, setDsl] = useState("30m Pace 5:30/km + HR 145");
    return <WorkoutBlocks sport="running" value={dsl} update={setDsl} disabled={false} />;
  }
  render(<Editor />);
  fireEvent.change(screen.getByDisplayValue("5:30"), { target: { value: "5:15" } });
  fireEvent.change(screen.getByDisplayValue("145"), { target: { value: "150" } });
  expect(screen.getByLabelText("Workout DSL")).toHaveValue("30m Pace 5:15/km + HR 150");
});

it("keeps an explicit cycling watt range editable without turning it into a zone", async () => {
  const { WorkoutBlocks } = await import("../components/WorkoutBlocks");
  const { useState } = await import("react");
  function Editor() {
    const [dsl, setDsl] = useState("45m 150-170W");
    return <WorkoutBlocks sport="cycling" value={dsl} update={setDsl} disabled={false} />;
  }
  render(<Editor />);
  const select = screen.getByRole("combobox");
  expect(select).toHaveValue("wattsRange");
  const input = screen.getByLabelText("Диапазон Вт");
  expect(input).toHaveValue("150-170");
  fireEvent.change(input, { target: { value: "155-175" } });
  expect(screen.getByLabelText("Workout DSL")).toHaveValue("45m 155-175W");
});

it("edits HR range, pace range, HR zone and pace zone in WorkoutBlocks", async () => {
  const { WorkoutBlocks } = await import("../components/WorkoutBlocks");
  const { useState } = await import("react");
  function Editor() {
    const [dsl, setDsl] = useState("40m Pace 4:30-4:50/km\n20m HR 135-150\n10m HR Z2\n15m Pace Z3");
    return <WorkoutBlocks sport="running" value={dsl} update={setDsl} disabled={false} />;
  }
  render(<Editor />);
  fireEvent.change(screen.getByDisplayValue("4:30-4:50"), { target: { value: "4:20-4:40" } });
  fireEvent.change(screen.getByDisplayValue("135-150"), { target: { value: "140-155" } });
  expect(screen.getByLabelText("Workout DSL")).toHaveValue("40m Pace 4:20-4:40/km\n20m HR 140-155\n10m HR Z2\n15m Pace Z3");
});

it("switches cleanly from zone to hrRange and paceRangeKm without snapping back", async () => {
  const { WorkoutBlocks } = await import("../components/WorkoutBlocks");
  const { useState } = await import("react");
  function Editor() {
    const [dsl, setDsl] = useState("30m Z2");
    return <WorkoutBlocks sport="running" value={dsl} update={setDsl} disabled={false} />;
  }
  render(<Editor />);
  const select = screen.getByRole("combobox");
  fireEvent.change(select, { target: { value: "hrRange" } });
  expect(select).toHaveValue("hrRange");
  expect(screen.getByDisplayValue("135-150")).toBeVisible();
  fireEvent.change(select, { target: { value: "paceRangeKm" } });
  expect(select).toHaveValue("paceRangeKm");
  expect(screen.getByDisplayValue("4:30-4:50")).toBeVisible();
});

it("lets the quick modal choose tabs and plan an HR range workout", async () => {
  const { TrainingWeek } = await import("../components/TrainingWeek");
  const { todayIso, isoDayOffset } = await import("../format");
  await i18n.changeLanguage("ru");
  const today = todayIso();
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    if (init.body) writes.push({ path, body: JSON.parse(String(init.body)) });
    if (path.includes("/calendar/templates")) return Response.json([]);
    return Response.json({
      owner: "a", role: "owner", plan: { id: "p", name: "Base", start: isoDayOffset(today, -3), end: isoDayOffset(today, 3) },
      blocks: [], days: Array.from({ length: 7 }, (_, i) => ({ date: isoDayOffset(today, i - 3), planned: [], actual: [] })),
    });
  }));
  history.replaceState(null, "", "/calendar?add=today");
  render(<TrainingWeek athlete="" selectAthlete={() => {}} planId="p" onChanged={() => {}} />);
  const dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByRole("tab", { name: "Простая" })).toHaveAttribute("aria-selected", "true");
  expect(dialog.getByRole("tab", { name: "По блокам" })).toBeVisible();
  expect(dialog.getByRole("tab", { name: "Шаблоны" })).toBeVisible();
  fireEvent.change(dialog.getByLabelText("Вид спорта"), { target: { value: "cycling" } });
  fireEvent.change(dialog.getByLabelText(i18n.t("workout.name")), { target: { value: "Восстановительный выкат" } });
  fireEvent.change(dialog.getByLabelText("Время в минутах"), { target: { value: "60" } });
  fireEvent.change(dialog.getByLabelText("По чему задать интенсивность"), { target: { value: "hrRange" } });
  fireEvent.change(dialog.getByLabelText("От"), { target: { value: "135" } });
  fireEvent.change(dialog.getByLabelText("До"), { target: { value: "150" } });
  fireEvent.click(dialog.getByRole("button", { name: "Добавить в план" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body).toMatchObject({ entries: [{ sport: "cycling", name: "Восстановительный выкат", date: today, dsl: "60m HR 135-150" }] });
  history.replaceState(null, "", "/");
});

it.each(["ru", "en"])("requires confirmation only for the selected warning (%s)", async language => {
  await i18n.changeLanguage(language);
  const calls: string[] = [];
  const proposals = ["first", "second", "ordinary"].map(id => ({
    id, summary: id, status: "pending", operation: "plan_week",
    guardrail_warnings: id === "ordinary" ? [] : ["weekly_load_jump_over_12_percent"],
    diff_payload: { request: { override_reason: id === "ordinary" ? null : "Race rehearsal" } },
  }));
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    if (init.method === "POST") calls.push(path);
    if (path.includes("/methodology/navigator")) return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    if (path.includes("/methodology/availability")) return Response.json({ availability: {} });
    if (path.endsWith("/calendar/athletes")) return Response.json([]);
    if (path.includes("/calendar/week?")) return Response.json({ blocks: [], days: Array.from({ length: 7 }, (_, i) => ({
      date: "2026-12-0" + (i + 1), planned: [], actual: [],
    })) });
    return Response.json({ proposals, plans: [], thresholds: [], collections: [], axes: {}, science: [] });
  }));
  render(<CalendarAndNavigatorPage hasSession />);
  await screen.findByText("first");
  fireEvent.click(screen.getByText(i18n.t("planner.planSettings")));
  const card = (id: string) => within(screen.getByText(id).closest("li")!);
  const apply = (id: string) => card(id).getByRole("button", { name: language === "ru" ? "Применить" : "Apply" });
  expect(card("first").getByText(language === "ru" ? /Недельный объём.*12%/ : /Weekly volume.*12%/)).toBeVisible();
  expect(card("first").getByText(/Race rehearsal/)).toBeVisible();
  expect(apply("ordinary")).toBeEnabled();
  expect(apply("first")).toBeDisabled();
  fireEvent.click(card("first").getByRole("checkbox"));
  expect(apply("first")).toBeEnabled();
  expect(apply("second")).toBeDisabled();
  fireEvent.click(card("second").getByRole("checkbox"));
  expect(apply("first")).toBeDisabled();
  fireEvent.click(apply("second"));
  fireEvent.click(card("first").getByRole("button", { name: language === "ru" ? "Отклонить" : "Reject" }));
  fireEvent.click(apply("ordinary"));
  await waitFor(() => expect(calls).toEqual([
    "/api/v1/ai/proposals/second/apply", "/api/v1/ai/proposals/first/reject",
    "/api/v1/ai/proposals/ordinary/apply",
  ]));
});

it.each([
  ["ru", "Связано автоматически", "План без факта", "Факт без пары"],
  ["en", "Auto-match", "Unmatched plan", "Unmatched activity"],
])("keeps paired and unpaired cards actionable in %s", async (locale, pair, open, extra) => {
  const { TrainingWeek } = await import("../components/TrainingWeek");
  await i18n.changeLanguage(locale);
  const session = { sport: "running", status: "planned", version: "v", duration_sec: 600, dsl: "10m Z2" };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => Response.json(url.includes("/week?") ? {
    owner: "a", role: "owner", plan: { id: "p", name: "Base" }, blocks: [],
    days: [{ date: "2026-12-01", planned: [
      { ...session, id: "w1", name: "Easy" }, { ...session, id: "w2", name: "Tempo" },
    ], actual: [
      { id: "a1", sport: "run", name: "Trail", duration_sec: null },
      { id: "a2", sport: "run", name: "Lake", duration_sec: 620 },
    ], matches: [{ workout_id: "w2", activity_id: "a2" }] },
      ...Array.from({ length: 6 }, (_, i) => ({ date: "2026-12-0" + (i + 2), planned: [], actual: [] }))],
  } : [])));
  render(<TrainingWeek athlete="" selectAthlete={() => {}} planId="p" onChanged={() => {}} />);
  const group = within(await screen.findByRole("group", { name: pair }));
  expect(group.getByRole("button", { name: /Tempo/ })).toBeVisible();
  expect(screen.getByText(open, { exact: false }).closest("button")).toHaveTextContent("Easy");
  expect(screen.getByText(extra, { exact: false }).closest("button")).toHaveTextContent("Trail");
  expect(screen.getAllByText("Lake")).toHaveLength(1);
  fireEvent.click(group.getByRole("button", { name: /Lake/ }));
  expect(screen.getByRole("dialog")).toHaveTextContent("Lake");
});

it.each(["ru", "en"])("saves an owner's choice, reloads and reports conflicts in %s", async locale => {
  const { TrainingWeek } = await import("../components/TrainingWeek");
  await i18n.changeLanguage(locale);
  const writes: object[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/workouts/w/match") && init.method === "PUT") {
      writes.push(JSON.parse(String(init.body)));
      return writes.length === 1 ? new Response(null, { status: 204 }) : Response.json({}, { status: 409 });
    }
    if (!url.includes("/week?")) return Response.json([]);
    return Response.json({ owner: "a", role: "owner", plan: { id: "p", name: "Base" }, blocks: [],
      days: Array.from({ length: 7 }, (_, i) => ({ date: "2026-12-0" + (i+1),
        planned: i ? [] : [{ id: "w", name: "Forest session", sport: "running", status: "planned", version: "v",
          duration_sec: 600, dsl: "10m Z2", choice: { sport: "run", mode: writes.length ? "manual" : "auto",
            revision: writes.length ? "rev" : null } }],
        actual: i ? [] : [{ id: "a", name: "Trail", sport: "run", duration_sec: 600 },
          { id: "b", name: "Ride", sport: "bike", duration_sec: 600 }],
        matches: i || !writes.length ? [] : [{ workout_id: "w", activity_id: "a", manual: true }],
      })) });
  }));
  render(<TrainingWeek athlete="" selectAthlete={() => {}} planId="p" onChanged={() => {}} />);
  const open = async () => fireEvent.click(await screen.findByRole("button", { name: /Forest session/ }));
  await open();
  const select = screen.getByLabelText(locale === "ru" ? "Связь с фактом" : "Activity link");
  expect(within(select).queryByText(/Ride/)).toBeNull();
  fireEvent.change(select, { target: { value: "a" } });
  const save = () => fireEvent.click(screen.getByRole("button", { name: i18n.t("calendar.saveMatch") }));
  save();
  await screen.findByRole("group", { name: locale === "ru" ? "Связано вручную" : "Manual match" });
  expect(writes[0]).toMatchObject({ activity_id: "a", mode: "manual", revision: null, version: "v" });
  await open();
  fireEvent.change(screen.getByLabelText(i18n.t("calendar.activityLink")), { target: { value: "unlinked" } });
  save();
  expect(await screen.findByText(i18n.t("calendar.matchConflict"))).toBeVisible();
  expect(writes[1]).toMatchObject({ mode: "unlinked", revision: "rev" });
});

it("opens a quick plan from today, lets the athlete change day, sport and time, then undo", async () => {
  const { TrainingWeek } = await import("../components/TrainingWeek");
  const { todayIso, isoDayOffset } = await import("../format");
  await i18n.changeLanguage("ru");
  const writes: { path: string; body: unknown }[] = [];
  const today = todayIso();
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    if (init.body) {
      writes.push({ path, body: JSON.parse(String(init.body)) });
      return Response.json({ snapshot_id: "added" });
    }
    if (!path.includes("/week?")) return Response.json([]);
    return Response.json({ owner: "a", role: "owner", plan: { id: "p", name: "Base" },
      blocks: [], days: Array.from({ length: 7 }, (_, i) => ({
        date: isoDayOffset(today, i), planned: [], actual: [],
      })) });
  }));
  history.replaceState(null, "", "/calendar?add=today");
  render(<TrainingWeek athlete="" selectAthlete={() => {}} planId="p" onChanged={() => {}} />);
  const form = within(await screen.findByRole("dialog"));
  expect(form.getByLabelText("День тренировки")).toHaveValue(today);
  fireEvent.change(form.getByLabelText("День тренировки"), { target: { value: isoDayOffset(today, 1) } });
  fireEvent.change(form.getByLabelText("Вид спорта"), { target: { value: "cycling" } });
  fireEvent.change(form.getByLabelText("Время в минутах"), { target: { value: "45" } });
  expect(writes).toHaveLength(0);
  fireEvent.click(form.getByRole("button", { name: "Добавить в план" }));
  fireEvent.click(await screen.findByRole("button", { name: i18n.t("planner.undo") }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[0].body).toMatchObject({ entries: [{ sport: "cycling", date: isoDayOffset(today, 1), dsl: "45m Z2" }] });
  expect(writes[1].path).toMatch(/entries\/added\/undo$/);
  fireEvent.click(screen.getByRole("button", { name: "Запланировать тренировку" }));
  expect(screen.getByRole("dialog")).toBeVisible();
  history.replaceState(null, "", "/");
});

it("shows the scope of a season shift and clears the preview when weeks change", async () => {
  await i18n.changeLanguage("ru");
  const writes: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    if (init.body) writes.push(path);
    if (path.endsWith("/plans")) return Response.json({ plans: [
      { id:"season", name:"Base", start_date:"2000-01-01", end_date:"2099-12-31" },
    ] });
    if (path.includes("preview-shift")) return Response.json({
      changes: [{ workout_id: "a", name: "Парк", from_date: "2026-12-02", to_date: "2026-12-09" }],
    });
    if (path.includes("/week?")) return Response.json({ owner: "a", role: "owner", plan: { id: "season", name: "Base" },
      blocks: [], days: Array.from({ length: 7 }, (_, i) => ({
        date: "2026-12-0" + (i + 1), planned: [], actual: [],
      })) });
    if (path.includes("/calendar/")) return Response.json([]);
    return Response.json({ proposals: [], thresholds: [], workouts: [], recommended: {}, cautions: [], science_cards: [],
      axes: {}, availability: {}, collections: [], science: [] });
  }));
  render(<CalendarAndNavigatorPage hasSession />);
  fireEvent.click(await screen.findByText(i18n.t("planner.planSettings")));
  expect(screen.getByText(/Все запланированные занятия сезона/)).toBeVisible();
  const apply = screen.getByRole("button", { name: "Перенести занятия" });
  expect(apply).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Показать новые даты" }));
  expect(await screen.findByText(/Парк.*2026-12-09/)).toBeVisible();
  expect(apply).toBeEnabled();
  fireEvent.change(screen.getByLabelText(i18n.t("shift.weeks")), {target: {value: "2"}});
  expect(apply).toBeDisabled();
  expect(writes).toHaveLength(1);
});

it.each([
  ["ru", "Создать план вручную", "Настройки плана", "Начните с первого плана"],
  ["en", "Create a plan manually", "Plan settings", "Start with your first plan"],
])("shows a calm empty season state and collapsed plan settings in %s", async (locale, firstAction, settings, title) => {
  await i18n.changeLanguage(locale);
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/calendar/athletes")) return Response.json([]);
    if (path.includes("/calendar/week?")) return Response.json({
      owner: "me", role: "owner", plan: null, blocks: [],
      days: Array.from({ length: 7 }, (_, i) => ({
        date: "2026-12-0" + (i + 1), planned: [], actual: [],
      })),
    });
    if (path.includes("/methodology/navigator")) return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    if (path.includes("/methodology/availability")) return Response.json({ availability: {} });
    if (path.includes("/methodology")) return Response.json({
      locale, axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
      science: [], collections: [],
    });
    if (path.endsWith("/plans")) return Response.json({ plans: [] });
    if (path.includes("/thresholds")) return Response.json({ thresholds: [] });
    return Response.json({ workouts: [], proposals: [] });
  }));
  try {
    render(<CalendarAndNavigatorPage hasSession />);
    const action = await screen.findByRole("button", { name: firstAction });
    expect(action).toBeVisible();
    expect(screen.getByRole("link", { name: i18n.t("calendar.coachCta") })).toHaveAttribute(
      "href",
      "/coach?onboarding=1",
    );
    expect(screen.getByRole("heading", { name: title })).toBeVisible();
    expect(screen.queryByRole("heading", { name: i18n.t("calendar.week") })).toBeNull();

    const settingsPanel = screen.getByText(settings).closest("details")!;
    expect(settingsPanel).not.toHaveAttribute("open");
    expect(screen.getByLabelText(i18n.t("workout.device"))).not.toBeVisible();
    fireEvent.click(settingsPanel.querySelector("summary")!);
    expect(settingsPanel).toHaveAttribute("open");
    expect(screen.getByLabelText(i18n.t("workout.device"))).toBeVisible();

    fireEvent.click(action);
    expect(screen.queryByRole("heading", { name: title })).toBeNull();
    const seasonForm = screen.getByText(i18n.t("calendar.createTitle")).closest("details")!;
    expect(seasonForm).toHaveAttribute("open");
    expect(within(seasonForm).getByLabelText(i18n.t("calendar.name"))).toBeVisible();
  } finally {
    await i18n.changeLanguage("ru");
    vi.unstubAllGlobals();
  }
});

it("keeps the athlete selector available to a coach without a personal season", async () => {
  await i18n.changeLanguage("ru");
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    urls.push(path);
    if (path.endsWith("/calendar/athletes")) return Response.json([{ id: "a1", label: "Athlete A", role: "running" }]);
    if (path.includes("/calendar/week?")) return Response.json({
      owner: path.includes("athlete_id=a1") ? "a1" : "me",
      role: path.includes("athlete_id=a1") ? "running" : "owner",
      plan: path.includes("athlete_id=a1") ? { id: "student", name: "Student base" } : null,
      blocks: [],
      days: Array.from({ length: 7 }, (_, i) => ({
        date: "2026-12-0" + (i + 1), planned: [],
        actual: path.includes("athlete_id=a1") && i === 0
          ? [{ id: "r1", name: "Student run", duration_sec: 1200, sport: "run" }] : [],
      })),
    });
    if (path.includes("/methodology/navigator")) return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    if (path.includes("/methodology/availability")) return Response.json({ availability: {} });
    if (path.includes("/methodology")) return Response.json({
      locale: "ru", axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
      science: [], collections: [],
    });
    if (path.endsWith("/plans")) return Response.json({ plans: [] });
    if (path.includes("/thresholds")) return Response.json({ thresholds: [] });
    return Response.json({ workouts: [], proposals: [] });
  }));
  try {
    render(<CalendarAndNavigatorPage hasSession />);
    const selector = await screen.findByLabelText(i18n.t("calendar.athlete"));
    expect(selector).toBeVisible();
    expect(screen.getByRole("button", { name: "Создать план вручную" })).toBeVisible();
    fireEvent.change(selector, { target: { value: "a1" } });
    expect(await screen.findByText("Student run")).toBeVisible();
    expect(urls.some(p => p.includes("athlete_id=a1"))).toBe(true);
    expect(screen.getByLabelText(i18n.t("calendar.athlete"))).toHaveValue("a1");
  } finally {
    await i18n.changeLanguage("ru");
    vi.unstubAllGlobals();
  }
});

it("opens the first season form for ?add=today without leaving the add parameter", async () => {
  await i18n.changeLanguage("ru");
  const { todayIso } = await import("../format");
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    urls.push(path);
    if (path.endsWith("/calendar/athletes")) return Response.json([]);
    if (path.includes("/calendar/week?")) return Response.json({
      owner: "me", role: "owner", plan: null, blocks: [],
      days: Array.from({ length: 7 }, (_, i) => ({
        date: "2026-12-0" + (i + 1), planned: [], actual: [],
      })),
    });
    if (path.includes("/methodology/navigator")) return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    if (path.includes("/methodology/availability")) return Response.json({ availability: {} });
    if (path.includes("/methodology")) return Response.json({
      locale: "ru", axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
      science: [], collections: [],
    });
    if (path.endsWith("/plans")) return Response.json({ plans: [] });
    if (path.includes("/thresholds")) return Response.json({ thresholds: [] });
    return Response.json({ workouts: [], proposals: [] });
  }));
  history.replaceState(null, "", "/calendar?add=today");
  try {
    render(<CalendarAndNavigatorPage hasSession />);
    await screen.findByText(i18n.t("calendar.createTitle"));
    await waitFor(() => expect(new URLSearchParams(location.search).has("add")).toBe(false));
    const season = screen.getByText(i18n.t("calendar.createTitle")).closest("details")!;
    await waitFor(() => expect(season).toHaveAttribute("open"));
    expect(within(season).getByLabelText(i18n.t("calendar.name"))).toBeVisible();
    expect(within(season).getByLabelText(i18n.t("calendar.start"))).toHaveValue(todayIso());
    expect(urls.some(p => p.includes("/calendar/week?"))).toBe(false);
    expect(screen.queryByRole("dialog")).toBeNull();
  } finally {
    history.replaceState(null, "", "/");
    await i18n.changeLanguage("ru");
    vi.unstubAllGlobals();
  }
});

it("keeps the calendar instead of the empty state when plans fail to load", async () => {
  await i18n.changeLanguage("ru");
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/plans")) return Response.json({ detail: "unavailable" }, { status: 503 });
    if (path.endsWith("/calendar/athletes")) return Response.json([]);
    if (path.includes("/calendar/week?")) return Response.json({
      owner: "me", role: "owner", plan: { id: "fallback", name: "Fallback" }, blocks: [],
      days: Array.from({ length: 7 }, (_, i) => ({
        date: "2026-12-0" + (i + 1), planned: [],
        actual: i ? [] : [{ id: "r1", name: "Fallback week", duration_sec: 900, sport: "run" }],
      })),
    });
    if (path.includes("/methodology/navigator")) return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    if (path.includes("/methodology/availability")) return Response.json({ availability: {} });
    if (path.includes("/methodology")) return Response.json({
      locale: "ru", axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
      science: [], collections: [],
    });
    if (path.includes("/thresholds")) return Response.json({ thresholds: [] });
    return Response.json({ workouts: [], proposals: [] });
  }));
  try {
    render(<CalendarAndNavigatorPage hasSession />);
    expect(await screen.findByText("Fallback week")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Создать план вручную" })).toBeNull();
  } finally {
    await i18n.changeLanguage("ru");
    vi.unstubAllGlobals();
  }
});

it("waits for plans before choosing between the week and the empty season", async () => {
  await i18n.changeLanguage("ru");
  let resolvePlans!: (response: Response) => void;
  const plansResponse = new Promise<Response>((resolve) => { resolvePlans = resolve; });
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    urls.push(path);
    if (path.endsWith("/plans")) return plansResponse;
    if (path.endsWith("/calendar/athletes")) return Response.json([]);
    if (path.includes("/methodology/navigator")) return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    if (path.includes("/methodology/availability")) return Response.json({ availability: {} });
    if (path.includes("/methodology")) return Response.json({
      locale: "ru", axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
      science: [], collections: [],
    });
    if (path.includes("/thresholds")) return Response.json({ thresholds: [] });
    return Response.json({ workouts: [], proposals: [] });
  }));
  try {
    render(<CalendarAndNavigatorPage hasSession />);
    await waitFor(() => expect(urls.some(p => p.endsWith("/plans"))).toBe(true));
    expect(screen.queryByRole("button", { name: "Создать план вручную" })).toBeNull();
    expect(urls.some(p => p.includes("/calendar/week?"))).toBe(false);
    await act(async () => { resolvePlans(Response.json({ plans: [] })); });
    expect(await screen.findByRole("button", { name: "Создать план вручную" })).toBeVisible();
    expect(urls.some(p => p.includes("/calendar/week?"))).toBe(false);
  } finally {
    await i18n.changeLanguage("ru");
    vi.unstubAllGlobals();
  }
});

it("filters plan settings to one tool at a time and restores all tools", async () => {
  await i18n.changeLanguage("ru");
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/plans")) return Response.json({ plans: [] });
    if (path.endsWith("/calendar/athletes")) return Response.json([]);
    if (path.includes("/methodology/navigator")) return Response.json({ recommended: {}, cautions: [], science_cards: [], collections: [] });
    if (path.includes("/methodology/availability")) return Response.json({ availability: {} });
    if (path.includes("/methodology")) return Response.json({
      locale: "ru", axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
      science: [], collections: [],
    });
    if (path.includes("/thresholds")) return Response.json({ thresholds: [] });
    return Response.json({ workouts: [], proposals: [] });
  }));
  try {
    render(<CalendarAndNavigatorPage hasSession />);
    fireEvent.click(await screen.findByText(i18n.t("planner.planSettings")));
    expect(screen.getByText(i18n.t("workout.title"))).toBeVisible();
    expect(screen.getByText(i18n.t("thresholds.title"))).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: i18n.t("planner.tool_thresholds") }));
    expect(screen.getByText(i18n.t("thresholds.title"))).toBeVisible();
    expect(screen.getByText(i18n.t("workout.title"))).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: i18n.t("planner.toolAll") }));
    expect(screen.getByText(i18n.t("workout.title"))).toBeVisible();
  } finally {
    await i18n.changeLanguage("ru");
    vi.unstubAllGlobals();
  }
});
