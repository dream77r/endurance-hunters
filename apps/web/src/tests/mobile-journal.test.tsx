import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import { saveSessionToken } from "../authSession";
import i18n from "../i18n";

const workouts = Array.from({ length: 6 }, (_, i) => ({
  id: String(i), sport: "bike", name: "Ride " + i, start_at: "2026-12-07T08:00:00Z",
  duration_sec: [null, 0, 4500, 30, 600, 900][i], auto_share_blocked: i !== 4, merged_activity_ids: [],
}));

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  saveSessionToken("test", "private-id");
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.includes("/performance")) return Response.json({ samples: 0, pace_sec_km: [], zones_seconds: null, score: null, drift_pct: null });
    if (path.includes("power-peaks")) return Response.json({ windows_sec: [], power_watts: [] });
    if (/recorded-volume|social\/cards|calendar\/athletes/.test(path)) return Response.json([]);
    if (path.includes("calendar/week")) return Response.json({
      owner: "test", role: "owner", plan: null, blocks: [],
      days: Array.from({ length: 7 }, (_, i) => ({ date: "2026-12-0" + (i + 1), actual: [], planned: [] })),
    });
    if (path.includes("methodology/navigator")) return Response.json({
      recommended: { season_structure: "pyramid", intensity_distribution: "pyramidal", workout_focus: "speed" },
      summary: "Example", cautions: [],
    });
    return Response.json({ items: workouts, providers: [], plans: [], proposals: [], thresholds: [], tokens: [],
      axes: {}, collections: [], science: [], availability: {} });
  }));
});
afterEach(() => {
  localStorage.clear();
  history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
});

it("keeps daily links close and limits history without confusing missing times and zero", async () => {
  history.replaceState(null, "", "/settings");
  render(<App />);
  fireEvent.click(await screen.findByRole("tab", { name: i18n.t("settings.navSystem") }));
  fireEvent.click(screen.getByRole("tab", { name: i18n.t("settings.activitiesTitle") }));
  const list = await screen.findByRole("list", { name: "Мои тренировки" });
  expect(screen.queryByText(/private-/)).toBeNull();
  expect(screen.getByRole("link", { name: "Сегодня" })).toBeVisible();
  expect(screen.getByText("Выйти")).not.toBeVisible();
  expect(within(list).getAllByRole("listitem")).toHaveLength(4);
  expect(within(list).getByText("—")).toBeVisible();
  expect(within(list).getByText("0 мин")).toBeVisible();
  expect(within(list).getByText("1 ч 15 мин")).toBeVisible();
  expect(within(list).getByText("30 с")).toBeVisible();
  expect(screen.queryAllByText(/Публикация заблокирована/)).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: /Показать все/ }));
  expect(within(list).getAllByRole("listitem")).toHaveLength(6);
  expect(within(list).getAllByLabelText("Публикация недоступна")).toHaveLength(5);
});

it("shows the selected activity even when there are no measured series", async () => {
  history.replaceState(null, "", "/pro");
  render(<App />);
  fireEvent.click(await screen.findByRole("tab", { name: i18n.t("stats.tabSession") }));
  fireEvent.change(await screen.findByLabelText("Тренировка для разбора"), { target: { value: "2" } });
  expect(await screen.findByText("1 ч 15 мин")).toBeVisible();
  expect(await screen.findByText(/В записи нет замеров/)).toBeVisible();
  expect(document.querySelector("[data-chart]")).toBeNull();
});

it("lets an athlete review a recommendation in the calendar before creating anything", { timeout: 10000 }, async () => {
  history.replaceState(null, "", "/library");
  render(<App />);
  fireEvent.click(await screen.findByRole("tab", { name: i18n.t("methodology.tabNavigator") }));
  fireEvent.click(await screen.findByRole("radio", { name: i18n.t("goal.speed") }));
  fireEvent.click(await screen.findByRole("button", { name: "Подготовить сезон" }));
  expect(location.pathname).toBe("/calendar");
  // The calendar route is lazy-loaded on the first navigation.
  const title = await screen.findByText("Новый сезон", {}, { timeout: 5000 });
  const name = within(title.closest("details")!).getByLabelText("Название");
  expect(name).toBeVisible();
  expect(name).toHaveValue(i18n.t("goal.speed"));
  const form = within(name.closest("form")!);
  expect(form.getByLabelText(i18n.t("calendar.season"))).not.toBeVisible();
  fireEvent.click(form.getByText(i18n.t("calendar.advancedMethodology")));
  const fields = form.getAllByRole("combobox");
  expect(fields.map(e => (e as HTMLSelectElement).value)).toEqual(["speed", "beginner_lt_1y", "pyramid", "pyramidal", "speed"]);
  expect(vi.mocked(fetch).mock.calls.every(([, options]) => !options?.body)).toBe(true);
});

it("opens the chosen history row directly in analysis and explains missing measurements", async () => {
  history.replaceState(null, "", "/settings");
  render(<App />);
  fireEvent.click(await screen.findByRole("tab", { name: i18n.t("settings.navSystem") }));
  fireEvent.click(screen.getByRole("tab", { name: i18n.t("settings.activitiesTitle") }));
  const list = await screen.findByRole("list", { name: "Мои тренировки" });
  fireEvent.click(within(list).getAllByRole("link")[2]);
  expect(await screen.findByLabelText("Тренировка для разбора")).toHaveValue("2");
  expect(location.pathname).toBe("/pro");
  expect(await screen.findByText(/В записи нет замеров/)).toBeVisible();
  fireEvent.click(screen.getByText("Как получить больше показателей"));
  expect(screen.getByText(/датчика мощности/)).toBeVisible();
});

it("updates only today with the saved Garmin key and shows the result outside settings", async () => {
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    if (path.endsWith("/garmin/status")) return Response.json({ personal: true, saved_key: true, extended: true });
    if (options.body) writes.push(JSON.parse(String(options.body)));
    if (path.endsWith("/garmin/personal")) return Response.json({ created: 0, updated: 0, unchanged: 1,
      skipped: 0, workouts: { imported: 1, existing: 0, skipped: 0 }, report_count: 1 });
    return Response.json({ linked: false, providers: [], tokens: [], items: [] });
  }));
  history.replaceState(null, "", "/settings");
  render(<App />);
  const { todayIso } = await import("../format");
  fireEvent.click(await screen.findByRole("button", { name: "Обновить за сегодня" }));
  expect(await screen.findByText(/Тренировки за сегодня обновлены/)).toBeVisible();
  expect(writes).toEqual([{ oldest: todayIso(), newest: todayIso(), extended: true }]);
});

it("opens thresholds directly with visible labels and gives a next step before a shift", async () => {
  history.replaceState(null, "", "/calendar?tool=thresholds");
  render(<App />);
  expect(await screen.findByText(i18n.t("thresholds.value"))).toBeVisible();
  expect(screen.getByText(i18n.t("thresholds.effective"))).toBeVisible();
  expect(screen.getByLabelText(i18n.t("thresholds.metric"))).toHaveValue("threshold_pace_sec_km");
  expect(screen.queryByText(i18n.t("shift.none"))).toBeNull();
});

it("finds file import from another settings tab and opens it without reloading", async () => {
  history.replaceState(null, "", "/settings#profile");
  render(<App />);
  await screen.findByRole("tab", { name: i18n.t("settings.navProfile"), selected: true });
  fireEvent.click(screen.getByText("Ещё"));
  const search = screen.getByRole("searchbox", { name: "Найти раздел или действие" });
  fireEvent.change(search, { target: { value: "GPX" } });
  fireEvent.click(screen.getByRole("link", { name: /Загрузить файл/ }));
  expect(location.hash).toBe("#device-files");
  expect(document.getElementById("device-files")).toBeVisible();
  expect(search.closest("details")).not.toHaveAttribute("open");
});

it("saves running and swimming pace in API units and shows minutes and seconds", async () => {
  const fallback = globalThis.fetch;
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    if (path.endsWith("/thresholds") && init?.body) {
      const data = JSON.parse(String(init.body));
      writes.push(data);
      return Response.json({ ...data, id: String(writes.length) });
    }
    return fallback(path, init);
  });
  history.replaceState(null, "", "/calendar?tool=thresholds");
  render(<App />);
  const metric = await screen.findByLabelText(i18n.t("thresholds.metric"));
  const input = screen.getByLabelText(i18n.t("thresholds.value"));
  const submit = screen.getByText(i18n.t("thresholds.add"));
  for (const value of ["270", "4:60", "0:00"]) {
    fireEvent.change(input, { target: { value } });
    expect(input).toBeInvalid();
    fireEvent.click(submit);
  }
  expect(writes).toHaveLength(0);
  fireEvent.change(input, { target: { value: "4:05" } });
  fireEvent.click(submit);
  expect(await screen.findByText(/^4:05 ·/)).toBeVisible();
  expect(writes[0]).toMatchObject({ metric: "threshold_pace_sec_km", value: 245 });

  const swim = within(metric).getByRole("option", { name: /100 м/ }) as HTMLOptionElement;
  fireEvent.change(metric, { target: { value: swim.value } });
  expect(input).toHaveValue("");
  fireEvent.change(input, { target: { value: "1:45" } });
  fireEvent.click(submit);
  expect(await screen.findByText(/^1:45 /)).toBeVisible();
  expect(writes[1]).toMatchObject({ metric: "css_mps", value: 100 / 105 });
  fireEvent.change(metric, { target: { value: "css_mps" } });
  expect(input).toHaveAttribute("type", "number");
});

it("shows threshold progress, prevents double submits and reports results inside the form", async () => {
  const fallback = globalThis.fetch;
  const pending = Promise.withResolvers<Response>();
  const post = vi.fn().mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json({}, { status: 409 }));
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) =>
    path.endsWith("/thresholds") && init?.body ? post() : fallback(path, init));
  history.replaceState(null, "", "/calendar?tool=thresholds");
  render(<App />);
  const input = await screen.findByLabelText(i18n.t("thresholds.value"), {}, { timeout: 4000 });
  const button = screen.getByText(i18n.t("thresholds.add"));
  const form = button.closest("form")!;
  fireEvent.change(input, { target: { value: "5:45" } });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  expect(button).toHaveTextContent(/Сохраняем/);
  fireEvent.submit(form);
  expect(post).toHaveBeenCalledTimes(1);
  pending.resolve(Response.json({ id: "1", metric: "threshold_pace_sec_km", value: 345,
    effective_from: "2026-12-28", recalculated_workouts: 3 }));
  expect(await within(form).findByText(/Порог сохранён.*3/)).toBeVisible();
  expect(button).toBeEnabled();
  fireEvent.change(input, { target: { value: "5:40" } });
  expect(within(form).queryByText(/Порог сохранён/)).toBeNull();
  fireEvent.click(button);
  expect(await within(form).findByRole("alert")).toHaveTextContent(/уже/);
  expect(input).toHaveValue("5:40");
  expect(button).toBeEnabled();
});
