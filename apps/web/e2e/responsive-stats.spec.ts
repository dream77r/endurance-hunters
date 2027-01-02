import { expect, test, type Page } from "@playwright/test";

const WIDTHS = [390, 768, 860, 900, 920, 1024, 1152, 1280, 1440, 1920] as const;
const THEME_LABEL = {
  ru: { light: "Светлая", dark: "Тёмная" },
  en: { light: "Light", dark: "Dark" },
} as const;
type Locale = keyof typeof THEME_LABEL;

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

function syntheticData() {
  const today = todayIso();
  const monday = mondayOf(today);
  const days = Array.from({ length: 7 }, (_, index) => isoOffset(monday, index));
  const activities = [
    { id: "s1", sport: "cycling", name: "Темповая велотренировка", day: days[1], duration_sec: 6420, distance_m: 46800 },
    { id: "s2", sport: "running", name: "Ровный бег", day: days[2], duration_sec: 4500, distance_m: 12400 },
    { id: "s3", sport: "cycling", name: "Интервалы на велосипеде", day: days[3], duration_sec: 4140, distance_m: 29600 },
    { id: "s4", sport: "swimming", name: "Техника плавания", day: days[4], duration_sec: 3600, distance_m: 2500 },
  ].map((item) => ({
    id: item.id,
    owner_id: "synthetic-user",
    sport: item.sport,
    name: item.name,
    start_at: `${item.day}T07:00:00Z`,
    duration_sec: item.duration_sec,
    distance_m: item.distance_m,
    tags: [],
    rpe: 6,
    interval_rpe: null,
    auto_share_blocked: false,
    auto_share_reason: null,
    exclude_from_analytics: false,
    analytics_threshold_date: null,
    has_relative_stream: false,
    merged_into_id: null,
    merged_activity_ids: [],
    source_links: [],
    segments: [],
    created_at: `${item.day}T09:00:00Z`,
  }));
  const recoveryDays = [
    { sleep_minutes: 334, hrv_ms: 45, resting_hr: 51, stress: 30 },
    { sleep_minutes: 431, hrv_ms: 49, resting_hr: 48, stress: 20 },
    { sleep_minutes: 396, hrv_ms: 56, resting_hr: 45, stress: 22 },
    { sleep_minutes: 500, hrv_ms: 52, resting_hr: 47, stress: 25 },
    { sleep_minutes: 380, hrv_ms: 50, resting_hr: 46, stress: 24 },
    { sleep_minutes: null, hrv_ms: null, resting_hr: null, stress: null },
    { sleep_minutes: null, hrv_ms: null, resting_hr: null, stress: null },
  ];
  const recovery = {
    start: days[0],
    end: days[6],
    days_total: 7,
    sleep_minutes_avg: 408.2,
    sleep_minutes_median: 396,
    sleep_minutes_min: 334,
    sleep_minutes_max: 500,
    sleep_days: 5,
    hrv_ms_avg: 50.4,
    hrv_ms_median: 50,
    hrv_ms_min: 45,
    hrv_ms_max: 56,
    hrv_metric: "hrv_rmssd_ms",
    hrv_days: 5,
    resting_hr_avg: 47.4,
    resting_hr_median: 47,
    resting_hr_min: 45,
    resting_hr_max: 51,
    resting_hr_days: 5,
    stress_avg: 24.2,
    stress_median: 24,
    stress_min: 20,
    stress_max: 30,
    stress_days: 5,
    sleep_score_avg: 84,
    sleep_score_days: 5,
    body_battery_avg: 79,
    body_battery_days: 5,
    planned_duration_sec: 29460,
    planned_distance_m: 129000,
    planned_sessions: 6,
    completed_planned_sessions: 4,
    days: days.map((date, index) => ({ date, ...recoveryDays[index] })),
  };
  const planned = [
    null,
    { id: "p1", sport: "cycling", name: "Темповая велотренировка", workout_dsl: "30m Z2", duration_sec: 6600, distance_m: 50000 },
    { id: "p2", sport: "running", name: "Ровный бег", workout_dsl: "45m Z2", duration_sec: 4500, distance_m: 9000 },
    { id: "p3", sport: "cycling", name: "Интервалы на велосипеде", workout_dsl: "30m Z2", duration_sec: 3900, distance_m: 28000 },
    { id: "p4", sport: "swimming", name: "Техника плавания", workout_dsl: "30m Z2", duration_sec: 3600, distance_m: 2000 },
    { id: "p5", sport: "running", name: "Длительный бег", workout_dsl: "60m Z2", duration_sec: 7200, distance_m: 16000 },
    { id: "p6", sport: "cycling", name: "Лёгкое вращение", workout_dsl: "45m Z1", duration_sec: 3660, distance_m: 20000 },
  ];
  const week = {
    owner: "synthetic-user",
    role: "owner",
    plan: null,
    blocks: [],
    days: days.map((date, index) => ({
      date,
      actual: [],
      planned: planned[index]
        ? [{ ...planned[index], scheduled_date: date, status: "planned", version: "v1" }]
        : [],
      matches: [],
    })),
  };
  return { days, activities, recovery, week, today };
}

async function mockSyntheticApi(page: Page, data: ReturnType<typeof syntheticData>) {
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
  await page.route("**/api/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/v1/, "");
    if (path === "/public/status") {
      return route.fulfill({ json: { demo_enabled: true, email_registration_enabled: false, telegram_enabled: false, passkey_enabled: false } });
    }
    if (path === "/profile") {
      return route.fulfill({ json: { id: "synthetic-user", auth_method: "email", email: null, telegram_subject: null, telegram_username: null, display_name: "Синтетика", timezone: "UTC" } });
    }
    if (path === "/state-window/summary") return route.fulfill({ json: data.recovery });
    if (path === "/calendar/week") return route.fulfill({ json: data.week });
    if (path === "/activities" && request.method() === "GET") {
      return route.fulfill({ json: { items: data.activities } });
    }
    if (/^\/activities\/[^/]+\/performance$/.test(path)) {
      return route.fulfill({
        json: {
          average_hr_bpm: 139,
          samples: 125,
          heart_rate_series: [
            { t: 0, bpm: 100 },
            { t: 1800, bpm: 145 },
            { t: 3600, bpm: 138 },
            { t: 6420, bpm: 132 },
          ],
          windows_sec: [],
          pace_sec_km: [],
          zones_seconds: null,
          score: null,
          drift_pct: null,
        },
      });
    }
    if (path === "/activities/summary/recorded-volume" || path === "/social/cards") {
      return route.fulfill({ json: [] });
    }
    if (path === "/activities/summary/power-peaks") {
      return route.fulfill({ json: { days: 90, windows_sec: [], power_watts: [], activities: 0, samples: 0 } });
    }
    if (path === "/thresholds") return route.fulfill({ json: { thresholds: [] } });
    if (path === "/plans") return route.fulfill({ json: { plans: [] } });
    if (path === "/ai/proposals") return route.fulfill({ json: { proposals: [] } });
    if (path === "/calendar/athletes" || path === "/calendar/templates") return route.fulfill({ json: [] });
    return route.fulfill({ json: {} });
  });
}

async function prepare(page: Page, locale: Locale) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("eh_access_token", "synthetic-token");
      localStorage.setItem("eh_user_id", "synthetic-user");
      localStorage.removeItem("eh_demo");
      localStorage.setItem("eh_site_tour_v1_done", "1");
    } catch {
      /* ignore */
    }
  });
  const data = syntheticData();
  await mockSyntheticApi(page, data);
  await page.goto("/stats", { waitUntil: "networkidle" });
  await page.evaluate((lang) => localStorage.setItem("eh.locale", lang), locale);
  await page.reload({ waitUntil: "networkidle" });
  await expect(page.locator(".stats-summary")).toBeVisible();
}

async function setTheme(page: Page, locale: Locale, theme: "light" | "dark") {
  const menu = page.locator("details.journal-menu");
  if (!(await menu.evaluate((element) => (element as HTMLDetailsElement).open))) {
    await menu.locator("summary").focus();
    await page.keyboard.press("Enter");
  }
  await expect(menu.locator("div").first()).toBeVisible();
  await menu.getByRole("button", { name: THEME_LABEL[locale][theme], exact: true }).click();
  await page.locator("body").click({ position: { x: 2, y: 2 } });
  await page.waitForTimeout(80);
}

async function collectLayoutIssues(page: Page) {
  return page.evaluate(() => {
    const issues: string[] = [];
    const within = (child: Element, parent: Element, tolerance = 1.5) => {
      const c = child.getBoundingClientRect();
      const p = parent.getBoundingClientRect();
      return (
        c.left >= p.left - tolerance &&
        c.right <= p.right + tolerance &&
        c.top >= p.top - tolerance &&
        c.bottom <= p.bottom + tolerance
      );
    };
    if (document.documentElement.scrollWidth > innerWidth + 1) {
      issues.push(`page overflow ${document.documentElement.scrollWidth}>${innerWidth}`);
    }
    const header = document.querySelector(".journal-bar");
    if (header) {
      if (header.scrollWidth > header.clientWidth + 1) issues.push("header content clipped");
      header.querySelectorAll("a, button, summary").forEach((element) => {
        const details = element.closest("details");
        if (details && !details.open && !element.matches("summary")) return;
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        if (rect.left < -1 || rect.right > innerWidth + 1) {
          issues.push(`header item outside viewport: ${(element.textContent || "").trim().slice(0, 24)}`);
        }
        if (
          element.scrollWidth > element.clientWidth + 1 &&
          getComputedStyle(element).overflowX !== "visible"
        ) {
          issues.push(`header item clipped: ${(element.textContent || "").trim().slice(0, 24)}`);
        }
      });
    }
    const summary = document.querySelector("details.journal-menu > summary");
    if (summary) {
      const rect = summary.getBoundingClientRect();
      if (rect.width === 0) issues.push("menu summary hidden");
      if (rect.right > innerWidth + 1 || rect.left < -1) issues.push("menu summary outside viewport");
      if (summary.scrollWidth > summary.clientWidth + 1) issues.push("menu summary text clipped");
      const label = summary.querySelector("span:not(.sr-only)");
      if (!label || label.getBoundingClientRect().width < 1) issues.push("menu label hidden");
      if (label) {
        const labelRect = label.getBoundingClientRect();
        if (labelRect.right > rect.right + 1 || labelRect.left < rect.left - 1) {
          issues.push("menu label outside summary");
        }
      }
    }
    document.querySelectorAll(".daily-nav a").forEach((link) => {
      const rect = link.getBoundingClientRect();
      if (rect.width === 0) return;
      if (rect.left < -1 || rect.right > innerWidth + 1) issues.push("nav link outside viewport");
      if (link.scrollWidth > link.clientWidth + 1) issues.push(`nav label clipped: ${link.textContent}`);
    });
    const measures = Array.from(document.querySelectorAll(".stats-measure"));
    measures.forEach((cell, index) => {
      const label = cell.querySelector("small")?.textContent || String(index);
      cell.querySelectorAll("b, .stats-measure-range, .stats-spark, svg").forEach((element) => {
        const rect = element.getBoundingClientRect();
        if (rect.width === 0) return;
        if (!within(element, cell)) issues.push(`measure ${label} child outside cell`);
      });
      const value = cell.querySelector("b");
      if (value && value.scrollWidth > value.clientWidth + 1) issues.push(`measure ${label} value clipped`);
      const range = cell.querySelector(".stats-measure-range");
      if (range && range.scrollWidth > range.clientWidth + 1) issues.push(`measure ${label} range clipped`);
      const spark = cell.querySelector(".stats-spark");
      if (spark) {
        const sparkRect = spark.getBoundingClientRect();
        measures.forEach((other, otherIndex) => {
          if (otherIndex === index) return;
          const otherRect = other.getBoundingClientRect();
          const overlap =
            sparkRect.left < otherRect.right - 1 &&
            sparkRect.right > otherRect.left + 1 &&
            sparkRect.top < otherRect.bottom - 1 &&
            sparkRect.bottom > otherRect.top + 1;
          if (overlap) issues.push(`spark crosses measure cell ${label}`);
        });
      }
    });
    document.querySelectorAll(".stats-daily-chart, .stats-hr-chart").forEach((chart) => {
      const card = chart.closest(".stats-card");
      const rect = chart.getBoundingClientRect();
      if (card && !within(chart, card)) issues.push(`${chart.className} outside card`);
      if (rect.left < -1 || rect.right > innerWidth + 1) issues.push(`${chart.className} outside viewport`);
      const svg = chart.querySelector("svg");
      if (svg && !within(svg, chart)) issues.push(`${chart.className} svg outside chart`);
    });
    document.querySelectorAll(".stats-kpi").forEach((card) => {
      card.querySelectorAll(".stats-kpi-value, .stats-kpi-label, .stats-kpi-note, .stats-kpi-meta").forEach((element) => {
        if (element.scrollWidth > element.clientWidth + 1) {
          issues.push(`kpi text clipped: ${element.className}`);
        }
        if (!within(element, card)) issues.push(`kpi child outside card: ${element.className}`);
      });
    });
    return issues;
  });
}

test("stats layout and header stay inside cards and viewport across widths, locales and themes", async ({ page }) => {
  test.setTimeout(240_000);
  for (const locale of ["ru", "en"] as const) {
    await prepare(page, locale);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width < 600 ? 844 : 900 });
      await page.waitForTimeout(80);

      // Menu opens by keyboard, fits inside the viewport and exposes navigation links.
      const summary = page.locator("details.journal-menu > summary");
      await summary.focus();
      await page.keyboard.press("Enter");
      const menuPanel = page.locator("details.journal-menu > div").first();
      await expect(menuPanel).toBeVisible();
      const menuMetrics = await page.evaluate(() => {
        const panel = document.querySelector("details.journal-menu > div");
        if (!panel) return { ok: false, links: 0, overflow: true };
        const rect = panel.getBoundingClientRect();
        const links = Array.from(panel.querySelectorAll("nav a"));
        const outside = links.some((link) => {
          const r = link.getBoundingClientRect();
          return r.width > 0 && (r.left < -1 || r.right > innerWidth + 1);
        });
        return {
          ok: rect.left >= -1 && rect.right <= innerWidth + 1 && !outside,
          links: links.length,
          overflow: panel.scrollWidth > panel.clientWidth + 1,
        };
      });
      expect(menuMetrics.ok, `${locale} ${width}: menu outside viewport`).toBe(true);
      expect(menuMetrics.links, `${locale} ${width}: menu links missing`).toBeGreaterThan(0);
      await page.keyboard.press("Escape");
      await page.locator("body").click({ position: { x: 2, y: 2 } });

      for (const theme of ["light", "dark"] as const) {
        await setTheme(page, locale, theme);
        for (const view of ["overview", "workouts", "recovery"] as const) {
          const tab = page.locator(".stats-view-tabs").getByRole("tab", {
            name: view === "overview" ? (locale === "ru" ? /Обзор/ : /Overview/) : view === "workouts" ? (locale === "ru" ? /Тренировки/ : /Workouts/) : (locale === "ru" ? /Восстановление/ : /Recovery/),
          });
          if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
          await page.waitForTimeout(60);
          const issues = await collectLayoutIssues(page);
          expect(issues, `${locale} ${width} ${theme} ${view}: ${issues.join("; ")}`).toEqual([]);
        }
      }
    }
  }
});

test("stats tabs use roving tabindex and respect reduced motion", async ({ page }) => {
  await prepare(page, "ru");
  await page.setViewportSize({ width: 1024, height: 900 });
  const tabs = page.locator(".stats-view-tabs [role=tab]");
  await expect(tabs.nth(0)).toHaveAttribute("tabindex", "0");
  await expect(tabs.nth(1)).toHaveAttribute("tabindex", "-1");
  await expect(tabs.nth(2)).toHaveAttribute("tabindex", "-1");
  await tabs.nth(0).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(tabs.nth(1)).toHaveAttribute("tabindex", "0");
  await expect(tabs.nth(0)).toHaveAttribute("tabindex", "-1");
  await expect(tabs.nth(1)).toBeFocused();
  await page.keyboard.press("End");
  await expect(tabs.nth(2)).toHaveAttribute("aria-selected", "true");
  await expect(tabs.nth(2)).toBeFocused();
  await page.keyboard.press("Home");
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");

  await page.emulateMedia({ reducedMotion: "reduce" });
  const motion = await page.evaluate(() => {
    const bar = document.querySelector(".stats-day-pair i");
    const detail = document.querySelector(".stats-day-detail");
    return {
      transition: bar ? getComputedStyle(bar).transitionDuration : "",
      animation: detail ? getComputedStyle(detail).animationName : "",
    };
  });
  expect(motion.transition).toBe("0s");
  expect(motion.animation).toBe("none");
  await page.emulateMedia({ reducedMotion: "no-preference" });
});
