import { fireEvent, render, screen, within, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../i18n";
import { CommunityPage } from "../pages/CommunityPage";
import { todayIso, isoDayOffset } from "../format";
import { clearSessionToken, saveSessionToken } from "../authSession";

const today = todayIso();
const base = {
  id: "a", name: "Летняя прогулка", mode: "step_days", scope: "personal", scoring: "individual",
  joined: true, owner: true, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  starts_on: today, ends_on: isoDayOffset(today, 6), participant_count: 1,
  target_value: 7, daily_target: 10000, progress_value: 4, my_value: 4, today_value: 7420,
};
const active = Array.from({ length: 6 }, (_, i) => ({
  ...base, name: "Цель " + (i + 1), id: String(i + 1), scope: i < 2 ? "personal" : "group",
  scoring: i === 5 ? "team" : "individual",
}));
afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
  clearSessionToken();
  localStorage.clear();
});

function setup(items: object[], respond?: (path: string, body: unknown) => unknown) {
  const request = vi.fn(async (url: string, init: RequestInit) => {
    const path = url.slice("/api/v1".length);
    if (path === "/community/status") return Response.json({ connected: false, hub: false });
    if (path === "/challenges" && !init.body) return Response.json(items);
    return Response.json(respond?.(path, init.body && JSON.parse(String(init.body))) ?? []);
  });
  vi.stubGlobal("fetch", request);
  history.replaceState(null, "", "/community");
  return request;
}

it("separates two personal and four group challenges, open invitations and history", async () => {
  setup([...active, { ...base, id: "past", name: "Вчера", ends_on: isoDayOffset(today, -1) },
    { ...base, id: "new", scope: "club", joined: false, name: "Январский старт" }]);
  render(<CommunityPage hasSession />);
  expect(await screen.findByText("Мои (6)")).toBeVisible();
  expect(screen.getAllByRole("progressbar")).toHaveLength(6);
  expect(screen.queryByText("Вчера")).toBeNull();
  expect(screen.queryByText("Январский старт")).toBeNull();
  fireEvent.click(screen.getByText("Групповые (4)"));
  expect(screen.getAllByRole("progressbar")).toHaveLength(4);
  expect(screen.queryByText("Цель 1")).toBeNull();
  fireEvent.click(screen.getByText("Личные (2)"));
  expect(screen.getAllByRole("progressbar")).toHaveLength(2);
  fireEvent.click(screen.getByText("Завершённые"));
  expect(screen.getByText("Вчера")).toBeVisible();
  fireEvent.click(screen.getByText("Найти"));
  expect(screen.getByText("Январский старт")).toBeVisible();
});

it("creates a personal step goal with defaults and no club, then asks before enabling invites", async () => {
  let posted: unknown;
  let group = false;
  const request = setup([], (path, body) => {
    if (path === "/challenges") { posted = body; return base; }
    if (path === "/challenges/a/invite") group = true;
    return { challenge: group ? { ...base, scope: "group" } : base, leaderboard: [], entry: {} };
  });
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("+ Создать"));
  fireEvent.click(screen.getByText("Для себя"));
  fireEvent.click(screen.getByText("Больше ходить"));
  fireEvent.click(screen.getByText("Создать челлендж"));
  await waitFor(() => expect(posted).toMatchObject({ scope: "personal", mode: "step_days",
    starts_on: today, ends_on: isoDayOffset(today, 6), daily_target: 8000, target_value: 7 }));
  fireEvent.click(await screen.findByText("Пригласить друзей"));
  expect(group).toBe(false);
  fireEvent.click(screen.getByText("Открыть для друзей"));
  expect(await screen.findByDisplayValue(location.origin + "/community?goal=a")).toBeVisible();
  expect(request.mock.calls.some(([path]) => path.includes("/clubs"))).toBe(false);
});

it("keeps pinned challenges first on Today and hides an empty list", async () => {
  saveSessionToken("test", "one");
  setup(active, () => ({ challenge: active[5], leaderboard: [], entry: {} }));
  const page = render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("Цель 6"));
  fireEvent.click(await screen.findByText("Закрепить на «Сегодня»"));
  page.unmount();
  const { TodayChallenges } = await import("../pages/community/TodayChallenges");
  const widget = render(<TodayChallenges />);
  const section = await screen.findByRole("region", { name: "Челленджи" });
  expect(within(section).getAllByRole("progressbar")).toHaveLength(3);
  expect(within(section).getAllByRole("link").find(link => link.textContent?.includes("Цель"))).toHaveTextContent("Цель 6");
  widget.unmount();
  setup([]);
  render(<TodayChallenges />);
  await waitFor(() => expect(fetch).toHaveBeenCalled());
  expect(screen.queryByRole("region")).toBeNull();
});

it("shows daily step progress without changing the number of days earned", async () => {
  setup([base], () => ({ challenge: base, entry: {}, leaderboard: [] }));
  render(<CommunityPage hasSession />);
  const bar = await screen.findByRole("progressbar");
  expect(bar).toHaveAttribute("aria-valuenow", "74");
  expect(screen.queryByText("Все (1)")).toBeNull();
  fireEvent.click(screen.getByText(base.name));
  expect(await screen.findByText(/4 из 7/)).toBeVisible();
  expect(screen.getByText(/Осталось шагов/)).toHaveTextContent(/2\s?580/);
});

it("resets team scoring when returning to a personal template, and sends sleep in minutes", async () => {
  let posted: unknown;
  setup([], (path, body) => {
    if (path === "/challenges") posted = body;
    return path === "/challenges" ? base : { challenge: base, entry: {}, leaderboard: [] };
  });
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("Найти"));
  fireEvent.click(screen.getByText("Лучше спать"));
  fireEvent.click(screen.getByText("Вместе с другими"));
  fireEvent.click(screen.getByText("Вместе к цели"));
  fireEvent.click(screen.getByText(/← Вместе с другими/));
  fireEvent.click(screen.getByText("Для себя"));
  fireEvent.click(screen.getByText("Создать челлендж"));
  await waitFor(() => expect(posted).toMatchObject({
    scope: "personal", scoring: "individual", mode: "sleep", daily_target: 480,
  }));
});

it("merges network and diary groups, but keeps their detail routes and permissions separate", async () => {
  const linked = { connected: true, profile: { id: "me" }, server: "https://club.example.org" };
  const request = vi.fn(async (url: string) => {
    if (url.endsWith("/status")) return Response.json(linked);
    if (url.endsWith("/dashboard")) return Response.json({ profile: linked.profile, challenges: [{
      ...base, name: "Поездка клуба", sport: "cycling", my_m: 500, target_m: 2000, leaderboard: [],
    }] });
    return Response.json([base]);
  });
  vi.stubGlobal("fetch", request);
  render(<CommunityPage hasSession />);
  expect((await screen.findByText("Поездка клуба")).closest("a")).toHaveAttribute("href", "/community?challenge=a");
  expect(screen.getByText(base.name).closest("a")).toHaveAttribute("href", "/community?goal=a");
  expect(request.mock.calls.every(([url]) => url.startsWith("/api/v1/"))).toBe(true);
});

it("creates an outdoor team challenge for a diary club, converting minutes to seconds", async () => {
  let posted: unknown;
  setup([], (path, body) => {
    if (path === "/clubs") return [{ owner: true, name: "Парк", id: "park", timezone: "UTC" }];
    if (path === "/challenges") { posted = body; return base; }
    return { challenge: base, entry: {}, leaderboard: [] };
  });
  history.replaceState(null, "", "/community?create=club&club=park");
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("Вместе к цели"));
  fireEvent.change(screen.getByLabelText("Что считаем"), { target: { value: "moving_time" } });
  fireEvent.click(screen.getByText("Дополнительные настройки"));
  fireEvent.click(screen.getByLabelText("Разрешить зал"));
  fireEvent.click(screen.getByText("Создать челлендж"));
  await waitFor(() => expect(posted).toMatchObject({
    scope: "club", scoring: "team", mode: "moving_time", club_id: "park", target_value: 9000,
    indoor_allowed: false, timezone: "UTC",
  }));
});
