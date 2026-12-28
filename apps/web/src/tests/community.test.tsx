import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import App from "../App";
import { clearSessionToken, saveSessionToken } from "../authSession";
import { extensions } from "../extensions";
import i18n from "../i18n";
import { CommunityPage } from "../pages/CommunityPage";
import { parseRoute } from "../router";

const profile = { id: "p1", alias: "Mia" };
const status = { server: "https://club.example.org", connected: false, hub: false, pending: false, queued: 0, profile: null };
const candidate = { id: "a1", fingerprint: "7".repeat(64), day: "2027-01-01", distance_m: 5000, status: "available", sport: "running" };
const event = { id: "c1", club: "North", name: "Зимний старт", starts_on: "2027-01-01", ends_on: "2027-01-07",
  timezone: "UTC", sport: "running", target_m: 5000, joined: false, total_m: 19000, my_m: 0, earned: false,
  leaderboard: [], contributions: [] };
const board = { profile, challenges: [event] };
const delivery = { ...candidate, challenge_id: event.id, club: event.club, name: event.name,
  start_at: "2027-01-01T07:13:00Z", status: "queued" };
const answer = (value: unknown, code = 200) => Response.json(value, { status: code });

function api(respond: (url: string, body: unknown, method?: string) => Response) {
  const fetch = vi.fn(async (path: string, init: RequestInit) =>
    respond(path.slice("/api/v1/".length), init.body && JSON.parse(String(init.body)), init.method));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

// Connection, consent and withdrawal controls live in the network view.
beforeEach(() => history.replaceState(null, "", "/community?network=1"));
afterEach(() => { vi.unstubAllGlobals(); history.replaceState(null, "", "/"); });

it("keeps community private, and never contacts a remote service from the browser", async () => {
  expect(parseRoute("/community")).toEqual({ name: "community" });
  const fetch = api(() => answer({ ...status, server: null }));
  const page = render(<CommunityPage hasSession={false} />);
  expect(screen.getByText(i18n.t("common.loginRequired"))).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
  page.rerender(<CommunityPage hasSession />);
  expect(await screen.findByText(/COMMUNITY_URL/)).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls[0][0]).toBe("/api/v1/community/status");
});

it("links a self-hosted diary only after approval and handles a pending claim", async () => {
  let connected = false;
  let pending = false;
  let approved = false;
  const fetch = api((path) => {
    if (path === "community/status") return answer({ ...status, connected, pending, profile: connected ? profile : null });
    if (path === "community/connect") {
      pending = true;
      return answer({ user_code: "ABCD123456", expires_in: 600 });
    }
    if (path === "community/claim") {
      if (!approved) return answer({}, 409);
      connected = true;
      pending = false;
      return answer({ ok: true });
    }
    return answer(board);
  });
  render(<CommunityPage hasSession />);
  fireEvent.change(await screen.findByLabelText("Название устройства"), { target: { value: "Дом" } });
  fireEvent.click(screen.getByRole("button", { name: "Получить код" }));
  expect(await screen.findByText("ABCD123456")).toBeVisible();
  expect(screen.getByRole("link", { name: /club.example.org/ })).toHaveAttribute("href", "https://club.example.org/community");
  expect(fetch.mock.calls.every(([path]) => path.startsWith("/api/v1/community/"))).toBe(true);
  fireEvent.click(screen.getByText("Я подтвердил код"));
  expect(await screen.findByRole("alert")).toHaveTextContent(/ещё не подтверждён/);
  approved = true;
  fireEvent.click(screen.getByText("Я подтвердил код"));
  expect(await screen.findByText("Зимний старт")).toBeVisible();
  expect(screen.queryByText("ABCD123456")).toBeNull();
});

it("requires a separate preview per workout, refreshes the ranking and confirms withdrawal", async () => {
  let joined = false, sent = false, withdrawn = false;
  const fetch = api((path, body, method) => {
    if (path === "community/status") return answer({ ...status, connected: true, profile });
    if (path === "community/dashboard") return answer({ profile, challenges: [{ ...event, joined, earned: sent,
      total_m: sent ? 24000 : 19000, my_m: sent ? 5000 : 0,
      leaderboard: sent ? [{ alias: "Mia", distance_m: 5000, me: true }] : [],
      contributions: sent ? [candidate] : [],
    }] });
    if (path.endsWith("/join")) joined = true;
    if (path.endsWith("/candidates")) return answer({ activities: [
      { ...candidate, status: sent ? "sent" : withdrawn ? "withdrawn" : "available" },
    ] });
    if (path.endsWith("/share")) {
      expect(body).toEqual({ activity_id: "a1", consent: true, fingerprint: candidate.fingerprint,
        day: candidate.day, distance_m: 5000 });
      sent = true;
    }
    if (path === "community/challenges/c1/contributions/" + candidate.fingerprint && method === "DELETE") {
      withdrawn = true;
      sent = false;
    }
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByRole("button", { name: "Участвовать" }));
  fireEvent.click(await screen.findByRole("button", { name: "Мои тренировки" }));
  fireEvent.click(await screen.findByRole("button", { name: "Зачесть" }));
  expect(screen.getByText(/GPS/)).toBeVisible();
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/share"))).toBe(false);
  fireEvent.click(screen.getByText("Разрешить и отправить"));
  expect(await screen.findByText("Цель достигнута")).toBeVisible();
  expect(screen.getByText("24 км")).toBeVisible();
  fireEvent.click(await screen.findByRole("button", { name: "Отозвать" }));
  expect(sent).toBe(true);
  fireEvent.click(screen.getByText("Отозвать результат"));
  expect(await screen.findByText("Отозвано")).toBeVisible();
  expect(screen.queryByText("Цель достигнута")).toBeNull();
  expect(withdrawn).toBe(true);
});

it("allows an existing hub athlete to approve codes manually and revoke a diary", async () => {
  await i18n.changeLanguage("en");
  let active = false;
  const fetch = api((path, body, method) => {
    if (path === "community/status") return answer({ ...status, server: null, hub: true });
    if (path === "community-hub/account") return answer({ profile, devices: active
      ? [{ id: "device", label: "Tablet", created_at: "2027-01-01" }] : [] });
    if (path === "community/dashboard") return answer(board);
    if (path === "community-hub/approve" && method === "POST") {
      expect(body).toEqual({ user_code: "ABCD123456" });
      active = true;
    }
    if (path === "community-hub/devices/device" && method === "DELETE") active = false;
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("Linked journals"));
  fireEvent.change(screen.getByLabelText("Code from another journal"), { target: { value: "abcd123456" } });
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/approve"))).toBe(false);
  fireEvent.click(screen.getByText("Allow access"));
  expect(await screen.findByText("Tablet")).toBeVisible();
  fireEvent.click(screen.getByText("Revoke access"));
  await waitFor(() => expect(screen.queryByText("Tablet")).toBeNull());
  expect(active).toBe(false);
});

it("keeps queued withdrawals visible through an outage and flags conflicting duplicates", async () => {
  let offline = false;
  const other = { ...candidate, fingerprint: "8".repeat(64), status: "rejected" };
  api((path, _, method) => {
    if (path === "community/status") return answer({ ...status, connected: true, profile, queued: Number(offline) });
    if (path === "community/dashboard") return offline ? answer({}, 503) : answer({ profile, challenges: [
      { ...event, joined: true, contributions: [candidate] },
    ] });
    // Only the remote diary has the original workout.
    if (path.endsWith("/candidates")) return offline ? answer({}, 503) : answer({ activities: [other] });
    if (method === "DELETE") {
      offline = true;
      return answer({ ok: true, queued: true }, 202);
    }
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByRole("button", { name: "Мои тренировки" }));
  expect(await screen.findByText(/Не зачтено/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Отозвать" }));
  fireEvent.click(screen.getByText("Отозвать результат"));
  expect(await screen.findByText("Ожидает отзыва")).toBeVisible();
  expect(await screen.findByRole("alert")).toHaveTextContent(/недоступен/);
  expect(screen.getByText(/В очереди изменений/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Отозвать" })).toBeNull();
});

it("declares a pseudonym before accessing the hub and previews an open challenge", async () => {
  let created = false;
  let posted: unknown;
  const fetch = api((path, body) => {
    if (path === "community/status") return answer({ ...status, server: null, hub: true });
    if (path === "community-hub/account") return answer({ profile: created ? profile : null, devices: [] });
    if (path === "community/dashboard") return answer(board);
    if (path === "community-hub/profile") {
      expect(body).toEqual({ alias: profile.alias });
      created = true;
    }
    if (path === "community/groups") return answer({ groups: [{ id: "north", role: "owner", name: "North", count: 1 }] });
    if (path === "community/groups/north/challenges") posted = body;
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  fireEvent.change(await screen.findByLabelText("Ваше имя в сообществе"), { target: { value: profile.alias } });
  expect(fetch.mock.calls.some(([path]) => path.endsWith("/dashboard"))).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Создать профиль сообщества" }));
  fireEvent.click(await screen.findByRole("link", { name: /Создать челлендж/ }));
  fireEvent.click(await screen.findByText("Создать челлендж"));
  const type = (text: string, value: string) => fireEvent.change(screen.getByLabelText(text), { target: { value } });
  type("Челлендж", "New");
  type("Личная цель в метрах", "1500");
  fireEvent.click(screen.getByRole("button", { name: "Открыть для участия" }));
  expect(await screen.findByText("Челлендж добавлен в общий список.")).toBeVisible();
  expect(posted).toEqual(expect.objectContaining({ name: "New", sport: "running", target_m: 1500 }));
});

it("opens Community from More independently of optional session extensions", async () => {
  const session = vi.fn(() => null);
  const previous = extensions.Session;
  extensions.Session = session;
  history.replaceState(null, "", "/community");
  saveSessionToken("test-session", "athlete");
  api(path => {
    if (path === "profile") return answer({ id: "athlete", auth_method: "email" });
    if (path === "challenges") return answer([]);
    if (path === "community/status") return answer({ ...status, connected: true, profile });
    if (path === "community/dashboard") return answer(board);
    return answer({});
  });
  try {
    render(<App />);
    fireEvent.click(await screen.findByText("Найти"));
    await screen.findByText(event.name);
    fireEvent.click(screen.getByText("Ещё"));
    expect(screen.getByRole("link", { name: "Сообщество" })).toHaveAttribute("href", "/community");
    expect(session).not.toHaveBeenCalled();
  } finally {
    extensions.Session = previous;
    clearSessionToken();
    history.replaceState(null, "", "/");
  }
});

it("drops the board immediately when a diary loses access", async () => {
  let revoked = false, disconnected = false;
  api((path, _, method) => {
    if (path === "community/status") return answer(disconnected ? status : { ...status, connected: true, profile });
    if (path === "community/dashboard") return revoked ? answer({}, 403) : answer(board);
    if (path === "community/connection" && method === "DELETE") {
      disconnected = true;
      return answer({ ok: true, manual_withdrawal: true });
    }
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  await screen.findByText(event.name);
  revoked = true;
  fireEvent.click(screen.getByText("Обновить"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Доступ к сообществу отозван");
  expect(screen.queryByText(event.name)).toBeNull();
  const checkWarning = () => {
    expect(screen.getByRole("link", { name: /club.example.org/ })).toHaveAttribute("href", status.server + "/community");
    expect(screen.getByText(/Завершите отзыв/)).toBeVisible();
  };
  checkWarning();
  fireEvent.click(screen.getByText("Подключение дневника"));
  fireEvent.click(screen.getByText("Отключить дневник"));
  expect(await screen.findByText("Дневник отключён.")).toBeVisible();
  checkWarning();
});

it("can withdraw a specific queued result after reloading offline without a board", async () => {
  let withdrawn = false;
  api((path, _, method) => {
    if (path === "community/status") return answer({ ...status, connected: true, profile, queued: 2,
      deliveries: [withdrawn ? { ...delivery, status: "withdrawing" } : delivery, {
        challenge_id: "c2", fingerprint: delivery.fingerprint, status: "withdrawing", club: null,
        name: null, sport: null, day: null, start_at: null, distance_m: null,
      }] });
    if (path === "community/challenges/c1/contributions/" + delivery.fingerprint && method === "DELETE") {
      withdrawn = true;
      return answer({ ok: true, queued: true }, 202);
    }
    return answer({}, 503);
  });
  render(<CommunityPage hasSession />);
  await screen.findByRole("alert");
  expect(screen.getByText(/Зимний старт/)).toBeVisible();
  expect(screen.getByText("Ожидает отзыва")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Отозвать" }));
  expect(withdrawn).toBe(false);
  fireEvent.click(screen.getByText("Отозвать результат"));
  await waitFor(() => expect(screen.getAllByText("Ожидает отзыва")).toHaveLength(2));
  expect(withdrawn).toBe(true);
  expect(screen.queryByRole("button", { name: "Отозвать" })).toBeNull();
});

it("keeps the current board through 503, then clears the board and pending confirmation on profile change", async () => {
  let offline = false, switched = false;
  api(path => {
    if (path === "community/status") return answer({ ...status, connected: true,
      profile: switched ? { id: "p2", alias: "Leo" } : profile, queued: 1, deliveries: [delivery] });
    if (path === "community/dashboard") return offline ? answer({}, 503) : answer(board);
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  await screen.findByText("Личная цель", { exact: false });
  offline = true;
  fireEvent.click(screen.getByText("Обновить"));
  await screen.findByRole("alert");
  expect(screen.getByRole("heading", { name: event.name })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Отозвать" }));
  expect(screen.getByText("Отозвать результат")).toBeVisible();
  switched = true;
  fireEvent.click(screen.getByText("Повторить"));
  expect(await screen.findByText("Leo")).toBeVisible();
  expect(screen.queryByRole("heading", { name: event.name })).toBeNull();
  expect(screen.queryByText("Отозвать результат")).toBeNull();
});

it("shows local start times and lets the athlete pick between conflicting recordings sharing a fingerprint", async () => {
  const second = { ...delivery, id: "a2", distance_m: 5200 };
  const evening = { ...delivery, id: "a3", start_at: "2027-01-01T17:45:00Z", fingerprint: "9".repeat(64) };
  let sent: unknown;
  api((path, body) => {
    if (path === "community/status") return answer({ ...status, connected: true, profile });
    if (path === "community/dashboard") return answer({ profile, challenges: [{ ...event, joined: true }] });
    const twin = { ...delivery, id: "a4" };
    if (path.endsWith("/candidates")) return answer({ activities: [delivery, second, evening, twin]
      .map(row => ({ ...row, status: "available" })) });
    if (path.endsWith("/share")) sent = body;
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByRole("button", { name: "Мои тренировки" }));
  const choices = await screen.findAllByRole("button", { name: "Зачесть" });
  expect(choices).toHaveLength(4);
  const clock = (iso: string) => new Date(iso).toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit", hour12: false });
  expect(screen.getAllByText(new RegExp(clock(delivery.start_at)))).toHaveLength(3);
  expect(screen.getByText(new RegExp(clock(evening.start_at)))).toBeVisible();
  expect(screen.getByRole("link", { name: /В дневнике · a1/ })).toHaveAttribute("href", "/pro?activity=a1");
  expect(screen.getByRole("link", { name: /В дневнике · a4/ })).toHaveAttribute("href", "/pro?activity=a4");
  fireEvent.click(choices[3]);
  fireEvent.click(screen.getByText("Разрешить и отправить"));
  await waitFor(() => expect(sent).toEqual({ activity_id: "a4", consent: true, fingerprint: delivery.fingerprint,
    day: delivery.day, distance_m: delivery.distance_m }));
});

it("preserves invitations after session expiry and never opens a different challenge", async () => {
  history.replaceState(null, "", "/community?challenge=expired");
  saveSessionToken("test-session", "athlete");
  api(path => {
    if (path === "community/status") return answer({ ...status, connected: true, profile });
    if (path === "community/dashboard") return answer(board);
    return answer({});
  });
  try {
    render(<App />);
    expect(await screen.findByText(/Челлендж по ссылке недоступен/)).toBeVisible();
    expect(screen.queryByText(event.name)).toBeNull();
    expect(screen.queryByText(i18n.t("tour.skip"))).toBeNull();
    window.dispatchEvent(new Event("eh-session-cleared"));
    await screen.findByText(i18n.t("auth.sessionExpired"));
    expect(location.pathname + location.search).toBe("/community?challenge=expired");
  } finally {
    clearSessionToken();
    history.replaceState(null, "", "/");
  }
});

it("offers cancellation of sent contributions and attempts after offline reload", async () => {
  const requests = api((path, _, method) => {
    if (path === "community/status") return answer({ ...status, connected: true, profile });
    if (path === "community/dashboard") return answer({}, 503);
    if (path === "community/published") return answer([
      { ...delivery, status: "sent" },
      { segment_id: "hill", fingerprint: "8".repeat(64), name: "Slope", status: "sent" },
    ]);
    return method === "DELETE" ? answer({ ok: true, queued: true }, 202) : answer({}, 404);
  });
  render(<CommunityPage hasSession />);
  await screen.findByText(/Slope/);
  const buttons = screen.getAllByRole("button", { name: i18n.t("community.withdraw") });
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[0]);
  fireEvent.click(screen.getByRole("button", { name: i18n.t("community.confirmWithdraw") }));
  expect(requests.mock.calls.some(([url, init]) => init.method === "DELETE" && String(url).endsWith(candidate.fingerprint))).toBe(true);
});

it("edits a community name without duplicating or renaming a club", async () => {
  history.replaceState(null, "", "/community?view=clubs");
  let alias = "братишки";
  api((path, body) => {
    if (path === "community/status") return answer({ ...status, hub: true, server: null });
    if (path === "community-hub/account") return answer({ profile: { ...profile, alias }, devices: [] });
    if (path === "community/groups") return answer({ groups: [{ id: "north", role: "member", name: "Endurance Hunters", count: 1 }] });
    if (path === "community-hub/profile") alias = (body as { alias: string }).alias;
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByRole("button", { name: "Изменить имя" }));
  const input = screen.getByLabelText("Ваше имя в сообществе");
  expect(input).toHaveValue("братишки");
  fireEvent.change(input, { target: { value: "Саша" } });
  fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await screen.findByText("Имя в сообществе сохранено.");
  expect(screen.getByText("Саша")).toBeVisible();
  expect(screen.getByRole("heading", { name: "Endurance Hunters" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Создать клуб" })).toBeVisible();
});
