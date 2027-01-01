import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AchievementSummaryCard } from "../components/AchievementSummaryCard";
import { AchievementProgressPanel } from "../components/AchievementProgressPanel";
import { YearReview } from "../components/YearReview";
import { MedalCollection } from "../components/MedalCollection";
import { milestones } from "../year";
import { paintPoster } from "../components/awardArt";
import type { AchievementProgressData } from "../achievements";
import "../i18n";

vi.mock("../components/yearArt", () => ({ drawYear: vi.fn() }));
vi.mock("../components/awardArt", () => ({
  patchUrl: () => "data:image/svg+xml,preview",
  paintPoster: vi.fn(async () => new Blob(["png"], { type: "image/png" })),
}));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function sample(): AchievementProgressData {
  return {
    level: {
      number: 3, points: 29, level_floor: 25, next_threshold: 45, points_to_next: 16,
      progress_points: 4, level_span: 20, thresholds: [0, 10, 25, 45, 70, 100, 145, 200, 280, 400],
    },
    points_total: 29,
    newest: {
      key: "run5000", title: { ru: "Бег 5 км", en: "Run 5 km" }, points: 1,
      awarded_on: "2026-12-30", kind: "one_time",
    },
    closest: [],
    closest_achievement: {
      key: "week_goal_met", title: { ru: "Цель недели выполнена", en: "Weekly goal met" },
      how_to: { ru: "Закрытая неделя с тренировками в 2 дня.", en: "Closed week with 2 training days." },
      points: 2, visual_id: null, group: "regular",
      progress: { current: 1, target: 2, unit: "days" }, ratio: 0.5,
    },
    collection: [
      {
        key: "week_goal_met", visual_id: null, category: "regular", group: "regular",
        kind: "regular", preserved_legacy: false,
        title: { ru: "Цель недели выполнена", en: "Weekly goal met" },
        how_to: { ru: "Закрытая неделя с тренировками в 2 дня.", en: "Closed week with 2 training days." },
        points: 2, earned: false, awarded_on: null, awarded_dates: [], occurrences: 0,
        earned_points: 0, can_share: false, progress: { current: 1, target: 2, unit: "days" },
      },
      {
        key: "week_checkin_3_days", visual_id: null, category: "regular", group: "regular",
        kind: "regular", preserved_legacy: false,
        title: { ru: "Три дня дневника", en: "Three check-in days" },
        how_to: { ru: "Три разные даты отметок.", en: "Three distinct check-in dates." },
        points: 1, earned: true, awarded_on: "2026-12-29", awarded_dates: ["2026-12-29"],
        occurrences: 2, earned_points: 0, can_share: false, progress: null,
      },
      {
        key: "challenge_finish", visual_id: null, category: "seasonal", group: "seasonal",
        kind: "seasonal", preserved_legacy: false,
        title: { ru: "Пройденный челлендж", en: "Challenge completed" },
        how_to: { ru: "Один завершённый челлендж.", en: "One completed challenge." },
        points: 2, earned: false, awarded_on: null, awarded_dates: [], occurrences: 0,
        earned_points: 0, can_share: false, progress: null,
      },
      {
        key: "multisport_first", visual_id: null, category: "milestone", group: "multisport",
        kind: "one_time", preserved_legacy: false,
        title: { ru: "Первое мультиспортивное тренирование", en: "First recorded multisport" },
        how_to: { ru: "Одна запись с разными дисциплинами.", en: "One activity with multiple disciplines." },
        points: 3, earned: false, awarded_on: null, awarded_dates: [], occurrences: 0,
        earned_points: 0, can_share: false, progress: { current: 0, target: 1, unit: "activity" },
      },
      {
        key: "run5000", visual_id: "run5000", category: "milestone", group: "running",
        kind: "one_time", preserved_legacy: false,
        title: { ru: "Бег 5 км", en: "Run 5 km" },
        how_to: { ru: "Одна тренировка бега 5 км.", en: "One 5 km run." },
        points: 1, earned: true, awarded_on: "2026-12-30", awarded_dates: ["2026-12-30"],
        occurrences: 1, earned_points: 1, can_share: true, progress: null,
      },
    ],
    regular: {
      week_start: "2026-12-28", week_end: "2027-01-03", points: 2, cap: 3,
      weekly_target_days: 2, week_days: 1, target_days: 2,
    },
    settings: { weekly_target_days: 2, telegram_opt_in: false, in_app_enabled: true },
    unread_notifications: [{
      id: "notification-1", moment_key: "moment-1", created_at: "2026-12-31T10:00:00Z",
      payload: {
        awards: [{ key: "run5000", title: { ru: "Бег 5 км", en: "Run 5 km" }, points: 1,
          awarded_on: "2026-12-30", kind: "one_time" }],
        points: 1,
      },
    }],
    counts: { total: 77, priority: 30, preserved_legacy: 45, earned: 2 },
    disclaimer: {
      ru: "Баллы отражают опыт и регулярность, а не физическую форму.",
      en: "Points reflect experience and regularity, not fitness.",
    },
  };
}

describe("achievement progression UI", () => {
  it("renders only the compact summary, closest/newest and settings", () => {
    render(<AchievementProgressPanel progress={sample()} />);
    expect(screen.getByText(/Уровень 3/)).toBeVisible();
    expect(screen.getByText(/2 из 3/)).toBeVisible();
    expect(screen.getAllByText(/Цель недели выполнена/).length).toBeGreaterThan(0);
    expect(screen.getByText(/Получено 2 из 5/)).toBeVisible();
    expect(screen.getByText(/Баллы отражают опыт/)).toBeVisible();
    // The full grouped catalogue lives only in the single album below.
    expect(screen.queryByText(/Полная коллекция/)).toBeNull();
    expect(screen.queryByText(/Регулярные ·/)).toBeNull();
    expect(screen.queryByText(/Три разные даты отметок/)).toBeNull();
  });

  it("saves day goal and Telegram opt-in, and preview/test never claims delivery", async () => {
    const calls: { url: string; method: string; body?: unknown }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (url.endsWith("/achievements/settings")) {
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        return Response.json({
          weekly_target_days: body.weekly_target_days ?? 2,
          telegram_opt_in: body.telegram_opt_in ?? false,
          in_app_enabled: true,
        });
      }
      if (url.includes("/achievements/telegram-")) {
        return Response.json({
          preview: "Endurance Hunters · уровень 3 · 29 баллов", sent: false,
          note: { ru: "Отправка выключена.", en: "Delivery is off." },
        });
      }
      if (url.endsWith("/read")) return Response.json({ read: true });
      return Response.json({});
    }));
    render(<AchievementProgressPanel progress={sample()} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "4" } });
    await waitFor(() => expect(calls.some(call =>
      call.url.endsWith("/achievements/settings") && call.method === "PUT" &&
      (call.body as { weekly_target_days: number }).weekly_target_days === 4)).toBe(true));
    fireEvent.click(screen.getByLabelText(/превью уведомлений в Telegram/));
    await waitFor(() => expect(calls.some(call =>
      (call.body as { telegram_opt_in?: boolean })?.telegram_opt_in === true)).toBe(true));
    fireEvent.click(screen.getByText("Показать превью"));
    expect(await screen.findByText(/уровень 3 · 29 баллов/)).toBeVisible();
    expect(screen.getByText("Отправка выключена.")).toBeVisible();
    fireEvent.click(screen.getByText("Прочитано"));
    await waitFor(() => expect(calls.some(call => call.url.endsWith("/read"))).toBe(true));
  });

  it("shows a compact level and closest/newest card on Today with in-app notification dismissal", async () => {
    let read = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/achievements/progress")) return Response.json(sample());
      if (url.endsWith("/read") && init?.method === "POST") {
        read = true;
        return Response.json({ read: true });
      }
      return Response.json({});
    }));
    render(<AchievementSummaryCard />);
    expect(await screen.findByText(/Уровень 3/)).toBeVisible();
    expect(screen.getAllByText("Бег 5 км")).toHaveLength(1);
    const view = screen.getByRole("button", { name: "Посмотреть награду" });
    expect(view).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(view);
    expect(screen.getByText("Одна тренировка бега 5 км.")).toBeVisible();
    expect(screen.getByText(/\+1 балл$/)).toBeVisible();
    expect(read).toBe(false);
    fireEvent.click(screen.getByText("Прочитано"));
    await waitFor(() => expect(read).toBe(true));
    expect(screen.queryByText("Новая награда")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Посмотреть награду" }));
    expect(screen.getByText("Одна тренировка бега 5 км.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Вся коллекция" })).toHaveAttribute("href", "/stats");
  });

  it("expands every award in a notification together, including regular awards", async () => {
    const data = sample();
    const batch = data.unread_notifications[0].payload;
    const regular = data.collection[1];
    batch.awards.unshift({ ...regular, awarded_on: "2026-12-29" });
    batch.points = 2;
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(data)));
    render(<AchievementSummaryCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Посмотреть награды" }));
    expect(screen.getByText("Три разные даты отметок.")).toBeVisible();
    expect(screen.getByText("Одна тренировка бега 5 км.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Свернуть" }));
    expect(screen.queryByText("Три разные даты отметок.")).toBeNull();
  });

  it("integrates progress into the existing YearReview album without creating a second page", async () => {
    const row = { id: "a1", sport: "run", day: "2026-12-30", seconds: 1800, meters: 5000, share: true };
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/activities/summary/history")) return Response.json([row]);
      if (url.includes("/achievements/progress")) return Response.json(sample());
      return Response.json({});
    }));
    render(<YearReview />);
    fireEvent.click(screen.getByText("Итоги года и личные награды"));
    expect(await screen.findByText(/Уровень 3/)).toBeVisible();
    expect(screen.getByText(/Личные награды за всё время · 4 \/ 61/)).toBeVisible();
    // Visual progress remains represented once in the existing album, not twice.
    expect(screen.getAllByRole("button", { name: "Бег · 5 км" })).toHaveLength(1);
    const dialogButton = screen.getByRole("button", { name: "Бег · 5 км" });
    const card = dialogButton.closest("li")!;
    expect(within(card).getByText(/Одна тренировка бега 5 км/)).toBeInTheDocument();
    expect(within(card).getByText(/\+1 баллов/)).toBeInTheDocument();
    // Only unrepresented categories are added inside the same album.
    expect(screen.getByText(/Регулярные · 1 \/ 2/)).toBeVisible();
    expect(screen.getByText(/Сезонные · 0 \/ 1/)).toBeVisible();
    expect(screen.getByText(/Личные ступени · 0 \/ 1/)).toBeVisible();
    expect(screen.getByText(/Три разные даты отметок/)).toBeInTheDocument();
    expect(screen.getByText(/Ещё раз · 2/)).toBeInTheDocument();
    // Existing medal album still renders its old 57 visual goals.
    expect(screen.getByRole("button", { name: "Бег · 1 км" })).toBeInTheDocument();
  });

  it("keeps year filter on the single album including new categories", () => {
    const row = { id: "a1", sport: "run", day: "2026-12-30", seconds: 1800, meters: 5000, share: true };
    const data = sample();
    data.collection.push({
      key: "season_challenge_collection", visual_id: null, category: "seasonal",
      group: "seasonal", kind: "seasonal", preserved_legacy: false,
      title: { ru: "Три финиша в сезоне", en: "Three finishes in a season" },
      how_to: { ru: "Три челленджа в квартале.", en: "Three challenges in a quarter." },
      points: 5, earned: true, awarded_on: "2025-11-01", awarded_dates: ["2025-11-01"],
      occurrences: 1, earned_points: 5, can_share: true, progress: null,
    });
    const list = milestones([row]);
    render(<MedalCollection rows={[row]} list={list} allowed={[]} progress={data}/>);
    expect(screen.getByText(/Личные награды за всё время · 5 \/ 62/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "2025" }));
    expect(screen.getByText(/Сезонные · 1 \/ 2/)).toBeVisible();
    expect(screen.queryByText(/Регулярные ·/)).toBeNull();
  });

  it("switches a private dated poster to local-only and back after withdrawal", () => {
    const row = { id: "a1", sport: "run", day: "2026-06-01", seconds: 1800, meters: 5000, share: false };
    const list = milestones([row]);
    const privateProgress = sample();
    const privateItem = privateProgress.collection.find(item => item.key === "challenge_finish")!;
    privateItem.earned = true;
    privateItem.awarded_on = "2026-06-01";
    privateItem.awarded_dates = ["2026-06-01"];
    privateItem.occurrences = 1;
    privateItem.earned_points = 2;
    privateItem.can_share = false;
    const { rerender } = render(
      <MedalCollection rows={[row]} list={list} allowed={[]} progress={privateProgress}/>,
    );
    const getCard = () => document.querySelector('[data-achievement-key="challenge_finish"]')!;
    expect(within(getCard() as HTMLElement).getByRole("button", {
      name: /Сохранить для себя · Пройденный челлендж/,
    })).toBeInTheDocument();
    expect(within(getCard() as HTMLElement).queryByRole("button", {
      name: /Поделиться · Пройденный челлендж/,
    })).toBeNull();
    expect(getCard().textContent).toContain("2026");
    const publicProgress = structuredClone(privateProgress);
    const publicItem = publicProgress.collection.find(item => item.key === "challenge_finish")!;
    publicItem.can_share = true;
    rerender(<MedalCollection rows={[row]} list={list} allowed={[]} progress={publicProgress}/>);
    expect(within(getCard() as HTMLElement).getByRole("button", {
      name: /Поделиться · Пройденный челлендж/,
    })).toBeInTheDocument();
    const withdrawn = structuredClone(publicProgress);
    withdrawn.collection.find(item => item.key === "challenge_finish")!.can_share = false;
    rerender(<MedalCollection rows={[row]} list={list} allowed={[]} progress={withdrawn}/>);
    expect(within(getCard() as HTMLElement).queryByRole("button", {
      name: /Поделиться · Пройденный челлендж/,
    })).toBeNull();
    expect(within(getCard() as HTMLElement).getByRole("button", {
      name: /Сохранить для себя · Пройденный челлендж/,
    })).toBeInTheDocument();
  });

  it("keeps weekly private event dates local-only until exact public evidence and after withdrawal", () => {
    const row = { id: "a1", sport: "run", day: "2026-10-06", seconds: 1800, meters: 5000, share: true };
    const list = milestones([row]);
    const weeklyProgress = sample();
    weeklyProgress.collection.push({
      key: "week_active_2_days", visual_id: null, category: "regular",
      group: "regular", kind: "regular", preserved_legacy: false,
      title: { ru: "Два дня тренировок", en: "Two training days" },
      how_to: { ru: "Две разные даты с тренировкой.", en: "Two distinct training dates." },
      points: 1, earned: true, awarded_on: "2026-10-06", awarded_dates: ["2026-10-06"],
      occurrences: 1, earned_points: 1, can_share: false, progress: null,
    });
    const { rerender } = render(
      <MedalCollection rows={[row]} list={list} allowed={[]} progress={weeklyProgress}/>,
    );
    const getCard = () => document.querySelector(
      '[data-achievement-key="week_active_2_days"]',
    ) as HTMLElement;
    expect(within(getCard()).getByRole("button", {
      name: /Сохранить для себя · Два дня тренировок/,
    })).toBeInTheDocument();
    expect(within(getCard()).queryByRole("button", {
      name: /Поделиться · Два дня тренировок/,
    })).toBeNull();
    expect(getCard().textContent).toContain("2026");
    const exactPublic = structuredClone(weeklyProgress);
    exactPublic.collection.find(item => item.key === "week_active_2_days")!.can_share = true;
    rerender(<MedalCollection rows={[row]} list={list} allowed={[]} progress={exactPublic}/>);
    expect(within(getCard()).getByRole("button", {
      name: /Поделиться · Два дня тренировок/,
    })).toBeInTheDocument();
    const withdrawn = structuredClone(exactPublic);
    withdrawn.collection.find(item => item.key === "week_active_2_days")!.can_share = false;
    rerender(<MedalCollection rows={[row]} list={list} allowed={[]} progress={withdrawn}/>);
    expect(within(getCard()).queryByRole("button", {
      name: /Поделиться · Два дня тренировок/,
    })).toBeNull();
    expect(within(getCard()).getByRole("button", {
      name: /Сохранить для себя · Два дня тренировок/,
    })).toBeInTheDocument();
  });

  it("uses actual capped points or neutral caption in shared award posters", async () => {
    const row = { id: "a1", sport: "run", day: "2026-10-11", seconds: 1800, meters: 5000, share: true };
    const list = milestones([row]);
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = vi.fn(() => "blob:caption");
      static revokeObjectURL = vi.fn();
    });
    const capped = sample();
    const item = capped.collection.find(entry => entry.key === "week_goal_met")!;
    item.earned = true;
    item.earned_points = 1;
    item.occurrences = 2;
    item.awarded_on = "2026-10-11";
    item.awarded_dates = ["2026-10-05", "2026-10-11"];
    item.can_share = true;
    const { unmount } = render(
      <MedalCollection rows={[row]} list={list} allowed={[]} progress={capped}/>,
    );
    const card = document.querySelector('[data-achievement-key="week_goal_met"]') as HTMLElement;
    expect(within(card).getByText(/\+1 баллов/)).toBeInTheDocument();
    expect(within(card).queryByText(/\+2 баллов/)).toBeNull();
    vi.mocked(paintPoster).mockClear();
    fireEvent.click(within(card).getByRole("button", {
      name: /Поделиться · Цель недели выполнена/,
    }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    await waitFor(() => expect(within(screen.getByRole("dialog"))
      .getByRole("link", { name: "Скачать PNG" })).toBeInTheDocument());
    const caption = vi.mocked(paintPoster).mock.calls.at(-1)![0].caption;
    expect(caption).toContain("1");
    expect(caption).not.toContain("2");
    unmount();

    const neutral = sample();
    const zero = neutral.collection.find(entry => entry.key === "week_goal_met")!;
    zero.earned = true;
    zero.earned_points = 0;
    zero.occurrences = 1;
    zero.awarded_on = "2026-10-11";
    zero.awarded_dates = ["2026-10-11"];
    zero.can_share = true;
    render(<MedalCollection rows={[row]} list={list} allowed={[]} progress={neutral}/>);
    const zeroCard = document.querySelector('[data-achievement-key="week_goal_met"]') as HTMLElement;
    vi.mocked(paintPoster).mockClear();
    fireEvent.click(within(zeroCard).getByRole("button", {
      name: /Поделиться · Цель недели выполнена/,
    }));
    await waitFor(() => expect(within(screen.getByRole("dialog"))
      .getByRole("link", { name: "Скачать PNG" })).toBeInTheDocument());
    const neutralCaption = vi.mocked(paintPoster).mock.calls.at(-1)![0].caption;
    expect(neutralCaption).toBe("Личная награда");
    expect(neutralCaption).not.toContain("2");
  });
});
