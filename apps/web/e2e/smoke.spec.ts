import ru from "../src/locales/ru.json" with { type: "json" };
import en from "../src/locales/en.json" with { type: "json" };
import { expect, test, type Page } from "@playwright/test";

type Locale = "ru" | "en";

const COPY: Record<Locale, {
  morning: string;
  signIn: string;
  demo: string;
  demoHint: string;
  readOnly: string;
  stateTitle: string;
  planTitle: string;
  freshnessComplete: string;
  verdictReady: string;
  workout: string;
  duration: string;
  calendar: string;
  settings: string;
  quickStart: string;
  uploadTitle: string;
  uploadHint: string;
  pick: string;
  wearables: string;
  garmin: string;
  signOut: string;
  guestSignIn: string;
  loginRequired: string;
}> = {
  ru: {
    morning: "Мой день",
    signIn: "Открыть мой дневник",
    demo: "Посмотреть демо",
    demoHint: "В демо можно посмотреть дневник спортсмена без регистрации.",
    readOnly: "Демо · Только просмотр",
    stateTitle: "Состояние и свежесть",
    planTitle: "План на сегодня",
    freshnessComplete: "Измерения за сегодня · 3 из 3",
    verdictReady: "Можно по плану",
    workout: "Easy aerobic run",
    duration: "45 мин",
    calendar: "Календарь",
    settings: "Настройки",
    quickStart: "Быстрый старт",
    uploadTitle: "Импорт из файла",
    uploadHint: "FIT, GPX или TCX — файл тренировки с часов.",
    pick: "Выбрать файлы",
    wearables: "Устройства и Apple Health",
    garmin: "Garmin Connect",
    signOut: "Выйти",
    guestSignIn: "Войти",
    loginRequired: "Войдите, чтобы управлять настройками.",
  },
  en: {
    morning: "My day",
    signIn: "Open my journal",
    demo: "View demo",
    demoHint: "Explore a sample athlete’s journal without signing up.",
    readOnly: "Demo · Read only",
    stateTitle: "State and freshness",
    planTitle: "Today’s plan",
    freshnessComplete: "Today’s readings · 3 of 3",
    verdictReady: "Go as planned",
    workout: "Easy aerobic run",
    duration: "45 min",
    calendar: "Calendar",
    settings: "Settings",
    quickStart: "Quick start",
    uploadTitle: "Import from file",
    uploadHint: "FIT, GPX or TCX — a workout file from your watch.",
    pick: "Choose files",
    wearables: "Devices and Apple Health",
    garmin: "Garmin Connect",
    signOut: "Sign out",
    guestSignIn: "Sign in",
    loginRequired: "Sign in to manage settings.",
  },
};

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function isoOffset(iso: string, days: number): string {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function mondayOf(iso: string): string {
  const day = new Date(`${iso}T12:00:00Z`).getUTCDay();
  return isoOffset(iso, -((day + 6) % 7));
}

function demoPlan(today: string) {
  return {
    id: "plan-demo",
    name: "Demo season",
    goal: "endurance",
    experience: "beginner_lt_1y",
    season_structure: "linear",
    intensity_distribution: "polarized_80_20",
    workout_focus: "endurance",
    start_date: isoOffset(today, -30),
    end_date: isoOffset(today, 90),
    created_at: `${today}T08:00:00Z`,
    updated_at: `${today}T08:00:00Z`,
  };
}

function todaySession() {
  return {
    id: "w-today",
    sport: "running",
    owner: "demo-owner",
    plan_id: "plan-demo",
    name: "Easy aerobic run",
    dsl: "30m Z2",
    version: "v1",
  };
}

function scheduledToday() {
  return {
    ...todaySession(),
    duration_sec: 2700,
    status: "planned",
    choice: { mode: "auto", revision: null, sport: "running" },
  };
}

function calendarWeek(day: string, planId: string | null) {
  const today = todayIso();
  const monday = mondayOf(day);
  const dates = Array.from({ length: 7 }, (_, index) => isoOffset(monday, index));
  return {
    owner: "demo-owner",
    role: "owner",
    plan: {
      id: planId || "plan-demo",
      name: "Demo season",
      goal: "endurance",
      start: isoOffset(today, -30),
      end: isoOffset(today, 90),
    },
    blocks: [],
    days: dates.map((date) => ({
      date,
      actual: [],
      planned: date === today ? [scheduledToday()] : [],
      matches: [],
    })),
  };
}

function stateWindow(today: string) {
  return {
    date: today,
    zone_offset: "+00:00",
    freshness: {
      sleep: { local_date: today, provider: "Garmin", recorded_at: `${today}T06:10:00Z` },
      hrv: { local_date: today, provider: "Garmin", recorded_at: `${today}T06:10:00Z` },
      rhr: { local_date: today, provider: "Garmin", recorded_at: `${today}T06:10:00Z` },
    },
    verdict: {
      code: "ready",
      intensity: "as_planned",
      reasons: [],
      score: 78,
      signals_used: 3,
    },
    metrics: {
      sleep_duration_minutes: {
        value: 450,
        unit: "min",
        provider: "Garmin",
        source_app: null,
        device: "Forerunner",
        device_id: "demo-device",
        origin: "garmin",
        recorded_at: `${today}T06:10:00Z`,
      },
      hrv_rmssd_ms: {
        value: 64,
        unit: "ms",
        provider: "Garmin",
        source_app: null,
        device: "Forerunner",
        device_id: "demo-device",
        origin: "garmin",
        recorded_at: `${today}T06:10:00Z`,
      },
      resting_heart_rate_bpm: {
        value: 51,
        unit: "bpm",
        provider: "Garmin",
        source_app: null,
        device: "Forerunner",
        device_id: "demo-device",
        origin: "garmin",
        recorded_at: `${today}T06:10:00Z`,
      },
    },
    baselines: {},
    personal_ranges: {},
    checkin: null,
    load: {
      day: { planned_seconds: 2700, actual_seconds: null, ratio: null, status: "planned" },
      week: { planned_seconds: 9000, actual_seconds: null, ratio: null, status: "planned" },
    },
    missing: [],
  };
}

async function mockApi(page: Page) {
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (
      url.protocol === "data:"
      || url.protocol === "blob:"
      || url.hostname === "127.0.0.1"
      || url.hostname === "localhost"
    ) {
      await route.continue();
      return;
    }
    await route.abort("blockedbyclient");
  });
  await page.route("https://api.github.com/repos/dream77r/endurance-hunters", (route) =>
    route.fulfill({ json: { stargazers_count: 42 } }),
  );
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/, "");
    const method = request.method();
    const today = todayIso();
    let body: unknown = {};

    if (path === "/public/status") {
      body = {
        demo_enabled: true,
        email_registration_enabled: true,
        telegram_enabled: true,
        passkey_enabled: true,
      };
    } else if (path === "/auth/demo" && method === "POST") {
      body = { user_id: "demo-user", access_token: "demo-token" };
    } else if (path === "/state-window" && method === "GET") {
      body = stateWindow(today);
    } else if (path === "/calendar/week") {
      body = calendarWeek(url.searchParams.get("date") || today, url.searchParams.get("plan_id"));
    } else if (path === "/calendar/sessions") {
      body = [todaySession()];
    } else if (path === "/plans" && method === "GET") {
      body = { plans: [demoPlan(today)] };
    } else if (/^\/plans\/[^/]+\/workouts$/.test(path) && method === "GET") {
      body = { workouts: [] };
    } else if (path === "/thresholds" && method === "GET") {
      body = { thresholds: [] };
    } else if (path === "/ai/proposals" && method === "GET") {
      body = { proposals: [] };
    } else if (path === "/calendar/athletes") {
      body = [];
    } else if (path === "/calendar/templates") {
      body = [];
    } else if (path === "/methodology") {
      body = {
        locale: url.searchParams.get("locale") || "ru",
        axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
        science: [],
        collections: [],
      };
    } else if (path === "/methodology/navigator") {
      body = {
        experience: url.searchParams.get("experience") || "beginner_lt_1y",
        goal: url.searchParams.get("goal") || "endurance",
        recommended: {
          season_structure: "linear",
          intensity_distribution: "polarized_80_20",
          workout_focus: "endurance",
        },
        summary: "Demo recommendation",
        cautions: [],
        availability: {},
        science_cards: [],
        collections: [],
      };
    } else if (path === "/methodology/availability") {
      body = {
        availability: {
          season_structure: { linear: true },
          intensity_distribution: { polarized_80_20: true },
          workout_focus: { endurance: true },
        },
      };
    } else if (path === "/state-window/priority" && method === "GET") {
      body = { providers: [] };
    } else if (path === "/athlete-facts") {
      body = { facts: [] };
    } else if (path === "/tokens") {
      body = { tokens: [] };
    } else if (path === "/integrations/open-wearables/status") {
      body = { linked: false };
    } else if (path === "/integrations/open-wearables/providers") {
      body = [];
    } else if (path === "/integrations/garmin/status") {
      body = {
        ready: false,
        connected: false,
        personal: false,
        catalog_error: false,
        saved_key: false,
        can_save_key: false,
        extended: false,
        auto_sync: false,
      };
    } else if (path === "/activities") {
      body = { items: [] };
    } else if (path === "/activities/summary/recorded-volume") {
      body = [];
    } else if (path === "/activities/summary/power-peaks") {
      body = { days: 90, windows_sec: [], power_watts: [], activities: 0, samples: 0 };
    } else if (path === "/social/cards") {
      body = [];
    }

    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
}

function collectBrowserErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  return errors;
}

async function prepareGuest(page: Page, locale: Locale) {
  await page.goto("/");
  if (locale === "en") {
    await page.getByRole("button", { name: "EN", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  }
  await expect(page.getByRole("button", { name: COPY[locale].demo, exact: true })).toBeVisible();
}

async function openDemo(page: Page, locale: Locale) {
  await page.getByRole("button", { name: COPY[locale].demo, exact: true }).click();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(page.getByText(COPY[locale].readOnly, { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: COPY[locale].morning, level: 2 })).toBeVisible();
  await expect(page.getByRole("heading", { name: COPY[locale].stateTitle, exact: true })).toBeVisible();
}

async function expandReadiness(page: Page) {
  await page.locator(".today-readiness-toggle").click();
  await expect(page.locator("#today-readiness-drawer")).toBeVisible();
}

async function openMenuAndNavigate(page: Page, linkName: string) {
  await page.locator("details.journal-menu > summary").click();
  await page.getByRole("link", { name: linkName, exact: true }).click();
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  const metrics = await page.evaluate(() => {
    const offenders = Array.from(document.querySelectorAll("body *"))
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.right > window.innerWidth + 1;
      })
      .slice(0, 5)
      .map((element) => {
        const className = typeof element.className === "string"
          ? element.className
          : element.getAttribute("class") || "";
        return `${element.tagName.toLowerCase()}.${className}`;
      });
    return {
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      offenders,
    };
  });
  expect(
    metrics.scrollWidth,
    `${label}: horizontal overflow ${metrics.scrollWidth} > ${metrics.innerWidth}; ${metrics.offenders.join(", ")}`,
  ).toBeLessThanOrEqual(metrics.innerWidth);
}

test.describe("smoke", () => {
  test.use({ locale: "ru-RU" });

  test.beforeEach(async ({ page }) => {
    await mockApi(page);
  });

  test("race examples preserve the goal and prepare a local CSV", async ({ page }) => {
    await page.goto("/en/tools/race-plan#bike");
    await expect(page.locator("main tbody tr")).toHaveCount(5);
    await expect(page.locator("main tbody tr").last()).toContainText("4:00:00");
    const csv = await page.locator("main a[download]").getAttribute("href");
    expect(decodeURIComponent(csv!)).toContain("100,04:00:00,04:00:00,13:00:00,0");
    await expectNoHorizontalOverflow(page, "Race plan");
    await page.goto("/tools/triathlon#half");
    await expect(page.locator("#tri [role=status] dd").last()).toHaveText("5:00:00");
    await expectNoHorizontalOverflow(page, "Half-distance triathlon");
  });

  test("club embeds calculate offline and never require a backlink", async ({ page, context }) => {
    await page.goto("/en/widgets");
    const select = page.locator("main select");
    await expect(select.locator("option")).toHaveCount(8);
    const embed = page.frameLocator("main iframe");
    await context.setOffline(true);
    const examples = {
      pace: "5:00", power: "3.2", speed: "30", finish: "3:30:59", ftp: "200",
      tri: "2:45:00", countdown: "30", pulse: "126–144",
    };
    for (const [kind, expected] of Object.entries(examples)) {
      await select.selectOption(kind);
      await expect(embed.locator("main")).toHaveAttribute("data-kind", kind);
      await expect(embed.locator("output")).toContainText(expected);
      expect(await page.locator("main textarea").inputValue()).not.toContain("https://");
    }
    await embed.locator("input").first().fill("200");
    await expect(embed.locator("output")).toContainText("140–160");
    await page.locator("main input[type=checkbox]").check();
    expect(await page.locator("main textarea").inputValue()).toContain('rel="nofollow noreferrer"');
    const download = page.waitForEvent("download");
    await page.locator("main a[download]").click();
    expect((await download).suggestedFilename()).toBe("pulse-en.html");
    await expectNoHorizontalOverflow(page, "Club widgets");
  });

  test("guest tools and downloadable rides work without a diary", async ({ page }) => {
    await page.goto("/en/");
    await page.getByRole("link", { name: en.tools.heading }).click();
    await expect(page).toHaveURL(/\/en\/tools$/);
    await page.getByLabel(en.tools.distance, { exact: true }).fill("5");
    await expect(page.locator("#run [role=status]")).toContainText("10:00");
    await expect(page.locator("#power [role=status]")).toContainText("3.2");
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
    await page.goto("/");
    await page.getByRole("link", { name: ru.workouts.heading }).click();
    await expect(page).toHaveURL(/\/workouts$/);
    await expect(page.locator("main a[download]")).toHaveCount(24);
    const download = page.waitForEvent("download");
    await page.locator('a[download="canal.zwo"]').click();
    expect((await download).suggestedFilename()).toBe("canal.zwo");
    expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
  });

  test("public URLs set the language across reloads and history", async ({ page }) => {
    await page.goto("/en/privacy");
    await expect(page.getByRole("heading", { name: en.privacy.title })).toBeVisible();
    await expect(page.getByRole("link", { name: en.privacy.back })).toHaveAttribute("href", "/en/");
    await page.getByRole("button", { name: "RU", exact: true }).click();
    await expect(page).toHaveURL(/\/privacy$/);
    await expect(page.getByRole("heading", { name: ru.privacy.title })).toBeVisible();
    await page.goBack();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.reload();
    await expect(page.getByRole("heading", { name: en.privacy.title })).toBeVisible();
    await page.goto("/library");
    await expect(page.getByRole("heading", { name: ru.publicPage.guide })).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
  });

  test("an English diary at the root keeps English links and removes public metadata", async ({ page }) => {
    await prepareGuest(page, "en");
    await openDemo(page, "en");
    await page.goto("/");
    await expect(page.getByRole("heading", { name: COPY.en.morning, level: 2 })).toBeVisible();
    await expect(page.locator('a[data-nav-key="library"]').first()).toHaveAttribute("href", "/en/library");
    await expect(page.locator('link[rel=canonical],script[type="application/ld+json"]')).toHaveCount(0);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  });

  test("guest screen in ru switches to en without console errors", async ({ page }) => {
    const errors = collectBrowserErrors(page);
    await prepareGuest(page, "ru");
    await expect(page.getByRole("heading", { name: "Endurance Hunters", level: 1 })).toBeVisible();
    await expect(page.getByRole("heading", { name: ru.publicPage.headline, level: 2 })).toBeVisible();
    await expect(page.getByRole("button", { name: COPY.ru.signIn, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: COPY.ru.demo, exact: true })).toBeVisible();
    await expect(page.getByText(COPY.ru.demoHint, { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "EN", exact: true }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page).toHaveURL(/\/en\/$/);
    await expect(page.getByRole("heading", { name: en.publicPage.headline, level: 2 })).toBeVisible();
    await expect(page.getByRole("button", { name: COPY.en.signIn, exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: COPY.en.demo, exact: true })).toBeVisible();
    await expect(page.getByText(COPY.en.demoHint, { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });

  for (const locale of ["ru", "en"] as const) {
    test(`demo login shows Today summary, freshness and workout (${locale})`, async ({ page }) => {
      const errors = collectBrowserErrors(page);
      await prepareGuest(page, locale);
      await openDemo(page, locale);

      await expect(page.getByRole("heading", { name: COPY[locale].verdictReady, exact: true })).toBeVisible();
      await expandReadiness(page);
      await expect(page.getByText(COPY[locale].freshnessComplete, { exact: true })).toBeVisible();
      await expect(page.getByRole("heading", { name: COPY[locale].planTitle, exact: true })).toBeVisible();
      const workout = page.locator(".today-session-item").filter({ hasText: COPY[locale].workout }).first();
      await expect(workout).toBeVisible();
      await expect(workout).toContainText(COPY[locale].duration);
      await expect(workout.getByRole("img", { name: locale === "ru" ? /График нагрузки тренировки/ : /Workout load chart/ })).toBeVisible();
      await workout.locator("summary").first().click();
      await expect(workout.getByText(locale === "ru" ? "Зачем эта тренировка" : "Why this session matters")).toBeVisible();
      for (const label of locale === "ru"
        ? ["Что развивает", "До тренировки", "Во время тренировки", "После тренировки", "На что обратить внимание"]
        : ["What it develops", "Before the session", "During the session", "After the session", "What to watch for"]) {
        await expect(workout.getByText(label, { exact: true })).toBeVisible();
      }
      await expect(workout.getByText(locale === "ru" ? /Роль в неделе/ : /Role in the week/)).toBeVisible();
      await expect(workout.getByText(locale === "ru" ? /Связь с целью/ : /Link to your goal/)).toBeVisible();
      await expect(workout.getByText(locale === "ru" ? /Неделя 5/ : /Week 5/)).toBeVisible();
      await expect(workout.getByText(/Demo season/)).toBeVisible();
      expect(errors).toEqual([]);
    });

    test(`demo navigation reaches Calendar and Settings and signs out (${locale})`, async ({ page }) => {
      const errors = collectBrowserErrors(page);
      await prepareGuest(page, locale);
      await openDemo(page, locale);

      await openMenuAndNavigate(page, COPY[locale].calendar);
      await expect(page).toHaveURL(/\/calendar$/);
      await expect(page.getByRole("heading", { name: COPY[locale].calendar, level: 2 })).toBeVisible();
      await expect(page.getByText(COPY[locale].workout, { exact: true })).toBeVisible();

      await openMenuAndNavigate(page, COPY[locale].settings);
      await expect(page).toHaveURL(/\/settings$/);
      await expect(page.getByRole("heading", { name: COPY[locale].settings, level: 2 })).toBeVisible();
      await expect(page.getByText(COPY[locale].quickStart, { exact: true })).toBeVisible();
      const settings = (locale === "ru" ? ru : en).settings;
      await expect(page.getByRole("heading", { name: COPY[locale].garmin, exact: true })).toBeVisible();
      await page.getByRole("tab", { name: settings.sourceFilesTitle }).click();
      await expect(page.getByRole("heading", { name: COPY[locale].uploadTitle, exact: true })).toBeVisible();
      await expect(page.getByText(COPY[locale].uploadHint, { exact: true })).toBeVisible();
      await expect(page.getByText(COPY[locale].pick, { exact: true })).toBeVisible();
      const fileInput = page.locator('input[type="file"][accept=".fit,.gpx,.tcx"]');
      await expect(fileInput).toBeAttached();
      await expect(fileInput).toBeEnabled();
      await page.getByRole("tab", { name: settings.sourceCloudTitle }).click();
      await expect(page.getByText(COPY[locale].wearables, { exact: true })).toBeVisible();
      await expect(page.getByRole("tab", { name: settings.navSystem, exact: true })).toBeVisible();

      await page.getByRole("button", { name: COPY[locale].signOut, exact: true }).click();
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
      await expect(page.getByText(COPY[locale].readOnly, { exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: COPY[locale].guestSignIn, exact: true })).toBeVisible();
      await expect(page.getByText(COPY[locale].loginRequired, { exact: true })).toBeVisible();
      expect(await page.evaluate(() => localStorage.getItem("eh_access_token"))).toBeNull();
      expect(errors).toEqual([]);
    });

    test(`no horizontal overflow on guest, Today, Calendar and Settings (${locale})`, async ({ page }) => {
      const errors = collectBrowserErrors(page);
      await prepareGuest(page, locale);
      await expectNoHorizontalOverflow(page, `${locale} guest`);

      await openDemo(page, locale);
      await expandReadiness(page);
      await expect(page.getByText(COPY[locale].freshnessComplete, { exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page, `${locale} Today`);

      await openMenuAndNavigate(page, COPY[locale].calendar);
      await expect(page.getByRole("heading", { name: COPY[locale].calendar, level: 2 })).toBeVisible();
      await expect(page.getByText(COPY[locale].workout, { exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page, `${locale} Calendar`);

      await openMenuAndNavigate(page, COPY[locale].settings);
      await expect(page.getByRole("heading", { name: COPY[locale].settings, level: 2 })).toBeVisible();
      const settings = (locale === "ru" ? ru : en).settings;
      await expect(page.getByRole("heading", { name: COPY[locale].garmin, exact: true })).toBeVisible();
      await page.getByRole("tab", { name: settings.sourceFilesTitle }).click();
      await expect(page.getByRole("heading", { name: COPY[locale].uploadTitle, exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page, `${locale} Settings`);
      expect(errors).toEqual([]);
    });
  }

  for (const locale of ["ru", "en"] as const) {
    test(`research toggles stay unique, linked and keyboard operable on two Today cards (${locale})`, async ({ page }) => {
      const errors = collectBrowserErrors(page);
      const today = todayIso();
      const second = { ...todaySession(), id: "w-today-2", name: "Threshold intervals", dsl: "3x (8m Z4 / 3m Z1)" };
      const science = [{
        id: "study",
        title: locale === "ru" ? "Работа у порога" : "Threshold work",
        summary: locale === "ru" ? "Короткий обзор" : "Short review",
        evidence_level: "moderate",
        sources: ["https://pubmed.ncbi.nlm.nih.gov/36900796/"],
        related_axes: [],
      }];
      const template = (slug: string, title: string, dsl: string, category: string, summary: string, duration: number) => ({
        slug, title, sport: "running", dsl, summary, category, science_ids: ["study"],
        duration_sec: duration, distance_m: null, brick_sessions: null,
      });
      await page.route(/\/api\/v1\/calendar\/sessions(\?|$)/, route => route.fulfill({ json: [todaySession(), second] }));
      await page.route(/\/api\/v1\/calendar\/week(\?|$)/, route => {
        const url = new URL(route.request().url());
        const body = calendarWeek(url.searchParams.get("date") || today, url.searchParams.get("plan_id"));
        const slot = body.days.find(day => day.date === today);
        slot?.planned.push({
          ...second, duration_sec: 3300, status: "planned",
          choice: { mode: "auto", revision: null, sport: "running" },
        });
        return route.fulfill({ json: body });
      });
      await page.route(/\/api\/v1\/methodology(\?|$)/, route => route.fulfill({
        json: {
          locale: new URL(route.request().url()).searchParams.get("locale") || "ru",
          axes: { season_structure: [], intensity_distribution: [], workout_focus: [] },
          science,
          collections: [],
          templates: [
            template("easy-run", "Easy aerobic run", "30m Z2", "endurance",
              locale === "ru" ? "Спокойный бег" : "Easy running", 2700),
            template("threshold-intervals", "Threshold intervals", "3x (8m Z4 / 3m Z1)", "threshold",
              locale === "ru" ? "Контроль порога" : "Threshold control", 3300),
          ],
        },
      }));
      await prepareGuest(page, locale);
      await openDemo(page, locale);
      const cards = page.locator(".today-session-item");
      await expect(cards).toHaveCount(2);
      await expect(cards.nth(1).getByRole("img", { name: locale === "ru" ? /График нагрузки тренировки/ : /Workout load chart/ })).toBeVisible();
      await expect(cards.nth(1).locator(".today-load-seg[data-zone='4']")).toHaveCount(3);
      await expect(cards.nth(1).locator(".today-load-seg[data-role='recovery']")).toHaveCount(3);
      await cards.nth(0).locator("summary").first().click();
      await cards.nth(1).locator("summary").first().click();
      await expect(cards.nth(0).getByText(locale === "ru" ? "Спокойный бег" : "Easy running")).toBeVisible();
      await expect(cards.nth(1).getByText(locale === "ru" ? "Контроль порога" : "Threshold control")).toBeVisible();
      const first = cards.nth(0).getByRole("button", { name: locale === "ru" ? "Исследования" : "Research" });
      const secondButton = cards.nth(1).getByRole("button", { name: locale === "ru" ? "Исследования" : "Research" });
      const firstId = await first.getAttribute("aria-controls");
      const secondId = await secondButton.getAttribute("aria-controls");
      expect(firstId).toBeTruthy();
      expect(secondId).toBeTruthy();
      expect(firstId).not.toBe(secondId);
      const firstPanel = page.locator(`[id="${firstId}"]`);
      const secondPanel = page.locator(`[id="${secondId}"]`);
      await expect(firstPanel).toHaveCount(1);
      await expect(secondPanel).toHaveCount(1);
      await expect(first).toHaveAttribute("aria-expanded", "false");
      await expect(secondButton).toHaveAttribute("aria-expanded", "false");
      await expect(firstPanel).toBeHidden();
      await expect(secondPanel).toBeHidden();
      await first.focus();
      await page.keyboard.press("Enter");
      await expect(first).toHaveAttribute("aria-expanded", "true");
      await expect(secondButton).toHaveAttribute("aria-expanded", "false");
      await expect(firstPanel).toBeVisible();
      await expect(firstPanel).toContainText(locale === "ru" ? "Работа у порога" : "Threshold work");
      await expect(secondPanel).toBeHidden();
      await page.keyboard.press("Space");
      await expect(first).toHaveAttribute("aria-expanded", "false");
      await expect(firstPanel).toBeHidden();
      await secondButton.focus();
      await page.keyboard.press("Space");
      await expect(secondButton).toHaveAttribute("aria-expanded", "true");
      await expect(secondPanel).toBeVisible();
      expect(errors).toEqual([]);
    });
  }

  test("long interval charts fit a 360px card without horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    const first = { ...todaySession(), id: "long-37", name: "Long intervals 37", dsl: "5m Z1\n37x (30s Z4 / 20s Z3)\n5m Z1", version: "v1" };
    const second = { ...todaySession(), id: "long-59", name: "Long intervals 59", dsl: "5m Z1\n59x (30s Z4 / 20s Z3)\n5m Z1", version: "v1" };
    await page.route(/\/api\/v1\/calendar\/sessions(\?|$)/, route => route.fulfill({ json: [first, second] }));
    await page.route(/\/api\/v1\/calendar\/week(\?|$)/, route => {
      const url = new URL(route.request().url());
      const body = calendarWeek(url.searchParams.get("date") || todayIso(), url.searchParams.get("plan_id"));
      const slot = body.days.find(day => day.date === todayIso());
      if (slot) {
        slot.planned = [first, second].map((item, index) => ({
          ...item, duration_sec: index ? 8900 : 5700, status: "planned",
          choice: { mode: "auto", revision: null, sport: "running" },
        }));
      }
      return route.fulfill({ json: body });
    });
    await prepareGuest(page, "ru");
    await openDemo(page, "ru");
    const cards = page.locator(".today-session-item");
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0).locator(".today-load-seg")).toHaveCount(76);
    await expect(cards.nth(1).locator(".today-load-seg")).toHaveCount(120);
    await expect(cards.nth(0).locator(".today-load-chart")).toBeVisible();
    await expect(cards.nth(1).locator(".today-load-chart")).toBeVisible();
    const metrics = await page.evaluate(() => ({ width: window.innerWidth, scroll: document.documentElement.scrollWidth }));
    expect(metrics.scroll).toBeLessThanOrEqual(metrics.width);
  });

  test("calendar shows GitHub stars without loading unopened tools", async ({ page }) => {
    const tools: string[] = [];
    page.on("request", request => {
      const path = new URL(request.url()).pathname;
      if (/\/(AiCoachChat|FeedbackModal|ShareCardModal|shareCardCanvas)\.[tj]sx?$/.test(path)) tools.push(path);
    });
    await page.goto("/calendar");
    await expect(page.getByRole("heading", { name: COPY.ru.calendar, level: 2 })).toBeVisible();
    expect(tools).toEqual([]);
    await expect(page.locator(".github-pill-stars").first()).toHaveText("42");
  });
});
