import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TrainingWeek, type Week } from "../components/TrainingWeek";
import { isoDayOffset } from "../format";
import i18n from "../i18n";

const source = "2026-11-23";
const target = "2026-12-14";
const bike = { id: "b", name: "Hills", duration_sec: 5701, sport: "bike" };
const swim = { id: "s", name: "Pool", duration_sec: 1320, sport: "swim" };
const run = { id: "r", name: "Park", duration_sec: 1200, sport: "run" };
function makeWeek(monday: string): Week {
  return { owner: "me", role: "owner", plan: { id: "season", name: "Base", start: target, end: "2027-01-10" },
    blocks: [], days: Array.from({ length: 7 }, (_, i) =>
      ({ date: isoDayOffset(monday, i), planned: [], actual: [], matches: [] })) };
}

function setup(week: Week, previewFails = false) {
  const writes: { path: string; body: { entries?: object[] } }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    if (options.body) {
      writes.push({ path, body: JSON.parse(String(options.body)) });
      return Response.json({ snapshot_id: "batch" });
    }
    if (!path.includes("/week?")) return Response.json([]);
    const date = new URL(path, "https://example.org").searchParams.get("date")!;
    if (date === source) return Response.json(week);
    if (previewFails) return new Response(null, { status: 503 });
    return Response.json(makeWeek(date));
  }));
  render(<TrainingWeek athlete="" planId="season" initialDate={source} onChanged={() => {}} selectAthlete={() => {}} />);
  return writes;
}

async function openCopy() {
  const copy = await screen.findByRole("button", { name: i18n.t("planner.copyWeek") });
  expect(copy).toBeEnabled();
  fireEvent.click(copy);
  return within(screen.getByRole("dialog"));
}

beforeEach(async () => { await i18n.changeLanguage("ru"); });
afterEach(() => vi.unstubAllGlobals());

it("copies a recorded week from before the season, preserves weekdays and seconds and undoes one batch", async () => {
  const week = makeWeek(source);
  week.days[1].actual.push(bike);
  week.days[2].actual.push(run, swim);
  const writes = setup(week);
  const dialog = await openCopy();
  expect(screen.getByText("Выполнено: 3")).toBeVisible();
  expect(dialog.getByText(/без интервалов/)).toBeVisible();
  expect(dialog.getAllByRole("checkbox")).toHaveLength(3);
  const date = dialog.getByLabelText("Неделя назначения");
  expect((date as HTMLInputElement).value >= target).toBe(true);
  fireEvent.change(date, { target: { value: "2026-12-16" } });
  const submit = dialog.getByRole("button", { name: "Добавить в план" });
  await waitFor(() => expect(submit).toBeEnabled());
  expect(writes).toHaveLength(0);
  fireEvent.click(submit);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0].body.entries).toEqual([
    { date: "2026-12-15", name: "Hills", sport: "cycling", dsl: "5701s open" },
    { date: "2026-12-16", name: "Park", sport: "running", dsl: "1200s open" },
    { date: "2026-12-16", name: "Pool", sport: "swimming", dsl: "1320s open" },
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "Отменить" }));
  await waitFor(() => expect(writes[1]?.path).toBe("/api/v1/calendar/me/plans/season/entries/batch/undo"));
});

it("keeps the original plan structure, avoids matched duplicates and lets the owner add extra recordings", async () => {
  await i18n.changeLanguage("en");
  const week = makeWeek(source);
  week.plan!.start = source;
  week.days[1].planned.push({ ...bike, id: "plan", sport: "cycling", status: "planned", version: "v", dsl: "5x (4m Z4 / 2m Z1)" });
  week.days[1].actual.push(bike, swim);
  week.days[1].matches = [{ workout_id: "plan", activity_id: bike.id }];
  const writes = setup(week);
  const dialog = await openCopy();
  const rows = dialog.getAllByRole("checkbox");
  expect(rows).toHaveLength(2);
  expect(rows[0]).toBeChecked();
  expect(rows[1]).not.toBeChecked();
  fireEvent.click(rows[1]);
  fireEvent.change(dialog.getByLabelText("Destination week"), { target: { value: source } });
  const submit = dialog.getByRole("button", { name: "Add to plan" });
  expect(submit).toBeDisabled();
  fireEvent.change(dialog.getByLabelText("Destination week"), { target: { value: target } });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  await waitFor(() => expect(writes[0]?.body.entries).toEqual([
    { source: "plan", version: "v", date: "2026-12-15" },
    { name: "Pool", sport: "swimming", dsl: "1320s open", date: "2026-12-15" },
  ]));
});

it("explains missing times and requires a choice for an unknown sport", async () => {
  const week = makeWeek(source);
  week.days[1].actual.push({ ...bike, duration_sec: null }, { ...swim, duration_sec: 0 }, { ...run, sport: "unknown" });
  const writes = setup(week);
  const dialog = await openCopy();
  const submit = dialog.getByRole("button", { name: "Добавить в план" });
  expect(submit).toBeDisabled();
  expect(dialog.getAllByText("Нет длительности для плана")).toHaveLength(2);
  fireEvent.change(dialog.getByRole("combobox"), { target: { value: "running" } });
  await waitFor(() => expect(submit).toBeEnabled());
  fireEvent.click(submit);
  await waitFor(() => expect(writes[0]?.body.entries).toHaveLength(1));
});

it("does not write on a failed preview", async () => {
  const week = makeWeek(source);
  week.days[1].actual.push(bike);
  const writes = setup(week, true);
  const dialog = await openCopy();
  expect(await dialog.findByText(i18n.t("common.error"))).toBeVisible();
  expect(dialog.getByRole("button", { name: "Добавить в план" })).toBeDisabled();
  expect(writes).toEqual([]);
});
