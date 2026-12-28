import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../i18n";
import { CommunityPage } from "../pages/CommunityPage";
import { clearSessionToken, saveSessionToken } from "../authSession";
import { isoDayOffset, todayIso } from "../format";

const today = todayIso();
const yesterday = isoDayOffset(today, -1);
const goal = {
  id: "walk", name: "Шаги команды", mode: "steps", scope: "group", scoring: "team",
  joined: true, owner: true, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  starts_on: yesterday, ends_on: isoDayOffset(today, 5), participant_count: 2,
  target_value: 500000, progress_value: 17000, my_value: 3500, today_value: 248,
  can_edit_rules: false, can_delete: true,
};

function openGoal(fields = {}, conflict = false) {
  const challenge = { ...goal, ...fields };
  let nickname: string | null = null;
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice("/api/v1".length);
    if (path === "/community/status") return Response.json({ connected: false });
    if (path === "/challenges") return Response.json([]);
    if (path.includes("/contributions?")) {
      const day = path.split("=")[1];
      return Response.json({ day, rows: [
        { me: true, number: 1, nickname, day_value: day === today ? 248 : 3252, total_value: 3500 },
        { me: false, number: 2, nickname: "Оля", day_value: day === today ? 13500 : null,
          total_value: 13500, manual: day === today, has_manual: true },
      ] });
    }
    if (path.endsWith("/nickname")) nickname = JSON.parse(String(init.body)).nickname;
    if (init.method === "DELETE") return new Response(null, { status: conflict ? 409 : 204 });
    if (init.method === "PATCH" && path === "/challenges/walk") Object.assign(challenge, JSON.parse(String(init.body)));
    return Response.json({ challenge, entry: null, leaderboard: [] });
  });
  vi.stubGlobal("fetch", fetcher);
  history.replaceState(null, "", "/community?goal=walk");
  render(<CommunityPage hasSession />);
  return fetcher;
}

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
  clearSessionToken();
  localStorage.clear();
});

it("shows day and total together, flags manual corrections, and lets a participant set a nickname", async () => {
  const fetcher = openGoal({ owner: false });
  const table = await screen.findByRole("table");
  expect(screen.queryByText("Управление")).toBeNull();
  expect(within(table).getByText("248")).toBeVisible();
  expect(within(table).getByText("Оля").closest("tr")).toHaveTextContent(/13\s?500.*вручную/i);
  fireEvent.click(screen.getByLabelText("Предыдущий день"));
  await waitFor(() => expect(screen.getByText("Оля").closest("tr")).toHaveTextContent(/—.*13\s?500/));
  expect(screen.getByLabelText("День челленджа")).toHaveValue(yesterday);
  expect(screen.getByLabelText("Предыдущий день")).toBeDisabled();
  fireEvent.click(screen.getByText("Моё имя в челлендже"));
  fireEvent.change(screen.getByLabelText("Псевдоним"), { target: { value: "  Саша " } });
  fireEvent.click(within(screen.getByLabelText("Псевдоним").closest("form")!).getByText("Сохранить"));
  expect(await screen.findByText("Саша")).toBeVisible();
  expect(fetcher).toHaveBeenCalledWith("/api/v1/challenges/walk/nickname",
    expect.objectContaining({ method: "PATCH", body: '{"nickname":"Саша"}' }));
});

it("keeps contributions and management out of an invitation preview", async () => {
  const fetcher = openGoal({ joined: false, owner: false, my_value: null, progress_value: null });
  expect(await screen.findByText("Участвовать")).toBeVisible();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.queryByText("Управление")).toBeNull();
  expect(fetcher.mock.calls.every(([url]) => !url.includes("contributions"))).toBe(true);
});

it("edits a solo goal in kilometres and timezone and reloads the card without fetching a roster", async () => {
  const fetcher = openGoal({ scope: "personal", scoring: "individual", can_edit_rules: true,
    mode: "mono_sport_distance", target_value: 7500, participant_count: 1, timezone: "America/New_York" });
  fireEvent.click(await screen.findByText("Управление"));
  fireEvent.click(screen.getByText("Редактировать"));
  fireEvent.change(screen.getByLabelText("Название"), { target: { value: "Мой маршрут" } });
  fireEvent.change(screen.getByDisplayValue("7.5"), { target: { value: "8.25" } });
  fireEvent.change(screen.getByLabelText("Часовой пояс"), { target: { value: "Europe/Moscow" } });
  fireEvent.click(screen.getByText("Сохранить"));
  expect(await screen.findByText("Мой маршрут")).toBeVisible();
  const patch = fetcher.mock.calls.find(([, init]) => init.method === "PATCH");
  expect(JSON.parse(String(patch?.[1].body))).toMatchObject({
    name: "Мой маршрут",
    target_value: 8250,
    timezone: "Europe/Moscow",
  });
  expect(fetcher.mock.calls.every(([url]) => !url.includes("contributions"))).toBe(true);
});

it("locks shared rules, asks before deletion, then clears the pin and returns to My challenges", async () => {
  saveSessionToken("test", "one");
  localStorage.setItem("eh.challengePins.one", JSON.stringify(["/community?goal=walk", "/community?goal=other"]));
  const fetcher = openGoal();
  fireEvent.click(await screen.findByText("Управление"));
  fireEvent.click(screen.getByText("Редактировать"));
  expect(screen.getByLabelText("Название")).toBeVisible();
  expect(screen.queryByLabelText("Начало")).toBeNull();
  fireEvent.click(screen.getByText("Отмена"));
  fireEvent.click(screen.getByText("Удалить челлендж"));
  expect(screen.getByText(/Удалить «Шаги команды»/)).toBeVisible();
  fireEvent.click(screen.getByText("Отмена"));
  expect(fetcher.mock.calls.some(([,init]) => init.method === "DELETE")).toBe(false);
  fireEvent.click(screen.getByText("Удалить челлендж"));
  fireEvent.click(screen.getByText("Удалить"));
  await waitFor(() => expect(location.search).toBe(""));
  expect(fetcher).toHaveBeenCalledWith("/api/v1/challenges/walk", expect.objectContaining({ method: "DELETE" }));
  expect(localStorage.getItem("eh.challengePins.one")).toBe('["/community?goal=other"]');
});

it("keeps the card open and explains a deletion conflict", async () => {
  openGoal({}, true);
  fireEvent.click(await screen.findByText("Управление"));
  fireEvent.click(screen.getByText("Удалить челлендж"));
  fireEvent.click(screen.getByText("Удалить"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/обновите/i);
  expect(location.search).toBe("?goal=walk");
});

it("updates the generated title after clearing and retyping the target", async () => {
  const fetcher = openGoal({ name: "Шаги · 500\u00a0000 шагов", can_edit_rules: true, participant_count: 1 });
  fireEvent.click(await screen.findByText("Управление"));
  fireEvent.click(screen.getByText("Редактировать"));
  const target = screen.getByDisplayValue("500000");
  fireEvent.change(target, { target: { value: "" } });
  fireEvent.change(target, { target: { value: "30000" } });
  const form = target.closest("form")!;
  fireEvent.click(within(form).getByText("Сохранить"));
  await waitFor(() => expect(fetcher.mock.calls.some(([,init]) => init.method === "PATCH")).toBe(true));
  const patch = fetcher.mock.calls.find(([,init]) => init.method === "PATCH");
  expect(JSON.parse(String(patch?.[1].body))).toMatchObject({ target_value: 30000, name: "Шаги · 30\u00a0000 шагов" });
});

it("shows the last date of a finished challenge and protects an issued reward", async () => {
  openGoal({ scope: "club", scoring: "individual", mode: "workouts", rank: 1,
    ends_on: yesterday, can_delete: false, reward_type: "certificate" });
  await screen.findByRole("table");
  expect(screen.getByLabelText("День челленджа")).toHaveValue(yesterday);
  expect(screen.getByLabelText("Следующий день")).toBeDisabled();
  fireEvent.click(screen.getByText("Управление"));
  expect(screen.getByText(/Призы уже выданы/)).toBeVisible();
  expect(screen.queryByText("Удалить челлендж")).toBeNull();
});
