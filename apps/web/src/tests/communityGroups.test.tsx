import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { CommunityPage } from "../pages/CommunityPage";
import i18n from "../i18n";
import { answer, linked, mockCommunity } from "./communityFixtures";

const group = { id: "north", name: "North", count: 12, role: "member", stats_enabled: false, stats: [], events: [] };
const session = { id: "run", starts_at: "2099-07-01T07:00:00Z", sport: "running", place: "Стадион",
  capacity: 10, count: 5, joined: false, attended: false, participants: [] };
const results = { sport: "running", activities: 2, distance_m: 10000, leaderboard: [
  { alias: "Mia", me: true, distance_m: 5000, activities: 1 },
  { alias: "Rio", me: false, distance_m: 5000, activities: 1 },
] };
const response = { groups: [group], global_enabled: false, global_stats: [], awards: [] };
const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

it("lets a journal member join independently and leave only after reviewing the consequences", async () => {
  let joined = false;
  const requests = mockCommunity("clubs", (path, _, method) => {
    if (path === "groups") return answer({ ...response, groups: [{ ...group, role: joined ? "member" : null }] });
    if (method === "POST") {
      joined = path === "groups/north/join";
      return answer({ ok: true });
    }
  });
  render(<CommunityPage hasSession />);
  await click("Вступить в клуб");
  expect(await screen.findByText("Вы участник")).toBeVisible();
  expect(requests.some(r => r.path === "dashboard")).toBe(false);
  await click("Выйти из клуба");
  expect(joined).toBe(true);
  expect(screen.getByText(/отметки о посещении/)).toBeVisible();
  await click("Подтвердить выход");
  expect(await screen.findByText("Вступить в клуб")).toBeVisible();
  expect(requests.filter(r => r.method === "POST").map(r => r.path)).toEqual(["groups/north/join", "groups/north/leave"]);
});

it("opens a group session from the club and accepts an RSVP, without exposing organizer actions", async () => {
  let joined = false;
  const calls = mockCommunity("clubs", path => {
    if (path === "groups") return answer({ ...response, groups: [{ ...group, events: [{ ...session, joined }] }] });
    if (path === "events/run/join") joined = true;
    if (path === "events/run/leave") joined = false;
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByRole("link", { name: "Групповые тренировки" }));
  expect(location.search).toContain("view=events");
  expect(await screen.findByText(session.place)).toBeVisible();
  expect(screen.queryByText("Назначить тренировку")).toBeNull();
  expect(calls.some(r => r.method === "POST")).toBe(false);
  await click("Записаться");
  await click("Отменить запись");
  await waitFor(() => expect(joined).toBe(false));
  expect(calls.filter(r => r.method === "POST").map(r => r.path)).toEqual(["events/run/join", "events/run/leave"]);
});

it("lets a club owner create a challenge from a local diary without the central account endpoints", async () => {
  let payload: unknown;
  mockCommunity("clubs", (path, data) => {
    if (path === "groups") return answer({ ...response, groups: [{ ...group, role: "owner" }] });
    if (path === "groups/north/challenges") payload = data;
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("Создать челлендж"));
  fill("Челлендж", "Лето");
  fill("Личная цель в метрах", "3000");
  await click("Открыть для участия");
  await waitFor(() => expect(payload).toMatchObject({ name: "Лето", target_m: 3000, sport: "running" }));
  expect(payload).not.toHaveProperty("club");
});

it("sends explicit local times as UTC, and lets only the owner mark an existing participant", async () => {
  const requests = mockCommunity("events", path => {
    if (path === "groups") return answer({ ...response, groups: [{ ...group, role: "owner", events: [
      { ...session, starts_at: "2021-01-02T15:00:00Z", participants: [{ id: "p2", alias: "Rio", attended: false }] },
    ] }] });
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("Назначить тренировку"));
  fill("Место встречи", "North gate");
  fill("Начало по местному времени", "2099-06-10T07:30");
  fill("Лимит участников", "30");
  await click("Создать тренировку");
  expect(requests.find(r => r.path === "groups/north/events")?.body).toEqual({
    sport: "running", place: "North gate", starts_at: new Date("2099-06-10T07:30").toISOString(), capacity: 30,
  });
  fireEvent.click(await screen.findByText("Участники"));
  await click("Отметить посещение");
  expect(requests.find(r => r.path === "events/run/attendance")?.body).toEqual({ profile_id: "p2", attended: true });
});

it("keeps awards private and requires separate opt-ins for club and global statistics", async () => {
  await i18n.changeLanguage("en");
  const requests = mockCommunity("stats", path => {
    if (path === "groups") return answer({ ...response, groups: [{ ...group, stats: [results] }],
      global_stats: [results], awards: ["first_5k", "group_training"] });
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  expect(await screen.findByText("First 5 km")).toBeVisible();
  expect(screen.getByText("Group session")).toBeVisible();
  expect(screen.getByText("Rio")).toBeVisible();
  expect(requests.some(r => r.method === "POST")).toBe(false);
  await click("Include my results worldwide");
  expect(requests.some(r => r.method === "POST")).toBe(false);
  await click("Confirm sharing");
  fireEvent.change(await screen.findByLabelText("Standings"), { target: { value: group.id } });
  await click("Include my club results");
  await click("Confirm sharing");
  expect(requests.filter(r => r.method === "POST")).toEqual([
    { method: "POST", path: "groups/global", body: { enabled: true } },
    { method: "POST", path: "groups/north/stats", body: { enabled: true } },
  ]);
});

it("keeps club opt-in confirmations scoped to their original audience when switching standings", async () => {
  const requests = mockCommunity("stats", path => path === "groups" ? answer(response) : answer({ ok: true }));
  render(<CommunityPage hasSession />);
  await click("Добавить мои результаты в общий зачёт");
  expect(screen.getByText("Разрешить публикацию")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Зачёт"), { target: { value: group.id } });
  expect(screen.queryByText("Разрешить публикацию")).toBeNull();
  expect(requests.filter(r => r.method === "POST")).toHaveLength(0);
});

it("allows creating a club in a linked diary and cancelling a session after confirmation", async () => {
  const requests = mockCommunity("clubs", (path, _, method) => {
    if (path === "groups" && method === "GET") return answer({ ...response,
      groups: [{ ...group, role: "owner", events: [session] }] });
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("Создать клуб"));
  fill("Название клуба", "Вечерняя пробежка");
  await click("Открыть клуб");
  await screen.findByText("Вы создали клуб «Вечерняя пробежка».");
  expect(requests.find(r => r.method === "POST")?.body).toEqual({ name: "Вечерняя пробежка" });
  fireEvent.click(screen.getByRole("link", { name: /Расписание/ }));
  await click("Отменить встречу");
  expect(requests.some(r => r.path.endsWith("/cancel"))).toBe(false);
  await click("Удалить встречу");
  expect(requests.filter(r => r.method === "POST").at(-1)?.path).toBe("events/run/cancel");
});

it("switches an open session from registration to attendance at the start without a refresh", async () => {
  const calls = mockCommunity("events", () => answer({ ...response, groups: [{ ...group, role: "owner",
    events: [{ ...session, participants: [{ id: "p2", alias: "Rio", attended: false }] }] }] }));
  vi.useFakeTimers({ now: Date.parse(session.starts_at) - 500, toFake: ["Date", "setTimeout", "clearTimeout"] });
  try {
    await act(async () => { render(<CommunityPage hasSession />); });
    fireEvent.click(screen.getByText("Участники"));
    expect(screen.getByText("Записаться")).toBeVisible();
    expect(screen.queryByText("Отметить посещение")).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(501); });
    expect(screen.getByText("Отметить посещение")).toBeVisible();
    expect(screen.queryByText("Записаться")).toBeNull();
    expect(calls.map(r => r.path)).toEqual(["status", "groups"]);
  } finally {
    vi.useRealTimers();
  }
});

it("warns when consent withdrawals are pending for both audiences, even while the club server is unavailable", async () => {
  let offline = false;
  mockCommunity("stats", path => {
    if (path === "groups") return offline ? answer({}, 503) : answer({ ...response, global_enabled: true });
    if (path === "groups/global") offline = true;
    return answer({ ok: true, queued: true }, 202);
  }, () => offline ? { ...linked, queued: 2, stats_withdrawals: [null, group.id] } : linked);
  const page = render(<CommunityPage hasSession />);
  await click("Исключить мои результаты");
  await screen.findByRole("alert");
  expect(screen.getByText(/до подтверждения сервером/i)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Исключить мои результаты" })).toBeNull();
  page.unmount();
  render(<CommunityPage hasSession />);
  await screen.findByRole("alert");
  expect(screen.getByText(/до подтверждения сервером/i)).toBeVisible();
});

it("puts an invited club first without joining and points its invite to the hub", async () => {
  const requests = mockCommunity("clubs&group=target", path => path === "groups"
    ? answer({ ...response, groups: [group, { ...group, id: "target", name: "Friends", role: null }] }) : undefined);
  render(<CommunityPage hasSession />);
  await screen.findByText("Friends");
  expect(screen.getAllByRole("article")[0]).toHaveTextContent("Friends");
  fireEvent.click(screen.getByText("Пригласить в клуб"));
  expect(screen.getByLabelText("Пригласить в клуб")).toHaveValue("https://club.example.org/community?view=clubs&group=north");
  expect(requests.filter(r => r.method !== "GET")).toHaveLength(0);
});

it("allows hiding immediately after an unconfirmed opt-in, even without a new dashboard", async () => {
  const requests = mockCommunity("stats", (path, _, method) =>
    path === "groups" ? answer(response) : method === "POST" ? answer({}, 503) : undefined);
  render(<CommunityPage hasSession />);
  await click("Добавить мои результаты в общий зачёт");
  await click("Разрешить публикацию");
  await screen.findByRole("alert");
  expect(screen.queryByText("Ваши результаты не включены в этот зачёт.")).toBeNull();
  await click("Исключить мои результаты");
  expect(requests.filter(r => r.method === "POST").map(r => r.body)).toEqual([{ enabled: true }, { enabled: false }]);
});

it.each([["approval", "По заявке"], ["invite", "По приглашению"]])("creates a restricted club with explicit %s access", async (access, label) => {
  const calls = mockCommunity("clubs", (_, __, method) => method === "GET" ? answer(response) : answer({ ok: true }));
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("Создать клуб"));
  fireEvent.click(screen.getByRole("radio", { name: label }));
  fill("Название клуба", "Парк");
  await click("Создать закрытый клуб");
  expect(calls.find(r => r.method === "POST")?.body).toEqual({ name: "Парк", access });
});

it("submits and cancels an application without joining or revealing member actions", async () => {
  let pending = false;
  const calls = mockCommunity("clubs", path => {
    if (path === "groups") return answer({ ...response, groups: [{ ...group, role: null, access: "approval", pending }] });
    pending = path.endsWith("/request");
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  await click("Подать заявку");
  await click("Отозвать заявку");
  expect(await screen.findByText("Подать заявку")).toBeVisible();
  expect(screen.queryByText(/Расписание/)).toBeNull();
  expect(calls.filter(r => r.method === "POST").map(r => r.path)).toEqual(["groups/north/request", "groups/north/cancel"]);
});

it("previews a hidden club before acceptance, clears a stale preview and keeps the code out of navigation", async () => {
  const code = "a".repeat(24);
  const calls = mockCommunity("clubs", path => path === "groups" ? answer(response)
    : path.endsWith("/preview") ? answer({ id: "s", name: "Тайга" }) : answer({ ok: true }));
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("Ввести код клуба"));
  fill("Код приглашения в клуб", code);
  await click("Проверить код");
  expect(await screen.findByText("Тайга · #s")).toBeVisible();
  expect(location.href).not.toContain(code);
  fill("Код приглашения в клуб", code.toUpperCase());
  expect(screen.queryByText(/Тайга/)).toBeNull();
  await click("Проверить код");
  await click("Вступить в клуб");
  expect(calls.filter(r => r.method === "POST").map(r => r.path)).toEqual([
    "groups/invitations/preview", "groups/invitations/preview", "groups/s/accept",
  ]);
  expect(calls.find(r => r.path.endsWith("/accept"))?.body).toEqual({ code: code.toUpperCase() });
});

it("offers the owner moderation actions scoped to a particular request", async () => {
  const calls = mockCommunity("clubs", path => path === "groups" ? answer({ ...response, groups: [
    { ...group, role: "owner", access: "approval", requests: [{ id: "r1", alias: "Rio" }] },
  ] }) : answer({ ok: true }));
  render(<CommunityPage hasSession />);
  expect(await screen.findByText("Rio")).toBeVisible();
  await click("Принять");
  expect(calls.find(r => r.method === "POST")?.path).toBe("groups/north/requests/r1/approve");
});

it.each([null, "2030-05-01T00:00:00Z"])("clears a consumed or replaced invite on refresh (%s)", async next => {
  let expires: string | null = null;
  const code = "b".repeat(24);
  mockCommunity("clubs", path => {
    if (path === "groups") return answer({ ...response, groups: [
      { ...group, role: "owner", access: "invite", invite_expires_at: expires },
    ] });
    if (path.endsWith("/invite")) { expires = "2030-04-30T00:00:00Z"; return answer({ code, expires_at: expires }); }
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  await click("Получить код");
  expect(await screen.findByDisplayValue(code)).toBeVisible();
  expect(screen.queryByText("Пригласить в клуб")).toBeNull();
  expires = next;
  await click("Обновить");
  await waitFor(() => expect(screen.queryByDisplayValue(code)).toBeNull());
  expect(screen.getByText(next ? "Заменить код" : "Получить код")).toBeVisible();
});

it.each(["stats", "events"])("never substitutes an unrelated audience for a missing %s club", async view => {
  mockCommunity(view + "&group=missing", () => answer(response));
  render(<CommunityPage hasSession />);
  expect(await screen.findByText(/Клуб или заявка больше недоступны/)).toBeVisible();
  expect(screen.queryByText("North")).toBeNull();
  expect(screen.queryByText("Добавить мои результаты в общий зачёт")).toBeNull();
});

it.each(["stats", "events"])("keeps identically named private clubs distinguishable in %s", async view => {
  mockCommunity(view, () => answer({ ...response, groups: ["abcd1234-a", "eeff7788-b"].map(id =>
    ({ ...group, id, access: "invite" })) }));
  render(<CommunityPage hasSession />);
  expect(await screen.findByRole("option", { name: /North.*abcd1234/ })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: /North.*eeff7788/ })).toBeInTheDocument();
});

it("counts confirmed club visits only for the new medals", async () => {
  await i18n.changeLanguage("ru");
  const events = Array.from({ length: 10 }, (_, index) =>
    ({ ...session, id: String(index), starts_at: "2020-01-01T10:00:00Z", attended: index < 5 }));
  mockCommunity("stats", () => answer({ ...response, groups: [{ ...group, events }] }));
  render(<CommunityPage hasSession />);
  expect(await screen.findByRole("button", { name: "Поделиться · В команде" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Поделиться · Завсегдатай" })).toBeNull();
});
