import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "../App";
import { GuestWelcome } from "../components/GuestWelcome";
import i18n from "../i18n";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("GuestWelcome", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("shows 1-click demo when enabled, stores session token, and submits Cloud v0.2 waitlist", async () => {
    const onSessionChange = vi.fn();
    let waitlistBody: Record<string, unknown> | null = null;

    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/v1/public/status")) {
        return jsonResponse({ demo_enabled: true });
      }
      if (url.endsWith("/api/v1/auth/demo") && init?.method === "POST") {
        return jsonResponse({
          user_id: "demo-user-1",
          access_token: "demo-jwt-token",
          token_type: "bearer",
        });
      }
      if (url.endsWith("/api/v1/waitlist") && init?.method === "POST") {
        waitlistBody = JSON.parse(String(init.body));
        return jsonResponse({ joined: true, role: "coach" }, 201);
      }
      return jsonResponse({}, 404);
    });

    render(<GuestWelcome onSessionChange={onSessionChange} />);

    const demoBtn = await screen.findByRole("button", { name: "View demo" });
    fireEvent.click(demoBtn);

    await waitFor(() => {
      expect(onSessionChange).toHaveBeenCalledWith(true);
    });
    expect(localStorage.getItem("eh_access_token")).toBe("demo-jwt-token");
    expect(localStorage.getItem("eh_user_id")).toBe("demo-user-1");

    cleanup();
    render(<App />);
    expect(screen.getByText("Demo · Read only")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.queryByText("Demo · Read only")).toBeNull();
    expect(localStorage.getItem("eh_access_token")).toBeNull();
    cleanup();
    render(<GuestWelcome />);

    expect(screen.getByLabelText("Early-access email")).not.toBeVisible();
    fireEvent.click(screen.getByText(i18n.t("guest.waitlist.title")));
    expect(screen.getByLabelText("Early-access email")).toBeVisible();
    expect(screen.getByText("Your request stays on this server.")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Early-access email"), {
      target: { value: "coach@example.org" },
    });
    fireEvent.change(screen.getByLabelText("How do you plan to use Cloud"), {
      target: { value: "coach" },
    });
    fireEvent.change(screen.getByLabelText("Target race or roster size (optional)"), {
      target: { value: "10 triathletes" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Join early access" }));

    await waitFor(() => {
      expect(
        screen.getByText(
          "Request saved on this server.",
        ),
      ).toBeTruthy();
    });
    expect(waitlistBody).toEqual({
      email: "coach@example.org",
      role: "coach",
      locale: "en",
      note: "10 triathletes",
    });
  });

  it("opens an empty morning after email sign-in and offers a data source and check-in", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const path = String(input);
      if (path.endsWith("/public/status")) return jsonResponse({ demo_enabled: false });
      if (path.endsWith("/auth/email/otp/start")) return new Response(null, { status: 202 });
      if (path.endsWith("/auth/email/otp/verify")) return jsonResponse({ access_token: "test", user_id: "new" });
      if (path.includes("/calendar/sessions")) return jsonResponse([]);
      if (path.includes("/state-window?")) return jsonResponse({
        date: new URL(path, "http://localhost").searchParams.get("date"),
        checkin: null, metrics: {}, load: { day: {} }, verdict: { signals_used: 0 },
        freshness: { sleep: null, hrv: null, rhr: null },
      });
      return jsonResponse({}, 404);
    });
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: i18n.t("today.signIn") }));
    expect(screen.getByLabelText(i18n.t("auth.email"))).toHaveFocus();
    fireEvent.change(screen.getByLabelText(i18n.t("auth.email")), { target: { value: "runner@example.org" } });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("auth.sendCode") }));
    expect(await screen.findByText(i18n.t("auth.otpSent"))).toBeVisible();
    fireEvent.change(screen.getByLabelText(i18n.t("auth.code")), { target: { value: "654321" } });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("auth.signIn") }));
    expect(await screen.findByText(i18n.t("morning.noneToday"))).toBeVisible();
    expect(screen.getByText(i18n.t("morning.noSessions"))).toBeVisible();
    expect(screen.getByRole("link", { name: i18n.t("planner.quick") })).toHaveAttribute("href", "/calendar?add=today");
    expect(screen.queryByText(i18n.t("today.noRecordedDuration"))).toBeNull();
    expect(screen.queryByText(/0 мин/)).toBeNull();
    expect(screen.queryByRole("link", { name: i18n.t("today.import") })).toBeNull();
    expect(screen.getByRole("link", { name: i18n.t("today.firstStepAction") }))
      .toHaveAttribute("href", "/settings#device-files");
    expect(screen.getByLabelText(i18n.t("checkin.note"))).toBeEnabled();
  });

  it("keeps a demo workout and its discussion readable when expanded", async () => {
    localStorage.setItem("eh_access_token", "test-demo");
    localStorage.setItem("eh_demo", "1");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/feedback")) return jsonResponse({ messages: [
        { id: "m", role: "coach", body: "Easy pace", created_at: "2026-12-01T09:00:00Z" },
      ] });
      if (url.includes("/calendar/sessions")) return jsonResponse([
        { id: "w", plan_id: "p", owner: "demo", name: "Morning run", dsl: "30m Z2" },
      ]);
      return jsonResponse({
        metrics: {}, checkin: null, verdict: { signals_used: 0 }, load: { day: { actual_seconds: 0 } },
      });
    });
    render(<App />);
    fireEvent.click(await screen.findByText("Morning run"));
    expect(screen.getByText("30m Z2")).toBeVisible();
    expect(screen.getByText(i18n.t("morning.recorded") + " · 0 " + i18n.t("unit.minute"))).toBeVisible();
    fireEvent.click(screen.getByText(i18n.t("planner.discussion")));
    expect(await screen.findByText("Easy pace")).toBeVisible();
    expect(screen.queryByRole("button", { name: i18n.t("social.feedbackSend") })).toBeNull();
  });

  it("returns to the guest page when the demo session expires", async () => {
    localStorage.setItem("eh_access_token", "expired");
    localStorage.setItem("eh_demo", "1");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input).endsWith("/public/status")
        ? jsonResponse({ demo_enabled: true })
        : jsonResponse({}, 401),
    );
    render(<App />);
    expect(await screen.findByRole("button", { name: "View demo" })).toBeTruthy();
    expect(localStorage.getItem("eh_demo")).toBeNull();
  });

  it("recovers when the API becomes available after startup", async () => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(jsonResponse({}, 503))
      .mockResolvedValueOnce(jsonResponse({ demo_enabled: true }));
    render(<GuestWelcome />);
    expect(screen.queryByRole("button", { name: "View demo" })).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByRole("button", { name: "View demo" })).toBeVisible();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["disabled demo", 200, 1],
    ["permanent failure", 403, 1],
    ["persistent startup failure", 503, 4],
  ] as const)("stops checking after %s", async (_, status, calls) => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(globalThis, "fetch")
      .mockImplementation(async () => jsonResponse({ demo_enabled: false }, status));
    render(<GuestWelcome />);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(fetch).toHaveBeenCalledTimes(calls);
    expect(screen.queryByRole("button", { name: "View demo" })).toBeNull();
  });

  it("cancels a pending retry when leaving the guest page", async () => {
    vi.useFakeTimers();
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("offline"));
    const { unmount } = render(<GuestWelcome />);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
