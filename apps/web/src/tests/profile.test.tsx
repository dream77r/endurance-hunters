import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../i18n";
import i18n from "../i18n";
import App from "../App";
import { clearSessionToken, saveSessionToken } from "../authSession";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("User profile", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    saveSessionToken("token-123", "11111111-2222-3333-4444-555555555555");
    window.history.replaceState({}, "", "/settings");
  });

  afterEach(() => {
    clearSessionToken();
    vi.restoreAllMocks();
  });

  it("shows email identity in menu and Settings, and allows updating display name", async () => {
    let savedName: string | null = "Алексей";
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/v1/profile") && (init?.method ?? "GET") === "GET") {
        return jsonResponse({
          id: "11111111-2222-3333-4444-555555555555",
          auth_method: "email",
          email: "alex@example.com",
          telegram_subject: null,
          telegram_username: null,
          display_name: savedName,
        });
      }
      if (url.endsWith("/api/v1/profile") && init?.method === "PATCH") {
        const body = JSON.parse(String(init.body)) as { display_name: string | null };
        savedName = body.display_name;
        return jsonResponse({
          id: "11111111-2222-3333-4444-555555555555",
          auth_method: "email",
          email: "alex@example.com",
          telegram_subject: null,
          telegram_username: null,
          display_name: savedName,
        });
      }
      if (url.endsWith("/api/v1/athlete-facts")) {
        return jsonResponse({
          facts: [
            {
              id: "fact-1",
              category: "training",
              content: "Основной вид спорта — триатлон",
              active: true,
              created_at: "2026-12-20T00:00:00Z",
              updated_at: "2026-12-20T00:00:00Z",
            },
          ],
        });
      }
      if (url.endsWith("/api/v1/public/status")) {
        return jsonResponse({
          demo_enabled: true,
          email_registration_enabled: true,
          telegram_enabled: true,
          passkey_enabled: false,
        });
      }
      if (url.endsWith("/api/v1/state-window/priority")) return jsonResponse({ providers: [] });
      if (url.endsWith("/api/v1/tokens")) return jsonResponse({ tokens: [] });
      if (url.endsWith("/api/v1/calendar/athletes")) return jsonResponse([]);
      if (url.endsWith("/api/v1/integrations/open-wearables/status")) return jsonResponse({ linked: false });
      if (url.endsWith("/api/v1/plans")) return jsonResponse({ plans: [] });
      if (url.includes("/api/v1/activities")) return jsonResponse({ items: [] });
      if (url.endsWith("/api/v1/integrations/intervals/config")) {
        return jsonResponse({ configured: false, key_hint: null });
      }
      return jsonResponse({});
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getAllByText(/alex@example\.com/).length).toBeGreaterThan(0);
    });
    expect(screen.queryByText("Сессия активна")).not.toBeInTheDocument();
    fireEvent.click(await screen.findByRole("tab", { name: i18n.t("settings.navProfile") }));
    expect(await screen.findByText("Активных фактов: 1.")).toBeInTheDocument();

    const nameInput = screen.getByLabelText("Имя");
    fireEvent.change(nameInput, { target: { value: "Алексей К." } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      expect(screen.getByText("Профиль сохранён.")).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/profile",
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ display_name: "Алексей К." }),
      }),
    );

    const tzSelect = screen.getByLabelText("Часовой пояс");
    fireEvent.change(tzSelect, { target: { value: "Europe/Moscow" } });
    fireEvent.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/profile",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ timezone: "Europe/Moscow" }),
        }),
      );
    });
  });

  it("shows Telegram handle when signed in with Telegram", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/v1/profile")) {
        return jsonResponse({
          id: "aaaaaaaa-2222-3333-4444-555555555555",
          auth_method: "telegram",
          email: null,
          telegram_subject: "123456789",
          telegram_username: "runner_tg",
          display_name: null,
        });
      }
      if (url.endsWith("/api/v1/athlete-facts")) return jsonResponse({ facts: [] });
      if (url.endsWith("/api/v1/public/status")) {
        return jsonResponse({
          demo_enabled: true,
          email_registration_enabled: true,
          telegram_enabled: true,
          passkey_enabled: false,
        });
      }
      if (url.endsWith("/api/v1/state-window/priority")) return jsonResponse({ providers: [] });
      if (url.endsWith("/api/v1/tokens")) return jsonResponse({ tokens: [] });
      if (url.endsWith("/api/v1/calendar/athletes")) return jsonResponse([]);
      if (url.endsWith("/api/v1/integrations/open-wearables/status")) return jsonResponse({ linked: false });
      if (url.endsWith("/api/v1/plans")) return jsonResponse({ plans: [] });
      if (url.includes("/api/v1/activities")) return jsonResponse({ items: [] });
      if (url.endsWith("/api/v1/integrations/intervals/config")) {
        return jsonResponse({ configured: false, key_hint: null });
      }
      return jsonResponse({});
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getAllByText(/@runner_tg/).length).toBeGreaterThan(0);
    });
  });

  it("shows short ID and Telegram icon without question mark when username is absent", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/v1/profile")) {
        return jsonResponse({
          id: "01a28ac9-2222-3333-4444-555555555555",
          auth_method: "telegram",
          email: null,
          telegram_subject: "7983707689078208023",
          telegram_username: null,
          display_name: null,
        });
      }
      if (url.endsWith("/api/v1/athlete-facts")) return jsonResponse({ facts: [] });
      if (url.endsWith("/api/v1/public/status")) {
        return jsonResponse({
          demo_enabled: true,
          email_registration_enabled: true,
          telegram_enabled: true,
          passkey_enabled: false,
        });
      }
      if (url.endsWith("/api/v1/state-window/priority")) return jsonResponse({ providers: [] });
      if (url.endsWith("/api/v1/tokens")) return jsonResponse({ tokens: [] });
      if (url.endsWith("/api/v1/calendar/athletes")) return jsonResponse([]);
      if (url.endsWith("/api/v1/integrations/open-wearables/status")) return jsonResponse({ linked: false });
      if (url.endsWith("/api/v1/plans")) return jsonResponse({ plans: [] });
      if (url.includes("/api/v1/activities")) return jsonResponse({ items: [] });
      if (url.endsWith("/api/v1/integrations/intervals/config")) {
        return jsonResponse({ configured: false, key_hint: null });
      }
      return jsonResponse({});
    });

    render(<App />);

    await waitFor(() => {
      expect(screen.getAllByText("ID ···08023").length).toBeGreaterThan(0);
    });
    const avatars = Array.from(document.querySelectorAll(".journal-profile-avatar"));
    expect(avatars.length).toBeGreaterThan(0);
    for (const avatar of avatars) {
      expect(avatar.textContent).not.toContain("?");
      expect(avatar.querySelector("svg")).not.toBeNull();
    }
    expect(screen.queryByText(/7983707689078208023/)).not.toBeInTheDocument();
  });
});
