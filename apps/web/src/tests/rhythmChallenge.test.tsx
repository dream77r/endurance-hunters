import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import i18n from "../i18n";
import { clearSessionToken } from "../authSession";
import { CommunityPage } from "../pages/CommunityPage";
import { PublicChallengePage } from "../pages/PublicChallengePage";
import { canonicalPublicOrigin, challengeInviteLink } from "../rhythm";

const base = {
  id: "ritm", club_id: null, slug: "ritm", name: "Войти в ритм", description: null,
  mode: "active_days", sport_filter: null, indoor_allowed: true, target_value: 7,
  require_device_file: false, reward_type: null, draw_date: null,
  starts_on: "2027-01-01", ends_on: "2027-01-10", timezone: "Europe/Moscow",
  pilot_key: "ritm_2027",
  scope: "group", scoring: "individual", joined: false, owner: true,
  participant_count: 1, rank: null, progress_value: null, my_value: null,
  today_value: null, marked_today: false, can_edit_rules: true, can_delete: true,
  levels: [
    { days: 3, awarded: false, awarded_at: null },
    { days: 5, awarded: false, awarded_at: null },
    { days: 7, awarded: false, awarded_at: null },
  ],
};

const entry = {
  challenge_id: "ritm", athlete_id: "me", mode: "active_days", progress_value: 3,
  target_value: 7, completed: false, sponsor_consent: false,
  unlocked_promo_code: null, unlocked_certificate_id: null, awards: [3],
};

const preview = {
  locale: "ru",
  in_app: {
    kicker: "Endurance Hunters · сезонный челлендж", title: "Войти в ритм",
    dates: { label: "1–10 января 2027" }, headline: "Один день — один балл.",
    rule: "Считаем разные дни с тренировкой.", levels: [
      { days: 3, name: "Первый шаг", threshold: "3 дня", reward: "Цифровой бейдж «Первый шаг»" },
      { days: 5, name: "Ровный ритм", threshold: "5 дней", reward: "Цифровой бейдж «Ровный ритм»" },
      { days: 7, name: "Неделя в ритме", threshold: "7 дней", reward: "Цифровой бейдж «Неделя в ритме»" },
    ],
    cta: { label: "Войти в ритм", url: "https://example.org/community?goal=ritm" },
    privacy: "Только даты и ступени.", footer: "Endurance Hunters · 1–10 января 2027",
  },
  email: { subject: "Войти в ритм · 1–10 января 2027", html: "<p>Preview</p>", text: "Войти в ритм" },
  telegram: { text: "<b>Войти в ритм</b>", parse_mode: "HTML", disable_web_page_preview: true },
};

function openGoal(overrides: Record<string, unknown> = {}, configuredOrigin = "https://preview.test") {
  vi.stubEnv("VITE_PUBLIC_ORIGIN", configuredOrigin);
  let joined = false;
  const requests: { url: string; method: string; body: unknown }[] = [];
  const fetcher = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method, body });
    if (url.endsWith("/challenges/ritm/join")) {
      joined = true;
      return Response.json({ created: true, entry });
    }
    if (url.includes("/challenges/ritm/contributions")) {
      const day = new URL(url, "http://localhost").searchParams.get("day");
      return Response.json({ day, rows: [
        { number: 1, nickname: null, me: true, day_value: 1, total_value: 3, manual: true, has_manual: true },
        { number: 2, nickname: "Оля", me: false, day_value: 0, total_value: 3, manual: false, has_manual: false },
        { number: 3, nickname: "Ян", me: false, day_value: 0, total_value: 2, manual: false, has_manual: false },
      ] });
    }
    if (url.includes("/challenges/ritm/invite-preview")) return Response.json(preview);
    if (url.endsWith("/challenges/ritm")) {
      const challenge = joined ? {
        ...base, ...overrides, joined: true, progress_value: 3, my_value: 3, today_value: 1,
        levels: base.levels.map(level => ({ ...level, awarded: level.days === 3 })),
        can_edit_rules: false, can_delete: false,
      } : { ...base, ...overrides };
      return Response.json({
        challenge, entry: joined ? entry : null, participant_count: joined ? 3 : 1,
        leaderboard: joined ? [
          { athlete: "a1", progress_value: 3, completed: false, place: 1, level: 3 },
          { athlete: "a2", progress_value: 3, completed: false, place: 1, level: 3 },
          { athlete: "a3", progress_value: 2, completed: false, place: 3, level: null },
        ] : [],
      });
    }
    return Response.json({}, { status: 404 });
  });
  vi.stubGlobal("fetch", fetcher);
  history.replaceState(null, "", "/community?goal=ritm");
  render(<CommunityPage hasSession />);
  return { fetcher, requests };
}

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  history.replaceState(null, "", "/");
  clearSessionToken();
  localStorage.clear();
  document.documentElement.lang = "ru";
  await i18n.changeLanguage("ru");
});

it("renders the compact rhythm hero, joins once and shows progress, tiers and tied places", async () => {
  const { requests } = openGoal();
  expect(await screen.findByRole("heading", { name: "Войти в ритм" })).toBeVisible();
  expect(screen.getByText(/1–10 января 2027/)).toBeVisible();
  expect(screen.getByText("Первый шаг")).toBeVisible();
  expect(screen.getByText("Ровный ритм")).toBeVisible();
  expect(screen.getByText("Неделя в ритме")).toBeVisible();
  expect(screen.getByRole("button", { name: "Поделиться постером" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Войти в ритм" }));
  await waitFor(() => expect(requests.some(request =>
    request.url.endsWith("/challenges/ritm/join") && request.method === "POST"
  )).toBe(true));
  expect(await screen.findByText("3 из 7 дней")).toBeVisible();
  expect(screen.getByText(/Дни отдыха не мешают прогрессу/)).toBeVisible();
  expect(screen.getByText(/До ступени «Ровный ритм»/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Войти в ритм" })).toBeNull();
  const table = await screen.findByRole("table");
  expect(within(table).getAllByText("Оля")).toHaveLength(1);
  expect(within(table).getByText(/Вручную/)).toBeVisible();
  expect(within(table).getAllByLabelText("Ступень 3")).toHaveLength(2);
  expect(within(table).getByText("Ян")).toBeVisible();
  const rows = within(table).getAllByRole("row").slice(1);
  expect(rows[0]).toHaveTextContent(/^\s*1/);
  expect(rows[1]).toHaveTextContent(/^\s*1/);
  expect(rows[2]).toHaveTextContent(/^\s*3/);
});

it("loads the in-app, email and Telegram invitation previews without sending anything", async () => {
  const { requests } = openGoal();
  await screen.findByRole("heading", { name: "Войти в ритм" });
  fireEvent.click(screen.getByRole("button", { name: /Приглашение/ }));
  await waitFor(() => expect(screen.getAllByText("Один день — один балл.").length).toBeGreaterThanOrEqual(2));
  const previewRequest = requests.find(request => request.url.includes("/invite-preview"));
  expect(previewRequest?.method).toBe("GET");
  expect(previewRequest?.url).toContain("locale=ru");
  expect(previewRequest?.url).toContain("url=https%3A%2F%2Fpreview.test");
  expect(screen.getByText(/Предпросмотр\. Письма и сообщения не отправляются/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Письмо" }));
  expect(await screen.findByTitle("Войти в ритм · 1–10 января 2027")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Telegram" }));
  expect((await screen.findAllByText("Войти в ритм")).length).toBeGreaterThanOrEqual(2);
  expect(requests.every(request => request.method === "GET")).toBe(true);
});

it("speaks English in the hero, levels, dates and CTA", async () => {
  await i18n.changeLanguage("en");
  openGoal();
  expect(await screen.findByRole("heading", { name: "Find your rhythm" })).toBeVisible();
  expect(screen.getByText(/1–10 January 2027/)).toBeVisible();
  expect(screen.getByText("First step")).toBeVisible();
  expect(screen.getByText("Steady rhythm")).toBeVisible();
  expect(screen.getByText("A week in rhythm")).toBeVisible();
  expect(screen.getByRole("button", { name: "Find your rhythm" })).toBeVisible();
  expect(screen.getByText("One day, one point.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Share poster" })).toBeVisible();
});

it("keeps a custom active-days challenge title and can use a canonical poster link", async () => {
  openGoal({ name: "Мой ритм", pilot_key: null, starts_on: "2026-05-01", ends_on: "2026-05-10" });
  expect(await screen.findByRole("heading", { name: "Мой ритм" })).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Войти в ритм" })).toBeNull();
  expect(screen.getByText(/1–10 мая|1 May|May/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Поделиться постером" })).toBeVisible();

  const local = { protocol: "http:", hostname: "localhost", origin: "http://localhost:8080" };
  expect(canonicalPublicOrigin(local, "")).toBe("http://localhost:8080");
  expect(challengeInviteLink({ id: "ritm", scope: "group" }, local, "")).toEqual({
    url: "http://localhost:8080/community?goal=ritm", local: true,
  });
  expect(challengeInviteLink({ id: "ritm", scope: "group" }, local, "https://diary.example")).toEqual({
    url: "https://diary.example/community?goal=ritm", local: false,
  });
  const lan = { protocol: "http:", hostname: "192.168.1.20", origin: "http://192.168.1.20:8080" };
  expect(challengeInviteLink({ id: "ritm", scope: "group" }, lan, "")).toEqual({
    url: "http://192.168.1.20:8080/community?goal=ritm", local: true,
  });
  expect(canonicalPublicOrigin(
    { protocol: "https:", hostname: "endurance-hunters.ru", origin: "https://endurance-hunters.ru" }, "",
  )).toBe("https://endurance-hunters.ru");
  expect(canonicalPublicOrigin(
    { protocol: "https:", hostname: "endurance-hunters.org", origin: "https://endurance-hunters.org" }, "",
  )).toBe("https://endurance-hunters.org");
});

it("keeps a local self-host link on its own origin and marks it local", async () => {
  const { requests } = openGoal({}, "");
  await screen.findByRole("heading", { name: "Войти в ритм" });
  expect(screen.getByText("Локальная ссылка · только этот адрес")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Приглашение/ }));
  await waitFor(() => expect(requests.some(request => request.url.includes("/invite-preview"))).toBe(true));
  const previewRequest = requests.find(request => request.url.includes("/invite-preview"));
  expect(previewRequest?.url).toContain("url=http%3A%2F%2Flocalhost");
  expect(previewRequest?.url).not.toContain("endurance-hunters.org");
});

it("public club page shows tiers and lets a signed-in athlete join", async () => {
  history.replaceState(null, "", "/c/ritm");
  let joined = false;
  vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input);
    if (url.endsWith("/c/ritm")) return Response.json({
      id: "ritm", slug: "ritm", name: "Войти в ритм", description: null,
      mode: "active_days", sport_filter: null, indoor_allowed: true, target_value: 7,
      require_device_file: false, reward_type: null, draw_date: null, draw_in_seconds: null,
      starts_on: "2027-01-01", ends_on: "2027-01-10", pilot_key: "ritm_2027",
      club: { name: "Endurance Hunters", timezone: "Europe/Moscow" },
      participant_count: 2, levels: [{ days: 3 }, { days: 5 }, { days: 7 }],
      leaderboard: [
        { athlete: "a1", progress_value: 5, completed: false, place: 1, level: 5 },
        { athlete: "a2", progress_value: 5, completed: false, place: 1, level: 5 },
      ],
    });
    if (url.endsWith("/challenges/ritm/join") && init.method === "POST") {
      joined = true;
      return Response.json({ created: true, entry });
    }
    return Response.json({}, { status: 404 });
  }));
  localStorage.setItem("eh_access_token", "token");
  render(<PublicChallengePage slug="ritm" />);
  expect(await screen.findByRole("heading", { name: "Войти в ритм" })).toBeVisible();
  expect(screen.getByText("Первый шаг")).toBeVisible();
  expect(screen.getByText("Ровный ритм")).toBeVisible();
  expect(screen.getByText("Неделя в ритме")).toBeVisible();
  expect(screen.getByText(/a2/)).toHaveTextContent(/^1\. a2/);
  fireEvent.click(screen.getByRole("button", { name: "Войти в ритм" }));
  await waitFor(() => expect(joined).toBe(true));
  expect(await screen.findByText(/Вы в ритме/)).toBeVisible();
});
