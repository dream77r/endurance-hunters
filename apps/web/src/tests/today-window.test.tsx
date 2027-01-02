import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "../App";
import type { AvailabilityConfirmation, AvailabilityPreview, AvailabilityReceipt } from "../api";
import { saveSessionToken } from "../authSession";
import i18n from "../i18n";
import { isoDayOffset, todayIso } from "../format";
import { TodayWindowPage } from "../pages/TodayWindowPage";
import { MIXED_CYCLING_COMPLIANCE, MIXED_CYCLING_DSL } from "./mixedCyclingFixture";

function openReadiness() {
  const toggle = document.querySelector<HTMLButtonElement>(".today-readiness-toggle");
  if (!toggle) throw new Error("Missing .today-readiness-toggle");
  if (toggle.getAttribute("aria-expanded") !== "true") {
    fireEvent.click(toggle);
  }
}

describe("TodayWindowPage", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("gives a guest a direct way to sign in without an empty medical dashboard", () => {
    render(<App />);
    expect(screen.queryByRole("button", { name: "Войти" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Открыть мой дневник" }));
    expect(screen.getByLabelText("Электронная почта")).toBeInTheDocument();
    expect(screen.queryByLabelText("Усталость")).not.toBeInTheDocument();
  });

  it("renders no chart, CTL/ATL/MMP series or multi-series graphics on the first screen", () => {
    render(<TodayWindowPage hasSession={false} />);

    expect(document.querySelectorAll("svg")).toHaveLength(0);
    expect(document.querySelectorAll("[data-chart]")).toHaveLength(0);
    expect(screen.queryByText(/CTL/)).not.toBeInTheDocument();
    expect(screen.queryByText(/ATL/)).not.toBeInTheDocument();
    expect(screen.queryByText(/MMP/)).not.toBeInTheDocument();
    expect(screen.queryByText(/TSB/)).not.toBeInTheDocument();
  });

  it("keeps missing private metrics out of the guest summary", () => {
    render(<TodayWindowPage hasSession={false} />);

    expect(screen.queryAllByText(/нет данных/).length).toBeLessThanOrEqual(1);
  });

  it("keeps empty demo measurements readable without suggesting a device sync", async () => {
    saveSessionToken("demo-token", "demo-athlete", true);
    vi.stubGlobal("fetch", vi.fn(async (path: string) => path.includes("/calendar/sessions")
      ? Response.json([])
      : Response.json({
        date: todayIso(), checkin: null, metrics: {}, verdict: { signals_used: 0 },
        baselines: {}, load: { day: {} }, freshness: { sleep: null, hrv: null, rhr: null },
      })));
    render(<TodayWindowPage hasSession />);
    await screen.findByText(i18n.t("morning.noSessions"));
    openReadiness();
    fireEvent.click(screen.getByText(i18n.t("morning.noneToday")));
    expect(screen.getByText(i18n.t("today.sleep") + " · " + i18n.t("common.noData"))).toBeVisible();
    expect(screen.queryByText(i18n.t("morning.retryHint"))).not.toBeInTheDocument();
    expect(screen.queryByLabelText(i18n.t("checkin.note"))).toBeNull();
    expect(screen.getByRole("link", { name: i18n.t("morning.openCalendar") })).toHaveAttribute("href", "/calendar");
  });

  it("keeps guest trends free of empty chart frames", async () => {
    window.history.replaceState({}, "", "/pro");
    render(<App />);

    expect(document.querySelectorAll("[data-chart]")).toHaveLength(0);
    expect(document.querySelector(".analytics-cards")).toBeNull();
    expect(await screen.findByText(i18n.t("pro.loginRequired"), {}, { timeout: 5000 })).toBeVisible();
    expect(document.querySelector("[data-chart]")).toBeNull();
  });

  it.each(["ru", "en"])("does not refer to a non-existent plan (%s)", async (lang) => {
    await i18n.changeLanguage(lang);
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/calendar/sessions")
      ? Response.json([])
      : Response.json({
        date: todayIso(), checkin: null, metrics: {}, baselines: {},
        verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 3 },
        load: { day: { planned_seconds: null, actual_seconds: 1800 }, week: {} },
      })));
    render(<TodayWindowPage hasSession />);
    expect(await screen.findByText(i18n.t("morning.noSessions"))).toBeVisible();
    const summary = screen.getByRole("region", { name: i18n.t("morning.recovery") });
    expect(summary).not.toHaveTextContent(i18n.t("verdict.ready"));
    expect(summary).not.toHaveTextContent(i18n.t("intensity.as_planned"));
    expect(summary).toHaveTextContent(i18n.t("today.usualLoad"));
  });

  it("keeps a scheduled session even when its duration is missing", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/calendar/sessions")
      ? Response.json([{ id: "w", plan_id: "p", owner: "me", name: "Run", dsl: "5km Z2", version: "v" }])
      : Response.json({
        date: todayIso(), checkin: null, metrics: {}, baselines: {},
        verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 3 },
        load: { day: { planned_seconds: null, actual_seconds: null }, week: {} },
      })));
    render(<TodayWindowPage hasSession />);
    expect(await screen.findByText("Run")).toBeVisible();
    expect(screen.getByText(i18n.t("verdict.ready"))).toBeVisible();
    expect(screen.queryByText(i18n.t("morning.noSessions"))).toBeNull();
  });

  it("leads with the recovery decision and today's scheduled duration", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => url.includes("/calendar/sessions")
      ? Response.json([{ id: "w", plan_id: "p", owner: "me", name: "Easy run", dsl: "55m Z2", version: "v" }])
      : Response.json({
      checkin: null, metrics: {}, baselines: {},
      verdict: { code: "recover", intensity: "rest", reasons: ["high_daytime_stress"], signals_used: 2 },
      load: { day: { planned_seconds: 3300 }, week: {} },
    })));
    render(<TodayWindowPage hasSession />);
    expect(await screen.findByRole("heading", { name: "День восстановления" })).toBeInTheDocument();
    const verdict = screen.getByRole("heading", { name: "День восстановления" });
    const workout = screen.getByText("Easy run");
    expect(verdict.compareDocumentPosition(workout) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText(i18n.t("today.statusPlanned"))).toBeVisible();
    expect(screen.getByText(i18n.t("today.notDoneYet"))).toBeVisible();
    expect(screen.getByText(/В плане 55 мин/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Запланировать отдых сегодня" }));
    expect(await screen.findByRole("button", { name: "Посмотреть изменение" })).toBeVisible();
    expect(screen.getByRole("link", { name: "Открыть тренировку в календаре" })).toHaveAttribute("href", "/calendar");
  });

  it.each([2, null])("preserves the saved check-in when editing only fatigue (sleep %s)", async (quality) => {
    const writes: unknown[] = [];
    const checkin = { date: todayIso(), fatigue: 5, sleep_quality: quality, note: "Перелёт", tags: [] };
    vi.stubGlobal("fetch", vi.fn(async (_url: string, options: RequestInit) => {
      const write = options.method === "PUT";
      if (write) writes.push(JSON.parse(String(options.body)));
      return Response.json(write ? checkin : {
        checkin, verdict: { signals_used: 0 }, metrics: {}, baselines: {}, load: { day: {} },
      });
    }));
    render(<TodayWindowPage hasSession />);
    await screen.findByText("Чек-ин сохранён.");
    expect(screen.queryByLabelText("Усталость")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: i18n.t("planner.edit") }));
    expect(screen.getByLabelText("Усталость")).toBeVisible();
    expect(screen.getByLabelText("Усталость")).toHaveValue("5");
    expect(screen.getByLabelText("Качество сна")).toHaveValue(quality === null ? "" : "2");
    expect(screen.getByLabelText("Заметка")).toHaveValue("Перелёт");
    fireEvent.change(screen.getByLabelText("Усталость"), { target: { value: "4" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить чек-ин" }));
    expect(writes).toEqual([{ ...checkin, fatigue: 4 }]);
  });

  it("reads yesterday from calendar records, not today's load", async () => {
    window.localStorage.setItem("eh_access_token", "test-jwt");
    const payload = (date: string, actual: number, planned: number) => ({
      date,
      zone_offset: "+03:00",
      verdict: { code: "green", intensity: "endurance", reasons: [], score: 0, signals_used: 0 },
      metrics: {},
      baselines: {},
      checkin: null,
      load: {
        day: { planned_seconds: planned, actual_seconds: actual, ratio: null, status: "done" },
        week: { planned_seconds: null, actual_seconds: null, ratio: null, status: "unknown" },
      },
      missing: [],
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const date = new URL(url, "http://localhost").searchParams.get("date") ?? "";
      const isYesterday = date === isoDayOffset(todayIso(), -1);
      if (url.includes("/calendar/week") && isYesterday) return Response.json({
        days: [{ date, planned: [{ id: "w", duration_sec: 3600 }], actual: [{ id: "a", duration_sec: 1800 }],
          matches: [{ workout_id: "w", activity_id: "a" }] }],
      });
      const body = payload(date, 7200, 0);
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TodayWindowPage hasSession />);

    expect(
      await screen.findByText(/Вчера: 30 мин при плане 1 ч 00 мин/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Вчера: 2 ч 00 мин/)).not.toBeInTheDocument();
    expect(screen.getAllByText(/^(Вчера|Сегодня):/)).toHaveLength(2);
    expect(screen.getByText(i18n.t("today.analysisTodayEmpty"))).toBeInTheDocument();
    expect(document.querySelectorAll("[data-sentence]")).toHaveLength(2);
  });

  it("shows a calm 3-step start checklist and hides it on request", async () => {
    saveSessionToken("local-token", "local-user");
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/calendar/sessions")) return Response.json([]);
      if (url.includes("/calendar/week")) {
        return Response.json({ owner: "local-user", plan: null, blocks: [], days: [] });
      }
      if (url.endsWith("/plans")) return Response.json({ plans: [] });
      if (url.includes("/activities?limit=1")) return Response.json({ items: [] });
      if (url.endsWith("/integrations/garmin/status")) return Response.json({});
      return Response.json({
        date: todayIso(), checkin: null, metrics: {}, baselines: {},
        verdict: { signals_used: 0 }, load: { day: {} },
      });
    }));
    try {
      const page = render(<TodayWindowPage hasSession />);
      expect(await screen.findByText(i18n.t("today.checklistTitle"))).toBeVisible();
      expect(screen.getByText(i18n.t("today.checklistProgress", { done: 0, total: 3 }))).toBeVisible();
      expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "0");
      expect(screen.getByRole("link", { name: i18n.t("today.checklistPlan") }))
        .toHaveAttribute("href", "/coach?onboarding=1");
      expect(screen.getByRole("link", { name: i18n.t("today.checklistData") }))
        .toHaveAttribute("href", "/settings");
      expect(screen.getByText(i18n.t("today.checklistCheckin"))).toBeVisible();

      fireEvent.click(screen.getByRole("button", { name: i18n.t("today.checklistHide") }));
      expect(screen.queryByText(i18n.t("today.checklistTitle"))).toBeNull();
      expect(window.localStorage.getItem("eh_today_checklist_hidden")).toBe("1");

      page.unmount();
      render(<TodayWindowPage hasSession />);
      await screen.findByText(i18n.t("morning.noSessions"));
      expect(screen.queryByText(i18n.t("today.checklistTitle"))).toBeNull();
    } finally {
      window.localStorage.clear();
    }
  });

  it("hides the start checklist automatically when all three steps are done", async () => {
    saveSessionToken("local-token", "local-user");
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/calendar/sessions")) return Response.json([]);
      if (url.includes("/calendar/week")) {
        return Response.json({ owner: "local-user", plan: { id: "p" }, blocks: [], days: [] });
      }
      if (url.endsWith("/plans")) {
        return Response.json({
          plans: [{ start_date: isoDayOffset(todayIso(), -7), end_date: isoDayOffset(todayIso(), 30) }],
        });
      }
      if (url.includes("/activities?limit=")) return Response.json({ items: [{ id: "a1" }] });
      if (url.endsWith("/integrations/garmin/status")) return Response.json({});
      return Response.json({
        date: todayIso(),
        checkin: { id: "c", date: todayIso(), fatigue: 3, sleep_quality: 3, note: null, tags: [] },
        metrics: {}, baselines: {}, verdict: { signals_used: 0 }, load: { day: {} },
      });
    }));
    try {
      render(<TodayWindowPage hasSession />);
      expect(await screen.findByText(i18n.t("checkin.saved"))).toBeVisible();
      expect(screen.queryByText(i18n.t("today.checklistTitle"))).toBeNull();
    } finally {
      window.localStorage.clear();
    }
  });

  it("shows previously imported stages and steps and omits a missing z-score", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({
      verdict: { signals_used: 0 }, checkin: null, baselines: {}, load: {day: {}, week: {}},
      metrics: {resting_heart_rate_bpm: {value: 54}, steps: {value: 3210}, sleep_deep_minutes: {value: 89}},
    })));
    render(<TodayWindowPage hasSession />);
    await screen.findByRole("region", { name: i18n.t("morning.recovery") });
    openReadiness();
    expect(screen.getByText("Пульс покоя").closest("li")).toHaveTextContent("54 уд/мин");
    fireEvent.click(screen.getByText("Все показатели за сегодня"));
    expect(screen.getByText("3210")).toBeVisible();
    expect(screen.getByText("89")).toBeVisible();
  });
});

it("refreshes Garmin from the morning screen without losing a check-in draft", async () => {
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, opts: RequestInit) => {
    if (url.endsWith("/garmin/status")) return Response.json({ personal: true, saved_key: true });
    if (url.endsWith("/garmin/personal")) {
      writes.push(JSON.parse(String(opts.body)));
      return Response.json({ created: 1, workouts: { imported: 0 } });
    }
    if (url.includes("/calendar/sessions")) return Response.json([{ id:"r", plan_id:"p", owner:"a", name:"Утренний бег", dsl:"30m Z2" }]);
    return Response.json({ checkin:null, verdict:{ signals_used:0 }, load:{day:{}}, baselines:{},
      metrics: writes.length ? { resting_heart_rate_bpm:{ value:51 } } : {} });
  }));
  render(<TodayWindowPage hasSession />);
  expect(await screen.findByText("Утренний бег")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Заметка"), { target: {value:"Хочу обсудить интервалы"} });
  openReadiness();
  fireEvent.click(screen.getByRole("button",{name:"Обновить данные"}));
  expect(await screen.findByText(/Garmin проверен/)).toBeVisible();
  expect(writes).toEqual([{ oldest:isoDayOffset(todayIso(),-1), newest:todayIso() }]);
  expect(screen.getByLabelText("Заметка")).toHaveValue("Хочу обсудить интервалы");
  vi.unstubAllGlobals();
});

it.each([false, true])("handles an unlinked profile or a Garmin rate limit (linked %s)", async linked => {
  const sync = vi.fn(() => Response.json({}, { status: 429 }));
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/garmin/status")) return Response.json({ personal: true, saved_key: linked });
    if (path.endsWith("/garmin/personal")) return sync();
    if (path.includes("/calendar/sessions")) return Response.json([]);
    return Response.json({ checkin:null, metrics:{}, verdict:{signals_used:0}, load:{day:{}}, baselines:{} });
  }));
  render(<TodayWindowPage hasSession />);
  await screen.findByText(i18n.t("morning.noSessions"));
  openReadiness();
  fireEvent.click(screen.getByRole("button", { name: "Обновить данные" }));
  if (linked) {
    expect(await screen.findByRole("alert")).toHaveTextContent("Garmin ограничил");
    expect(sync).toHaveBeenCalledTimes(1);
  } else {
    expect(await screen.findByRole("link", { name:"Настроить синхронизацию Garmin" })).toHaveAttribute("href", "/settings#garmin");
    expect(sync).not.toHaveBeenCalled();
  }
  vi.unstubAllGlobals();
});

it("shows personal ranges beside morning and detail measurements, including sparse history", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path.includes("/calendar/sessions")
    ? Response.json([]) : Response.json({
      checkin: null, verdict: { signals_used: 0 }, load: { day: {} }, baselines: {},
      metrics: { sleep_duration_minutes: {value: 490}, steps: {value: 0}, resting_heart_rate_bpm: {value: 50}, daytime_stress: {value: 0} },
      range_days: 30, range_min_days: 14,
      personal_ranges: { sleep_duration_minutes: {samples: 28, low: 420, high: 465},
        resting_heart_rate_bpm: {samples: 25, low: 52, high: 58},
        steps: {samples: 14, low: 0, high: 0}, daytime_stress: {samples: 4, low: null, high: null} },
    })));
  try {
    render(<TodayWindowPage hasSession />);
    await screen.findByRole("region", { name: i18n.t("morning.recovery") });
    openReadiness();
    expect(screen.getByText("Личный диапазон за предыдущие 30 дней")).toBeVisible();
    expect(screen.getByText("Обычно 7 ч 00 мин–7 ч 45 мин")).toBeVisible();
    expect(screen.getByText("Выше обычного")).toBeVisible();
    expect(screen.getByText("Ниже обычного")).toBeVisible();
    const history = screen.getByText("История: 4 из 14 дн.");
    expect(history).not.toBeVisible();
    fireEvent.click(screen.getByText("Диапазон формируется"));
    expect(history).toBeVisible();
    const sleepRow = screen.getByText("Выше обычного").closest("details")!;
    expect(sleepRow.open).toBe(false);
    fireEvent.click(sleepRow.querySelector("summary")!);
    expect(sleepRow.open).toBe(true);
    expect(sleepRow.querySelector("[role=img]")).toBeVisible();
    fireEvent.click(screen.getByText("Все показатели за сегодня"));
    expect(screen.getByText("Обычно 0")).toBeVisible();
    expect(screen.getByText("Обычно 0").closest("details")).not.toHaveTextContent(/Выше обычного|Ниже обычного/);
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each([
  { created: 1, unchanged: 0, expected: "Измерения из Open Wearables обновлены" },
  { created: 0, unchanged: 1, expected: "Новых измерений нет" },
])("handles skipped fields after retry (created $created)", async ({ created, unchanged, expected }) => {
  let attempts = 0;
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/garmin/status")) return Response.json({ cloud_connected: true });
    if (path.endsWith("/open-wearables/sync")) {
      if (++attempts === 1) return Response.json({}, { status: 429 });
      return Response.json({ created, updated: 0, unchanged, skipped: 2, workouts: { imported: 1 } });
    }
    if (path.includes("/calendar/sessions")) return Response.json([]);
    return Response.json({
      date: todayIso(), checkin: null, verdict: { signals_used: 0 }, load: { day: {} },
      metrics: {}, baselines: {}, freshness: {
        sleep: { local_date: todayIso(), provider: "oura", recorded_at: null },
        hrv: { local_date: "2026-01-01", provider: "garmin", recorded_at: null },
        rhr: null,
      },
    });
  }));
  try {
    render(<TodayWindowPage hasSession />);
    await screen.findByText(i18n.t("morning.noSessions"));
    openReadiness();
    fireEvent.click(screen.getByText("Измерения за сегодня · 1 из 3"));
    expect(screen.getByText(i18n.t("morning.retryHint"))).toBeVisible();
    expect(screen.getByText(/garmin/i)).toHaveTextContent("01.01.2026");
    fireEvent.change(screen.getByLabelText("Заметка"), { target: { value: "Черновик" } });
    const refresh = screen.getByRole("button", { name: "Обновить данные" });
    fireEvent.click(refresh);
    expect(await screen.findByRole("alert")).toHaveTextContent("Повторите позже");
    fireEvent.click(refresh);
    expect(await screen.findByRole("status")).toHaveTextContent(expected);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Заметка")).toHaveValue("Черновик");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("reloads saved measurements even when Garmin reports a partial rate limit", async () => {
  let synced = false;
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/garmin/status")) return Response.json({ personal: true, saved_key: true });
    if (path.endsWith("/garmin/personal")) {
      synced = true;
      return Response.json({ created: 1, rate_limited: true, hrv_unavailable: true });
    }
    if (path.includes("/calendar/sessions")) return Response.json([]);
    const rhr = synced ? { local_date: todayIso(), provider: "garmin", recorded_at: null } : null;
    return Response.json({
      date: todayIso(), checkin: null, verdict: { signals_used: 0 }, load: { day: {} },
      metrics: synced ? { resting_heart_rate_bpm: { value: 51 } } : {}, baselines: {},
      freshness: { sleep: null, hrv: null, rhr },
    });
  }));
  try {
    render(<TodayWindowPage hasSession />);
    await screen.findByText(i18n.t("morning.noSessions"));
    openReadiness();
    expect(screen.getByText(/За сегодня пока нет измерений/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Обновить данные" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Garmin ограничил");
    expect(screen.getByText("Измерения за сегодня · 1 из 3")).toBeVisible();
    expect(screen.getByText(/51 уд/)).toBeVisible();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("recovers the Today plan when the release restart briefly drops state-window", async () => {
  await i18n.changeLanguage("ru");
  saveSessionToken("local-token", "local-user");
  let attempts = 0;
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/state-window?")) {
      attempts += 1;
      if (attempts === 1) {
        return new Response("<html>502 Bad Gateway</html>", {
          status: 502,
          headers: { "Content-Type": "text/html" },
        });
      }
      if (attempts === 2) throw new TypeError("Failed to fetch");
      return Response.json({
        date: todayIso(), checkin: null, metrics: {}, baselines: {},
        verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 0 },
        load: { day: {} },
      });
    }
    if (attempts < 3) {
      return new Response("<html>502 Bad Gateway</html>", {
        status: 502,
        headers: { "Content-Type": "text/html" },
      });
    }
    if (url.includes("/calendar/sessions")) {
      return Response.json([{
        id: "w", plan_id: "p", owner: "local-user", name: "Easy run", dsl: "30m Z2", version: "v",
      }]);
    }
    if (url.includes("/calendar/week")) {
      return Response.json({ owner: "local-user", plan: { id: "p" }, blocks: [], days: [] });
    }
    if (url.endsWith("/plans")) return Response.json({ plans: [] });
    if (url.includes("/activities")) return Response.json({ items: [] });
    if (url.endsWith("/thresholds")) return Response.json({ thresholds: [] });
    if (url.endsWith("/integrations/garmin/status")) return Response.json({});
    return Response.json({});
  }));
  try {
    render(<TodayWindowPage hasSession />);
    expect(await screen.findByText("Easy run", {}, { timeout: 3000 })).toBeVisible();
    expect(attempts).toBe(3);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Обновить данные" })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  }
});

describe("Morning availability", () => {
  const date = "2026-12-14", tomorrow = "2026-12-15", yesterday = "2026-12-13";
  const hard = { id: "h", owner: "a", plan_id: "p", name: "Intervals", duration_sec: 3600,
    status: "planned", sport: "running", dsl: "6x (5m Z4 / 5m Z1)", version: "v" };
  const easy = { ...hard, id: "e", name: "Easy", duration_sec: 1800, dsl: "30m Z2" };
  const extra = { ...easy, id: "x", name: "Extra" };
  const calls: { path: string; body?: AvailabilityConfirmation }[] = [];
  const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
  const change = () => click("Изменились планы");
  const half = () => fireEvent.click(screen.getByLabelText("30 мин"));
  const hour = () => fireEvent.click(screen.getByLabelText("Завтра точно есть час"));

  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(date + "T12:00:00"));
    calls.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  });

  function morning(options: {
    more?: boolean; lost?: boolean; conflict?: boolean; slow?: Promise<void>;
    missing?: boolean; offline?: boolean; blocked?: boolean; savedCheckin?: boolean;
  } = {}) {
    let receipt: AvailabilityReceipt | undefined;
    let offline = options.offline;
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const path = url.split("/api/v1")[1];
      const body = init.body && JSON.parse(String(init.body));
      calls.push({ path, body });
      if (path.startsWith("/calendar/availability/")) {
        const swap = body?.tomorrow_minutes === 60;
        const preview: AvailabilityPreview = {
          action: swap ? "swap" : "replace", revision: swap ? "swap-v" : "easy-v",
          reason: swap ? "fits_both_days" : "only_easy_fits_today",
          days: [{ date, before: hard, after: easy, version: "v", source_id: "e" },
            { date: tomorrow, before: easy, after: swap ? hard : easy, version: "v", source_id: swap ? "h" : "e" }],
          week: { before: { minutes: 270, intense: 1 }, after: { minutes: swap ? 270 : 240, intense: swap ? 1 : null },
            delta_minutes: swap ? 0 : -30 },
        };
        if (path.endsWith("/preview")) {
          if (options.blocked) return Response.json({ detail: "outside_week" }, { status: 409 });
          if (!swap) await options.slow;
          return Response.json(preview);
        }
        if (path.endsWith("/apply")) {
          if (offline) { offline = false; throw new TypeError("offline"); }
          if (options.conflict) return Response.json({ detail: "stale_preview" }, { status: 409 });
          receipt = { request_id: body.request_id, preview, undone: false };
          if (options.lost) throw new TypeError("offline");
        }
        if (receipt && path.endsWith("/undo")) receipt.undone = true;
        return receipt ? Response.json(receipt) : Response.json({}, { status: 404 });
      }
      const first = receipt && !receipt.undone ? { ...easy, id: "h" } : hard;
      const planned = options.more ? [first, extra, { ...easy, id: "done", name: "Done" }] : [first];
      if (path.startsWith("/calendar/sessions")) return Response.json(planned);
      if (path.startsWith("/calendar/week")) return Response.json({ owner: "a", plan: { id: "p" },
        days: path.includes(yesterday) ? [{ date: yesterday, planned: options.missing ? [hard] : [],
          matches: [], actual: options.missing ? [] : [easy] }] : [
          { date, planned, actual: [], matches: options.more ? [{ workout_id: "done", activity_id: "fact" }] : [] },
          { date: tomorrow, planned: options.more ? [easy, extra] : [easy], matches: [], actual: [] },
        ] });
      return Response.json({ date, checkin: options.savedCheckin ? { date, fatigue: 3, sleep_quality: 3, note: "Demo" } : null, verdict: { signals_used: 0, reasons: ["no_signals"] }, metrics: {}, load: { day: {} } });
    }));
    return render(<TodayWindowPage hasSession />);
  }

  it("checks Sunday's real calendar and restores one lost apply, undo and draft across reload", async () => {
    const page = morning({ lost: true });
    expect(await screen.findByText(/Вчера записано 30 мин/)).toBeVisible();
    expect(screen.getByRole("link", { name: /Проверить/ })).toHaveAttribute("href", "/calendar?date=" + yesterday);
    fireEvent.change(screen.getByLabelText("Заметка"), { target: { value: "draft" } });
    await change();
    half();
    hour();
    expect(await screen.findByText("Обмен занятиями")).toBeVisible();
    expect(screen.getByText(/270 → 270 мин/)).toBeVisible();
    expect(screen.getByText(/Интенсивные занятия.*1 → 1/)).toBeVisible();
    await click("Применить");
    expect(await screen.findByText(/План обновлён/)).toBeVisible();
    const writes = calls.filter(c => c.path.endsWith("/apply"));
    expect(writes).toHaveLength(1);
    const id = writes[0].body!.request_id;
    expect(writes[0].body).toMatchObject({ date, available_minutes: 30, tomorrow_minutes: 60, today_id: "h",
      tomorrow_id: "e", plan_id: "p", revision: "swap-v", action: "swap", confirmed: true });
    expect(await screen.findByText("Easy")).toBeVisible();
    page.unmount();
    render(<TodayWindowPage hasSession />);
    await click("Отменить изменение");
    expect(await screen.findByText(/Изменение отменено/)).toBeVisible();
    expect(await screen.findByText("Intervals")).toBeVisible();
    expect(screen.getByLabelText("Заметка")).toBeVisible();
    expect(screen.getByLabelText("Заметка")).toHaveValue("draft");
    expect(calls.filter(c => c.path.endsWith(id))).toHaveLength(2);
    expect(calls.some(c => c.path.endsWith(id + "/undo"))).toBe(true);
  });

  it("requires a sample confirmation and keeps the original without writing", async () => {
    morning();
    await change();
    half();
    expect(await screen.findByText(/270 → 240 мин.*−30/)).toBeVisible();
    expect(screen.getByText(/Интенсивные занятия.*нет данных/)).toBeVisible();
    expect(screen.getByText(/30m Z2/)).toBeVisible();
    const apply = screen.getByRole("button", { name: "Применить" });
    expect(apply).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/Подтверждаю замену/));
    expect(apply).toBeEnabled();
    await click("Оставить план");
    expect(calls.filter(c => c.body).map(c => c.path)).toEqual(["/calendar/availability/preview"]);
  });

  it("excludes matched workouts and requires an explicit selection for each day", async () => {
    morning({ more: true });
    await change();
    expect(screen.queryByRole("option", { name: /Done/ })).toBeNull();
    fireEvent.change(screen.getByLabelText("Занятие сегодня"), { target: { value: "h" } });
    half();
    expect(calls.filter(c => c.body)).toHaveLength(0);
    fireEvent.change(screen.getByLabelText("Занятие завтра"), { target: { value: "e" } });
    expect(await screen.findByText(/270 → 240 мин/)).toBeVisible();
  });

  it("discards an old preview and makes a conflict require fresh review", async () => {
    const slow = Promise.withResolvers<void>();
    morning({ conflict: true, slow: slow.promise });
    await change();
    half();
    hour();
    await screen.findByText("Обмен занятиями");
    slow.resolve();
    await click("Применить");
    expect(await screen.findByRole("alert")).toHaveTextContent(/изменил/i);
    expect(screen.queryByRole("button", { name: "Применить" })).toBeNull();
    await click("Обновить и пересмотреть");
    expect(calls.filter(c => c.path.endsWith("/apply"))).toHaveLength(1);
    expect(sessionStorage.length).toBe(0);
  });

  it("does not call an absent recording a missed workout, or offer cross-week writes", async () => {
    morning({ missing: true, blocked: true });
    expect(await screen.findByText(/Выполненная тренировка пока не записана/)).toBeVisible();
    expect(screen.queryByText(/пропущен|reasons\./i)).toBeNull();
    expect(screen.getByRole("link", { name: /Проверить/ })).toHaveAttribute("href", "/calendar?date=" + yesterday);
    await change();
    fireEvent.click(screen.getByLabelText("Отдых"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/одной недели/);
    expect(screen.queryByRole("button", { name: "Применить" })).toBeNull();
    expect(calls.find(c => c.body)?.body?.available_minutes).toBe(0);
  });

  it("retries an unresolved request only on demand, with exactly the same body", async () => {
    morning({ offline: true });
    await change();
    half();
    hour();
    await click("Применить");
    await screen.findByText(/Подтверждения пока нет/);
    const writes = () => calls.filter(c => c.path.endsWith("/apply"));
    expect(writes()).toHaveLength(1);
    await click("Повторить тот же запрос");
    expect(await screen.findByText(/План обновлён/)).toBeVisible();
    expect(writes()).toEqual([writes()[0], writes()[0]]);
  });

  it("keeps demo read-only", async () => {
    localStorage.setItem("eh_access_token", "demo");
    localStorage.setItem("eh_demo", "1");
    morning({ savedCheckin: true });
    await screen.findByText("Intervals");
    fireEvent.click(screen.getByText(i18n.t("morning.feeling")));
    expect(screen.queryByText("Изменились планы")).toBeNull();
    expect(screen.getByLabelText("Заметка")).toBeDisabled();
  });
});

it("gives an empty morning one direct planning action and explains both check-in scales", async () => {
  await i18n.changeLanguage("ru");
  saveSessionToken("local-token", "local-user");
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.includes("/calendar/sessions")) return Response.json([]);
    if (path.includes("/calendar/week")) return Response.json({
      owner: "local-user", days: [{ date: isoDayOffset(todayIso(), -1), planned: [], actual: [] }],
    });
    const fresh = { local_date: todayIso(), provider: "Garmin" };
    return Response.json({ date: todayIso(), checkin: null, metrics: {}, baselines: {},
      verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 3 },
      load: { day: {} }, freshness: { sleep: fresh, hrv: fresh, rhr: fresh } });
  }));
  render(<TodayWindowPage hasSession />);
  expect(await screen.findByRole("link", { name: "Запланировать тренировку" })).toHaveAttribute("href", "/calendar?add=today");
  expect(screen.queryByText(i18n.t("today.noRecordedDuration"))).toBeNull();
  expect(screen.queryByText(i18n.t("today.analysisYesterdayEmpty"))).toBeNull();
  expect(screen.queryByText(i18n.t("today.import"))).toBeNull();
  expect(screen.getByRole("option", { name: "5 · Очень сильная" })).toBeInTheDocument();
  expect(screen.getByRole("option", { name: "5 · Отлично" })).toBeInTheDocument();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it.each(["ru", "en"])("keeps a calm Today hierarchy without nested details (%s)", async (lang) => {
  await i18n.changeLanguage(lang);
  vi.stubGlobal("fetch", vi.fn(async (path: string) => path.includes("/calendar/sessions")
    ? Response.json([{ id: "w", plan_id: "p", owner: "me", name: "Easy run", dsl: "30m Z2",
      duration_sec: 1800, version: "v" }])
    : Response.json({
      date: todayIso(), checkin: null, metrics: { sleep_duration_minutes: { value: 450 } },
      baselines: {}, verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 2 },
      load: { day: { planned_seconds: 1800 }, week: {} },
      range_days: 30, range_min_days: 14,
      personal_ranges: { sleep_duration_minutes: { samples: 20, low: 420, high: 480 } },
    })));
  try {
    render(<TodayWindowPage hasSession />);
    const state = await screen.findByRole("heading", { name: i18n.t("today.stateTitle") });
    const plan = screen.getByRole("heading", { name: i18n.t("today.planTitle") });
    const feel = screen.getByRole("heading", { name: i18n.t("today.feelingTitle") });
    expect(state.compareDocumentPosition(plan) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(plan.compareDocumentPosition(feel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelectorAll("details details")).toHaveLength(0);
    fireEvent.click(screen.getByText("Easy run"));
    expect(screen.getByText("30m Z2")).toBeVisible();
    expect(document.querySelectorAll("details details")).toHaveLength(0);
    expect(screen.getByText(i18n.t("today.sleep"))).not.toBeVisible();
    openReadiness();
    expect(screen.getByText(i18n.t("today.sleep"))).toBeVisible();
    expect(document.querySelectorAll("details details")).toHaveLength(0);
  } finally {
    await i18n.changeLanguage("ru");
    vi.unstubAllGlobals();
  }
});

it("supports one-tap check-in buttons and shows workout profile bars and inline range spark", async () => {
  await i18n.changeLanguage("ru");
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options?: RequestInit) => {
    if (options?.method === "PUT") {
      const body = JSON.parse(String(options.body));
      writes.push(body);
      return Response.json(body);
    }
    if (path.includes("/calendar/sessions")) {
      return Response.json([{
        id: "w1", plan_id: "p", owner: "me", name: "Tempo run",
        dsl: "15m Z2\n3x (10m Z4 / 3m Z1)\n15m Z1", duration_sec: 4200, version: "v",
      }]);
    }
    return Response.json({
      date: todayIso(),
      checkin: null,
      metrics: { sleep_duration_minutes: { value: 450 } },
      baselines: {},
      verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 2 },
      load: { day: { planned_seconds: 4200 }, week: {} },
      range_days: 30,
      range_min_days: 14,
      personal_ranges: { sleep_duration_minutes: { samples: 20, low: 420, high: 480 } },
    });
  }));
  try {
    render(<TodayWindowPage hasSession />);
    expect(await screen.findByText("Tempo run")).toBeVisible();
    expect(document.querySelector(".today-session-summary .lib-profile-bars")).not.toBeNull();
    expect(document.querySelector(".today-metric-spark")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Усталость: 2 / }));
    fireEvent.click(screen.getByRole("button", { name: /^Качество сна: 5 / }));
    expect(screen.getByLabelText("Усталость")).toHaveValue("2");
    expect(screen.getByLabelText("Качество сна")).toHaveValue("5");
    fireEvent.click(screen.getByRole("button", { name: "Сохранить чек-ин" }));
    expect(writes).toEqual([{
      date: todayIso(), fatigue: 2, sleep_quality: 5, note: null, tags: [],
    }]);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("Today collapsible readiness and workout compliance", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hides detailed recovery tiles by default and renders deep on-plan workout compliance", async () => {
    const day = todayIso();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/calendar/sessions")) {
        return Response.json([{
          id: "w1", plan_id: "p1", owner: "me", name: "LT2 5x5",
          sport: "cycling", dsl: "10m Z2\n5x (5m Z4 / 3m Z1)\n10m Z1", version: "v1",
        }]);
      }
      if (url.includes("/calendar/week")) {
        if (!url.includes(day)) return Response.json({ owner: "me", plan: { id: "p1" }, days: [] });
        return Response.json({
          owner: "me",
          plan: { id: "p1" },
          days: [{
            date: day,
            planned: [{
              id: "w1", name: "LT2 5x5", sport: "cycling", duration_sec: 4080,
              status: "planned", dsl: "10m Z2\n5x (5m Z4 / 3m Z1)\n10m Z1", version: "v1",
            }],
            actual: [{
              id: "a1", name: "Ride", sport: "bike", duration_sec: 4080,
              distance_m: 24400, time: "11:36",
            }],
            matches: [{
              workout_id: "w1",
              activity_id: "a1",
              compliance: {
                overall_pct: 94.0,
                duration_pct: 100.0,
                target_pct: 90.8,
                planned_duration_sec: 4080,
                actual_duration_sec: 4080,
                duration_delta_sec: 0,
                work_intervals_total: 5,
                work_intervals_hit: 5,
                work_intervals_partial: 0,
                alignment_shift_sec: 0,
                band: "on_plan",
                channel: "power",
                steps: [
                  { index: 0, duration_sec: 600, measured_sec: 600, in_target_sec: 580, in_target_pct: 96.7, step_score_pct: 96.7, mean_value: 170, zone: 2, is_work: false, status: "hit" },
                  { index: 1, duration_sec: 300, measured_sec: 300, in_target_sec: 280, in_target_pct: 93.3, step_score_pct: 93.3, mean_value: 260, zone: 4, is_work: true, status: "hit" },
                ],
              },
            }],
          }],
        });
      }
      if (url.includes("/activities")) {
        return Response.json({
          items: [{
            id: "a1", owner_id: "me", sport: "bike", name: "Ride",
            start_at: `${day}T11:36:00`, duration_sec: 4080, distance_m: 24400,
            merged_into_id: null,
          }],
        });
      }
      return Response.json({
        date: day, checkin: null, baselines: {},
        verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 3 },
        metrics: {
          sleep_duration_minutes: { value: 500 },
          hrv_rmssd_ms: { value: 50 },
          resting_heart_rate_bpm: { value: 48 },
        },
        load: { day: { planned_seconds: 4080, actual_seconds: 4080 }, week: {} },
      });
    }));

    render(<TodayWindowPage hasSession />);
    expect(await screen.findByText("LT2 5x5")).toBeVisible();
    // Readiness metrics start collapsed into a single summary strip.
    expect(screen.getByText(/Сон 8 ч 20 мин · ВСР 50 · ЧСС 48/)).toBeVisible();
    expect(screen.getByText("Пульс покоя")).not.toBeVisible();
    openReadiness();
    expect(screen.getByText("Пульс покоя")).toBeVisible();

    // Workout card clearly shows completed on-plan status, compliance chips, and attached recording.
    expect(screen.getByRole("heading", { name: "Выполнено сегодня" })).toBeVisible();
    expect(screen.getByText("✓ Выполнено · 94%")).toBeVisible();
    expect(screen.getByText("Интервалы 5/5")).toBeVisible();
    expect(screen.getByText(/По цели 91% · мощность/)).toBeVisible();
    expect(screen.getByText(/24\.4 км/)).toBeVisible();
    expect(screen.queryByText("Есть связь с записью")).toBeNull();
    expect(document.querySelectorAll("[data-step-status='hit']")).toHaveLength(2);
  });

  it("shows partial compliance with missed steps and renders unplanned recordings clearly", async () => {
    const day = todayIso();
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("/calendar/sessions")) {
        return Response.json([{
          id: "w1", plan_id: "p1", owner: "me", name: "LT2 5x5",
          sport: "cycling", dsl: "10m Z2\n5x (5m Z4 / 3m Z1)", version: "v1",
        }]);
      }
      if (url.includes("/calendar/week")) {
        if (!url.includes(day)) return Response.json({ owner: "me", plan: { id: "p1" }, days: [] });
        return Response.json({
          owner: "me",
          plan: { id: "p1" },
          days: [{
            date: day,
            planned: [{
              id: "w1", name: "LT2 5x5", sport: "cycling", duration_sec: 4080,
              status: "planned", dsl: "10m Z2\n5x (5m Z4 / 3m Z1)", version: "v1",
            }],
            actual: [{ id: "a1", name: "Ride", sport: "bike", duration_sec: 2940, distance_m: 17800, time: "11:36" }],
            matches: [{
              workout_id: "w1",
              activity_id: "a1",
              compliance: {
                overall_pct: 72.0,
                duration_pct: 72.1,
                target_pct: 71.9,
                planned_duration_sec: 4080,
                actual_duration_sec: 2940,
                duration_delta_sec: -1140,
                work_intervals_total: 5,
                work_intervals_hit: 3,
                work_intervals_partial: 0,
                alignment_shift_sec: 0,
                band: "partial",
                channel: "hr",
                steps: [
                  { index: 0, duration_sec: 600, measured_sec: 600, in_target_sec: 550, in_target_pct: 91.7, step_score_pct: 91.7, mean_value: 140, zone: 2, is_work: false, status: "hit" },
                  { index: 1, duration_sec: 300, measured_sec: 0, in_target_sec: 0, in_target_pct: null, step_score_pct: 0, mean_value: null, zone: 4, is_work: true, status: "missed" },
                ],
              },
            }],
          }],
        });
      }
      if (url.includes("/activities")) {
        return Response.json({
          items: [
            { id: "a1", owner_id: "me", sport: "bike", name: "Ride", start_at: `${day}T11:36:00`, duration_sec: 2940, distance_m: 17800, merged_into_id: null },
            { id: "a2", owner_id: "me", sport: "run", name: "Evening jog", start_at: `${day}T18:10:00`, duration_sec: 1200, distance_m: 3500, merged_into_id: null },
          ],
        });
      }
      return Response.json({
        date: day, checkin: null, baselines: {}, metrics: {},
        verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 3 },
        load: { day: { planned_seconds: 4080, actual_seconds: 4140 }, week: {} },
      });
    }));

    render(<TodayWindowPage hasSession />);
    expect(await screen.findByText("Частично · 72%")).toBeVisible();
    expect(screen.getByText(/Короче плана на 19 мин/)).toBeVisible();
    expect(screen.getByText("Интервалы 3/5")).toBeVisible();
    expect(document.querySelectorAll("[data-step-status='missed']")).toHaveLength(1);
    expect(screen.getByText("Evening jog")).toBeVisible();
    expect(screen.getByText("✓ Вне плана")).toBeVisible();
  });
});

describe("Today workout purpose", () => {
  const today = todayIso();
  const mondayOffset = -((new Date(today + "T12:00:00Z").getUTCDay() + 6) % 7);
  const weekDates = Array.from({ length: 7 }, (_, index) => isoDayOffset(today, mondayOffset + index));

  function week(planned: any[], goal?: string) {
    return {
      owner: "me", role: "owner",
      plan: {
        id: "p", name: "Season",
        start: isoDayOffset(today, -14), end: isoDayOffset(today, 28),
        ...(goal ? { goal } : {}),
      },
      blocks: [{ name: "Build", start: isoDayOffset(today, -7), end: isoDayOffset(today, 7) }],
      days: weekDates.map(date => ({
        date, planned: date === today ? planned : [], actual: [], matches: [],
      })),
    };
  }

  function mockToday(sessions: any[], weekBody: any, methodology?: unknown) {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const path = String(url);
      if (path.includes("/calendar/sessions")) return Response.json(sessions);
      if (path.includes("/calendar/week")) return Response.json(weekBody);
      if (path.includes("/methodology")) {
        return Response.json(methodology ?? { templates: [], science: [] });
      }
      if (path.endsWith("/plans")) return Response.json({ plans: [] });
      if (path.includes("/activities")) return Response.json({ items: [] });
      if (path.includes("/integrations/")) return Response.json({});
      return Response.json({
        date: today, checkin: null, metrics: {}, baselines: {},
        verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 3 },
        load: { day: { planned_seconds: null, actual_seconds: null }, week: {} },
      });
    }));
  }

  function card(index: number) {
    const items = document.querySelectorAll<HTMLDetailsElement>(".today-session-item");
    expect(items.length).toBeGreaterThan(index);
    return items[index];
  }

  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    window.localStorage.clear();
  });
  afterEach(async () => {
    await i18n.changeLanguage("ru");
    vi.unstubAllGlobals();
  });

  it("gives each of two pre-scheduled sessions its own full analysis and weekly role", async () => {
    const easy = { id: "easy", sport: "running", owner: "me", plan_id: "p", name: "Easy run", dsl: "45m Z2", version: "v1" };
    const hard = { id: "hard", sport: "running", owner: "me", plan_id: "p", name: "Threshold run", dsl: "3x (8m Z4 / 3m Z1)", version: "v1" };
    mockToday([easy, hard], week([
      { ...easy, duration_sec: 2700, status: "planned" },
      { ...hard, duration_sec: 3300, status: "planned" },
    ], "endurance"));
    render(<TodayWindowPage hasSession />);
    await screen.findByText("Easy run");
    expect(document.querySelectorAll(".today-session-item")).toHaveLength(2);

    const easyCard = card(0);
    fireEvent.click(within(easyCard).getByText("Easy run"));
    const easyText = within(easyCard);
    for (const label of ["Зачем эта тренировка", "Что развивает", "До тренировки", "Во время тренировки", "После тренировки", "На что обратить внимание"]) {
      expect(easyText.getByText(label)).toBeVisible();
    }
    expect(easyText.getByText(/более интенсивная работа/)).toBeVisible();
    expect(easyText.getByText(/Связь с целью/).closest("p")).toHaveTextContent("Выносливость");
    expect(easyText.getByText(/Неделя 3/)).toBeVisible();
    expect(easyText.getByText(/45 мин из 100 мин/)).toBeVisible();

    const hardCard = card(1);
    fireEvent.click(within(hardCard).getByText("Threshold run"));
    const hardText = within(hardCard);
    expect(hardText.getByText(/Сегодня в плане интенсивная работа/)).toBeVisible();
    expect(hardText.getByText(/Серия отрезков с паузами/)).toBeVisible();
    expect(hardText.getByText(/Связь с целью/).closest("p")).toHaveTextContent("Выносливость");
    expect(hardText.getByText(/55 мин из 100 мин/)).toBeVisible();
    expect(easyText.queryByText(/Серия отрезков с паузами/)).toBeNull();
  });

  it("keeps the purpose and weekly role for a session moved to today", async () => {
    const moved = { id: "moved", sport: "running", owner: "me", plan_id: "p", name: "Tempo run", dsl: "2x (10m Z3 / 5m Z1)", version: "v2" };
    mockToday([moved], week([{ ...moved, duration_sec: 3600, status: "planned" }], "speed"));
    render(<TodayWindowPage hasSession />);
    await screen.findByText("Tempo run");
    const movedCard = card(0);
    fireEvent.click(within(movedCard).getByText("Tempo run"));
    const movedText = within(movedCard);
    expect(movedText.getByText(/Серия отрезков с паузами/)).toBeVisible();
    expect(movedText.getByText(/Роль в неделе/).closest("p")).toHaveTextContent("На эту неделю по плану только это занятие");
    expect(movedText.getByText(/Связь с целью/).closest("p")).toHaveTextContent("Скорость");
    expect(movedText.getByText(/60 мин из 60 мин/)).toBeVisible();
  });

  it.each(["ru", "en"])("does not invent a goal when the plan has none (%s)", async (lang) => {
    await i18n.changeLanguage(lang);
    const easy = { id: "easy", sport: "running", owner: "me", plan_id: "p", name: "Easy run", dsl: "45m Z2", version: "v1" };
    mockToday([easy], week([{ ...easy, duration_sec: 2700, status: "planned" }]));
    render(<TodayWindowPage hasSession />);
    await screen.findByText("Easy run");
    const easyCard = card(0);
    fireEvent.click(within(easyCard).getByText("Easy run"));
    const easyText = within(easyCard);
    if (lang === "ru") {
      expect(easyText.queryByText("Связь с целью")).toBeNull();
      expect(easyText.getByText(/Роль в неделе/).closest("p")).toBeVisible();
      expect(easyText.getByText("Что развивает")).toBeVisible();
      expect(easyText.queryByText(/Выносливость|Скорость|Сила и мощность/)).toBeNull();
    } else {
      expect(easyText.queryByText("Link to your goal")).toBeNull();
      expect(easyText.getByText(/Role in the week/).closest("p")).toBeVisible();
      expect(easyText.getByText("What it develops")).toBeVisible();
      expect(easyText.queryByText(/Endurance|Speed|Strength and power/)).toBeNull();
    }
  });

  it.each(["ru", "en"])("shows no workout analysis on a rest day without sessions (%s)", async (lang) => {
    await i18n.changeLanguage(lang);
    mockToday([], week([], "endurance"));
    render(<TodayWindowPage hasSession />);
    expect(await screen.findByText(i18n.t("morning.noSessions"))).toBeVisible();
    expect(document.querySelector(".today-session-item")).toBeNull();
    expect(screen.queryByText(i18n.t("purpose.why"))).toBeNull();
    expect(screen.queryByText(i18n.t("purpose.role"))).toBeNull();
  });

  it("opens research inside a Today workout without nested details", async () => {
    const run = { id: "run", sport: "running", owner: "me", plan_id: "p", name: "Threshold run", dsl: "3x (8m Z4 / 3m Z1)", version: "v1" };
    mockToday([run], week([{ ...run, duration_sec: 2100, status: "planned" }], "speed"), {
      templates: [{
        slug: "threshold-run", title: "Threshold run", sport: "running",
        dsl: "3x (8m Z4 / 3m Z1)", summary: "Контроль порога", category: "threshold",
        science_ids: ["study"], duration_sec: 2100, distance_m: null, brick_sessions: null,
      }],
      science: [{
        id: "study", title: "Работа у порога", summary: "Обзор", evidence_level: "moderate",
        sources: ["https://pubmed.ncbi.nlm.nih.gov/36900796/"], related_axes: [],
      }],
    });
    render(<TodayWindowPage hasSession />);
    await screen.findByText("Threshold run");
    const runCard = card(0);
    fireEvent.click(within(runCard).getByText("Threshold run"));
    expect(await within(runCard).findByText("Контроль порога")).toBeVisible();
    expect(document.querySelectorAll("details details")).toHaveLength(0);
    const button = within(runCard).getByRole("button", { name: "Исследования" });
    const panelId = button.getAttribute("aria-controls");
    expect(panelId).toBeTruthy();
    const panel = document.getElementById(panelId!);
    expect(panel).not.toBeNull();
    expect(panel).not.toBeVisible();
    expect(button).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(panel).toBeVisible();
    expect(within(runCard).getByText("Работа у порога")).toBeVisible();
  });

  it("links research toggles to distinct panels on two Today cards", async () => {
    const first = { id: "run-a", sport: "running", owner: "me", plan_id: "p", name: "Threshold A", dsl: "3x (8m Z4 / 3m Z1)", version: "v1" };
    const second = { id: "run-b", sport: "running", owner: "me", plan_id: "p", name: "Threshold B", dsl: "3x (8m Z4 / 3m Z1)", version: "v1" };
    const science = [{
      id: "study", title: "Работа у порога", summary: "Обзор", evidence_level: "moderate",
      sources: ["https://pubmed.ncbi.nlm.nih.gov/36900796/"], related_axes: [],
    }];
    const template = (title: string, slug: string) => ({
      slug, title, sport: "running", dsl: "3x (8m Z4 / 3m Z1)", summary: "Контроль порога",
      category: "threshold", science_ids: ["study"], duration_sec: 2100, distance_m: null, brick_sessions: null,
    });
    mockToday([first, second], week([
      { ...first, duration_sec: 2100, status: "planned" },
      { ...second, duration_sec: 2100, status: "planned" },
    ], "speed"), {
      templates: [template("Threshold A", "threshold-a"), template("Threshold B", "threshold-b")],
      science,
    });
    render(<TodayWindowPage hasSession />);
    await screen.findByText("Threshold A");
    const firstCard = card(0);
    const secondCard = card(1);
    fireEvent.click(within(firstCard).getByText("Threshold A"));
    fireEvent.click(within(secondCard).getByText("Threshold B"));
    await within(firstCard).findByText("Контроль порога");
    await within(secondCard).findByText("Контроль порога");
    const firstButton = within(firstCard).getByRole("button", { name: "Исследования" });
    const secondButton = within(secondCard).getByRole("button", { name: "Исследования" });
    const firstPanelId = firstButton.getAttribute("aria-controls");
    const secondPanelId = secondButton.getAttribute("aria-controls");
    expect(firstPanelId).toBeTruthy();
    expect(secondPanelId).toBeTruthy();
    expect(firstPanelId).not.toBe(secondPanelId);
    expect(document.getElementById(firstPanelId!)).not.toBeNull();
    expect(document.getElementById(secondPanelId!)).not.toBeNull();
    fireEvent.click(firstButton);
    expect(firstButton).toHaveAttribute("aria-expanded", "true");
    expect(secondButton).toHaveAttribute("aria-expanded", "false");
    expect(document.getElementById(firstPanelId!)).toBeVisible();
    expect(document.getElementById(secondPanelId!)).not.toBeVisible();
  });
});

it("renders a completed non-demo mixed cycling workout with zones, watts and structured comments", async () => {
  await i18n.changeLanguage("ru");
  saveSessionToken("local-token", "local-user");
  const today = todayIso();
  const mixed = {
    id: "mixed-cycling", sport: "cycling", owner: "local-user", plan_id: "p",
    name: "Смешанная велосипедная тренировка", dsl: MIXED_CYCLING_DSL, version: "v1",
  };
  const weekBody = {
    owner: "local-user", role: "owner",
    plan: {
      id: "p", name: "План на выносливость",
      start: isoDayOffset(today, -7), end: isoDayOffset(today, 30), goal: "endurance",
    },
    blocks: [{ name: "База", start: isoDayOffset(today, -7), end: isoDayOffset(today, 30) }],
    days: Array.from({ length: 7 }, (_, index) => {
      const date = isoDayOffset(today, index - 3);
      return {
        date,
        actual: date === today
          ? [{ id: "a", name: "Смешанная велосипедная тренировка", sport: "bike", duration_sec: 8940, distance_m: 42000, time: "09:10" }]
          : [],
        planned: date === today
          ? [{
            ...mixed, duration_sec: 9000, status: "planned",
            choice: { mode: "auto", revision: null, sport: "cycling" },
          }]
          : [],
        matches: date === today
          ? [{ workout_id: "mixed-cycling", activity_id: "a", compliance: MIXED_CYCLING_COMPLIANCE }]
          : [],
      };
    }),
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (url.includes("/state-window?")) return Response.json({
      date: today, checkin: null, metrics: {}, baselines: {},
      verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 0, score: 76 },
      load: { day: { planned_seconds: 9000, actual_seconds: 8940 }, week: {} },
      missing: [], freshness: { sleep: null, hrv: null, rhr: null },
    });
    if (url.includes("/calendar/sessions")) return Response.json([mixed]);
    if (url.includes("/calendar/week")) return Response.json(weekBody);
    if (url.endsWith("/plans")) return Response.json({ plans: [] });
    if (url.includes("/activities")) return Response.json({ items: [] });
    if (url.endsWith("/thresholds")) return Response.json({ thresholds: [] });
    if (url.endsWith("/integrations/garmin/status")) return Response.json({});
    if (url.includes("/methodology")) return Response.json({
      locale: "ru",
      axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
      science: [], collections: [], templates: [],
    });
    if (url.endsWith("/athlete-facts")) return Response.json({ facts: [] });
    if (url.includes("/social/cards")) return Response.json([]);
    return Response.json({});
  }));
  try {
    render(<TodayWindowPage hasSession />);
    const name = await screen.findByText("Смешанная велосипедная тренировка");
    expect(name).toBeVisible();
    const chart = screen.getByRole("img", { name: /График нагрузки тренировки/ });
    expect(chart.querySelectorAll(".today-load-seg[data-zone='2'][data-role='work']")).toHaveLength(2);
    expect(chart.querySelectorAll(".today-load-seg[data-role='recovery'][data-zone='2']")).toHaveLength(0);
    expect(chart).toHaveTextContent("91 мин · Z2");
    expect(chart).toHaveTextContent("30 с · 215 Вт");
    expect(chart).not.toHaveTextContent("отд");
    fireEvent.click(name.closest("summary")!);
    expect(await screen.findByText("Зачем эта тренировка")).toBeVisible();
    expect(screen.getByText(/После двух отрезков по 10 минут на 210–220 Вт нужно ещё 91 минуту ехать ровно в Z2/)).toBeVisible();
    expect(screen.getByText(/Сумма шагов задания — 149 минут 30 секунд — на 30 секунд меньше плановой длительности/)).toBeVisible();
    expect(screen.getByText("План", { exact: true })).toBeVisible();
    expect(screen.getByText("Результат", { exact: true })).toBeVisible();
    expect(screen.getByText(/Сравните начало и конец самого длинного аэробного блока по мощности/)).toBeVisible();
    expect(screen.queryByText("До тренировки")).toBeNull();
    expect(screen.queryByText(/У занятия нет|Указаны в описании|Сверяйтесь|входит в недельный план/)).toBeNull();
    expect(screen.queryByText(i18n.t("guest.readOnly"))).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    localStorage.clear();
    sessionStorage.clear();
  }
});
