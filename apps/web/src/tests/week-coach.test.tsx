import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { CalendarAndNavigatorPage } from "../pages/CalendarAndNavigatorPage";

beforeEach(async () => { await i18n.changeLanguage("ru"); });
afterEach(() => vi.unstubAllGlobals());

function setup(role = "owner") {
  const writes: { path: string; body: { entries?: object[] } }[] = [];
  const copy = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText: copy } });
  const inbox: object[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    if (options.method === "POST") {
      writes.push({ path, body: JSON.parse(String(options.body || "{}")) });
      return Response.json({ snapshot_id: "batch" });
    }
    if (path.includes("calendar/week?")) return Response.json({
      role, owner: "private-owner", blocks: [],
      plan: { id: "secret-season", name: "Private", start: "2099-05-12", end: "2099-05-16" },
      days: Array.from({ length: 7 }, (_, i) => ({ date: "2099-05-" + (11+i), planned: [],
        actual: i === 2 ? [{ id: "record", name: "Personal route", sport: "bike", duration_sec: 3456 }] : [] })),
    });
    if (path.endsWith("/plans")) return Response.json({ plans: [
      { id: "secret-season", name: "Private", start_date: "2000-01-01", end_date: "2100-01-01" },
    ] });
    return Response.json({ proposals: inbox, workouts: [], thresholds: [], collections: [], science: [], axes: {}, recommended: {}, science_cards: [], cautions: [] });
  }));
  render(<CalendarAndNavigatorPage hasSession />);
  return { copy, writes, inbox };
}

async function coach() {
  fireEvent.click(await screen.findByRole("button", { name: "ИИ-тренер" }));
  return within(screen.getByRole("dialog"));
}

it("shares only the user's request and available dates, previews a chat response, then saves and undoes", async () => {
  const { writes, copy } = setup();
  const dialog = await coach();
  fireEvent.change(dialog.getByLabelText("Задача на неделю"), { target: { value: "Вело и бег" } });
  fireEvent.click(dialog.getByText("Скопировать запрос"));
  const prompt = copy.mock.calls[0][0];
  expect(prompt).toContain("Вело и бег");
  expect(prompt).toContain("2099-05-12");
  expect(prompt).not.toMatch(/secret-season|Private|private-owner|3456|Personal route|2099-05-1[137]/);
  const response = dialog.getByLabelText("Ответ тренера");
  fireEvent.change(response, { target: { value: "2099-05-15 | cycling | 45 | Z2 | Вело\n2099-05-12 | running | 25 | open | Парк" } });
  expect(dialog.getByText("Парк")).toBeVisible();
  expect(writes).toEqual([]);
  fireEvent.click(dialog.getByText("Добавить в план"));
  await waitFor(() => expect(writes[0]?.body.entries).toEqual([
    { date: "2099-05-12", sport: "running", name: "Парк", dsl: "25m open" },
    { date: "2099-05-15", sport: "cycling", name: "Вело", dsl: "45m Z2" },
  ]));
  fireEvent.click(await screen.findByText("Отменить"));
  await waitFor(() => expect(writes[1]?.path).toMatch(/entries\/batch\/undo$/));
});

it("rejects partial, malformed, duplicate, occupied and out-of-season drafts without saving anything", async () => {
  const { writes } = setup();
  const dialog = await coach();
  const valid = "2099-05-12 | swimming | 20 | open | Бассейн";
  for (const bad of ["перезапиши план", valid, valid.replace("-12", "-11"), valid.replace("-12", "-13"),
    valid.replace("-12", "-17"), valid.replace("20 |", "0 |"), valid.replace("open", "Z8"), valid.replace("swimming", "ski")]) {
    fireEvent.change(dialog.getByLabelText("Ответ тренера"), { target: { value: valid + "\n" + bad } });
    expect(dialog.getByRole("alert")).toBeVisible();
    expect(dialog.queryByText("Добавить в план")).toBeNull();
  }
  fireEvent.click(dialog.getByText("Закрыть"));
  expect(writes).toEqual([]);
});

it("finds a newly arrived MCP proposal without leaving the calendar or applying it", async () => {
  const { inbox, copy, writes } = setup();
  const dialog = await coach();
  fireEvent.click(dialog.getByLabelText("Тренер подключён через MCP"));
  fireEvent.click(dialog.getByText("Скопировать запрос"));
  expect(copy.mock.calls[0][0]).toMatch(/plan_week/);
  expect(copy.mock.calls[0][0]).toContain("secret-season");
  inbox.push({ id: "one", plan_id: "secret-season", status: "pending", operation: "plan_week", summary: "Свежий план",
    guardrail_warnings: [], diff_payload: { preview: { after_items: [{ name: "Утро", scheduled_date: "2099-05-12", sport: "cycling", duration_sec: 1500, workout_dsl: "25m Z1" }] } } });
  fireEvent.click(dialog.getByText("Проверить предложения"));
  expect(await screen.findByText("Свежий план")).toBeVisible();
  expect(screen.queryByText(/plan_week/)).toBeNull();
  expect(screen.getByText(/Велосипед · 25 мин · Z1/)).toBeVisible();
  expect(writes).toHaveLength(0);
  fireEvent.click(screen.getByText("Отклонить"));
  await waitFor(() => expect(writes[0].path).toMatch(/proposals\/one\/reject$/));
});

it("keeps the planning assistant out of delegated calendars", async () => {
  setup("head");
  await screen.findByText("Personal route");
  expect(screen.queryByText("ИИ-тренер")).toBeNull();
});
