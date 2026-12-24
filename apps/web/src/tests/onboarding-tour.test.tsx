import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "../App";
import { saveSessionToken } from "../authSession";
import { AiCoachChat } from "../components/AiCoachChat";
import { HelpTip } from "../components/HelpTip";
import { TOUR_DONE_KEY } from "../components/OnboardingTour";
import { todayIso } from "../format";
import i18n from "../i18n";
import { CalendarAndNavigatorPage } from "../pages/CalendarAndNavigatorPage";
import { SettingsIntegrationsPage } from "../pages/SettingsIntegrationsPage";
import { TodayWindowPage } from "../pages/TodayWindowPage";

function stubFetch() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.includes("/calendar/sessions")) return Response.json([]);
      if (path.includes("/calendar/week")) {
        return Response.json({ owner: "local-user", plan: null, blocks: [], days: [] });
      }
      if (path.includes("/calendar/athletes")) return Response.json([]);
      if (path.includes("/activities?limit=1")) return Response.json({ items: [] });
      if (path.includes("/activities?limit=50")) return Response.json({ items: [] });
      if (path.endsWith("/plans")) return Response.json({ plans: [] });
      if (path.endsWith("/state-window/priority")) return Response.json({ providers: [] });
      if (path.endsWith("/athlete-facts")) return Response.json({ facts: [] });
      if (path.endsWith("/tokens")) return Response.json({ tokens: [] });
      if (path.endsWith("/thresholds")) return Response.json({ thresholds: [] });
      if (path.endsWith("/ai/proposals")) return Response.json({ proposals: [] });
      if (path.includes("/methodology/navigator")) {
        return Response.json({
          recommended: {
            season_structure: "linear",
            intensity_distribution: "polarized_80_20",
            workout_focus: "endurance",
          },
          summary: "Example",
          cautions: [],
        });
      }
      if (path.includes("/methodology/availability")) {
        return Response.json({ availability: {} });
      }
      if (path.includes("/methodology?")) return Response.json(null);
      if (path.endsWith("/integrations/open-wearables/status")) {
        return Response.json({ linked: false });
      }
      if (path.endsWith("/integrations/garmin/status")) {
        return Response.json({ personal: false, saved_key: false, connected: false, cloud_connected: false });
      }
      if (path.includes("/state-window")) {
        return Response.json({
          date: todayIso(),
          checkin: null,
          metrics: {},
          baselines: {},
          verdict: { signals_used: 0 },
          load: { day: {} },
        });
      }
      if (path.endsWith("/ai/coach/config")) {
        return Response.json({
          providers: [],
          configured: true,
          provider: "opencode_go",
          base_url: null,
          model: "deepseek-1214",
          key_hint: "...9999",
          auth_mode: "api_key",
          server_default_available: false,
          server_default_model: null,
          daily_token_limit: null,
          tokens_used_today: 0,
          tokens_remaining_today: null,
        });
      }
      return Response.json({});
    }),
  );
}

describe("OnboardingTour", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    stubFetch();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.history.replaceState(null, "", "/");
    vi.unstubAllGlobals();
  });

  it("walks through all four steps, highlights each nav item and remembers completion", () => {
    saveSessionToken("local-token", "local-user");
    render(<App />);

    const dialog = screen.getByRole("dialog", { name: i18n.t("tour.label") });
    expect(dialog).toBeVisible();
    expect(screen.getByText("1 / 4")).toBeVisible();
    expect(screen.getByRole("heading", { name: i18n.t("nav.today") })).toBeVisible();
    expect(screen.getByText(i18n.t("tour.todayBody"))).toBeVisible();
    expect(screen.getByRole("button", { name: i18n.t("tour.previous") })).toBeDisabled();
    expect(screen.getByRole("link", { name: i18n.t("nav.today") })).toHaveAttribute(
      "data-tour-active",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: i18n.t("tour.next") }));
    expect(screen.getByText("2 / 4")).toBeVisible();
    expect(screen.getByText(i18n.t("tour.coachBody"))).toBeVisible();
    expect(screen.getByRole("link", { name: i18n.t("nav.coach") })).toHaveAttribute(
      "data-tour-active",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: i18n.t("tour.next") }));
    expect(screen.getByText("3 / 4")).toBeVisible();
    expect(screen.getByText(i18n.t("tour.calendarBody"))).toBeVisible();
    expect(screen.getByRole("link", { name: i18n.t("nav.calendar") })).toHaveAttribute(
      "data-tour-active",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: i18n.t("tour.next") }));
    expect(screen.getByText("4 / 4")).toBeVisible();
    expect(screen.getByText(i18n.t("tour.settingsBody"))).toBeVisible();
    expect(screen.getByRole("link", { name: i18n.t("nav.settings") })).toHaveAttribute(
      "data-tour-active",
      "true",
    );
    const done = screen.getByRole("button", { name: i18n.t("tour.done") });
    expect(screen.queryByRole("button", { name: i18n.t("tour.next") })).toBeNull();
    fireEvent.click(done);

    expect(screen.queryByRole("dialog", { name: i18n.t("tour.label") })).toBeNull();
    expect(window.localStorage.getItem(TOUR_DONE_KEY)).toBe("1");
    expect(screen.getByRole("link", { name: i18n.t("nav.today") })).not.toHaveAttribute(
      "data-tour-active",
    );

    cleanup();
    render(<App />);
    expect(screen.queryByRole("dialog", { name: i18n.t("tour.label") })).toBeNull();
  });

  it("closes on skip and stores completion, then restarts from the More menu", async () => {
    saveSessionToken("local-token", "local-user");
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: i18n.t("tour.skip") }));
    expect(screen.queryByRole("dialog", { name: i18n.t("tour.label") })).toBeNull();
    expect(window.localStorage.getItem(TOUR_DONE_KEY)).toBe("1");

    fireEvent.click(screen.getByText(i18n.t("nav.more")));
    fireEvent.click(screen.getByRole("button", { name: i18n.t("tour.showTips") }));

    expect(screen.getByRole("dialog", { name: i18n.t("tour.label") })).toBeVisible();
    expect(screen.getByText("1 / 4")).toBeVisible();
    expect(screen.getByRole("heading", { name: i18n.t("nav.today") })).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: i18n.t("tour.next") }));
    expect(screen.getByText("2 / 4")).toBeVisible();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: i18n.t("tour.label") })).toBeNull(),
    );
    expect(window.localStorage.getItem(TOUR_DONE_KEY)).toBe("1");
  });

  it("restarts an already open tour from the first step via the More menu", () => {
    saveSessionToken("local-token", "local-user");
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: i18n.t("tour.next") }));
    expect(screen.getByText("2 / 4")).toBeVisible();
    fireEvent.click(screen.getByText(i18n.t("nav.more")));
    fireEvent.click(screen.getByRole("button", { name: i18n.t("tour.showTips") }));

    expect(screen.getByText("1 / 4")).toBeVisible();
    expect(screen.getByRole("heading", { name: i18n.t("nav.today") })).toBeVisible();
    expect(screen.getByRole("link", { name: i18n.t("nav.today") })).toHaveAttribute(
      "data-tour-active",
      "true",
    );
  });

  it("keeps the card above a wrapped two-row mobile navigation on the last step", () => {
    const previousWidth = window.innerWidth;
    const previousHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 844 });
    const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
      x: left,
      y: top,
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      toJSON: () => ({}),
    });
    const rectSpy = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        if (this.matches(".daily-nav")) return rect(0, 711, 390, 133);
        if (this.matches("[data-nav-key='today']")) return rect(12, 718, 82, 57);
        if (this.matches("[data-nav-key='calendar']")) return rect(104, 718, 82, 57);
        if (this.matches("[data-nav-key='coach']")) return rect(196, 718, 82, 57);
        if (this.matches("[data-nav-key='settings']")) return rect(300, 781, 70, 57);
        return rect(0, 0, 0, 0);
      });
    try {
      saveSessionToken("local-token", "local-user");
      render(<App />);
      fireEvent.click(screen.getByRole("button", { name: i18n.t("tour.next") }));
      fireEvent.click(screen.getByRole("button", { name: i18n.t("tour.next") }));
      fireEvent.click(screen.getByRole("button", { name: i18n.t("tour.next") }));
      expect(screen.getByText("4 / 4")).toBeVisible();
      const dialog = screen.getByRole("dialog", { name: i18n.t("tour.label") });
      expect(dialog.style.bottom).toBe("145px");
      expect(844 - parseFloat(dialog.style.bottom)).toBeLessThanOrEqual(711);
    } finally {
      rectSpy.mockRestore();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: previousWidth });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: previousHeight });
    }
  });

  it("does not show the tour to guests or demo users", () => {
    render(<App />);
    expect(screen.queryByRole("dialog", { name: i18n.t("tour.label") })).toBeNull();
    cleanup();

    saveSessionToken("demo-token", "demo-athlete", true);
    render(<App />);
    expect(screen.queryByRole("dialog", { name: i18n.t("tour.label") })).toBeNull();
  });

  it("keeps the page clickable while the tour is open", async () => {
    saveSessionToken("local-token", "local-user");
    render(<App />);

    expect(screen.getByRole("dialog", { name: i18n.t("tour.label") })).toBeVisible();
    fireEvent.click(screen.getByRole("link", { name: i18n.t("nav.settings") }));
    expect(await screen.findByRole("heading", { name: i18n.t("settings.title") })).toBeVisible();
    expect(screen.getByRole("dialog", { name: i18n.t("tour.label") })).toBeVisible();
  });
});

describe("HelpTip", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    window.localStorage.clear();
    window.sessionStorage.clear();
    stubFetch();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("toggles on click and closes on Escape or a click outside", () => {
    render(<HelpTip text="Короткая подсказка" />);
    const trigger = screen.getByRole("button", { name: i18n.t("helpTip.label") });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("tooltip")).toHaveTextContent("Короткая подсказка");

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(trigger);
    expect(screen.getByRole("tooltip")).toBeVisible();
    fireEvent.click(document.body);
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps the popover inside the viewport on mobile and narrow desktop", () => {
    const previousWidth = window.innerWidth;
    const rect = (left: number, top: number, width: number, height: number): DOMRect => ({
      x: left,
      y: top,
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      toJSON: () => ({}),
    });
    try {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
      render(<HelpTip text="Подсказка" />);
      const mobileTrigger = screen.getByRole("button", { name: i18n.t("helpTip.label") });
      const mobileRect = vi.spyOn(mobileTrigger, "getBoundingClientRect").mockReturnValue(rect(283, 200, 24, 24));
      fireEvent.click(mobileTrigger);
      const mobilePopover = screen.getByRole("tooltip");
      expect(mobilePopover.style.width).toBe("288px");
      expect(mobilePopover.style.left).toBe("86px");
      expect(
        parseFloat(mobilePopover.style.left) + parseFloat(mobilePopover.style.width),
      ).toBeLessThanOrEqual(390 - 16);
      mobileRect.mockRestore();
      cleanup();

      Object.defineProperty(window, "innerWidth", { configurable: true, value: 960 });
      render(<HelpTip text="Подсказка" />);
      const desktopTrigger = screen.getByRole("button", { name: i18n.t("helpTip.label") });
      const desktopRect = vi.spyOn(desktopTrigger, "getBoundingClientRect").mockReturnValue(rect(726, 200, 24, 24));
      fireEvent.click(desktopTrigger);
      const desktopPopover = screen.getByRole("tooltip");
      expect(
        parseFloat(desktopPopover.style.left) + parseFloat(desktopPopover.style.width),
      ).toBeLessThanOrEqual(960 - 16);
      desktopRect.mockRestore();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: previousWidth });
    }
  });

  it("appears in Today, Calendar, Coach and Settings", async () => {
    saveSessionToken("local-token", "local-user");

    render(<TodayWindowPage hasSession />);
    const todayTrigger = await screen.findByRole("button", { name: i18n.t("helpTip.label") });
    fireEvent.click(todayTrigger);
    expect(screen.getByRole("tooltip")).toHaveTextContent(i18n.t("helpTip.today"));
    cleanup();

    render(<CalendarAndNavigatorPage hasSession />);
    const calendarTrigger = await screen.findByRole("button", { name: i18n.t("helpTip.label") });
    fireEvent.click(calendarTrigger);
    expect(screen.getByRole("tooltip")).toHaveTextContent(i18n.t("helpTip.calendar"));
    cleanup();

    render(<AiCoachChat hasSession />);
    const coachTrigger = await screen.findByRole("button", { name: i18n.t("helpTip.label") });
    fireEvent.click(coachTrigger);
    expect(screen.getByRole("tooltip")).toHaveTextContent(i18n.t("helpTip.coach"));
    cleanup();

    render(<SettingsIntegrationsPage hasSession />);
    const settingsTrigger = await screen.findByRole("button", { name: i18n.t("helpTip.label") });
    fireEvent.click(settingsTrigger);
    expect(screen.getByRole("tooltip")).toHaveTextContent(i18n.t("helpTip.settings"));
  });
});
