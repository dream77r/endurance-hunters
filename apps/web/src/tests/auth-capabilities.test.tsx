import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GuestWelcome } from "../components/GuestWelcome";
import i18n from "../i18n";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

type Capabilities = {
  demo_enabled: boolean;
  email_registration_enabled: boolean;
  telegram_enabled: boolean;
  passkey_enabled: boolean;
};

function mockStatus(status: Capabilities) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    if (url.endsWith("/api/v1/public/status")) return jsonResponse(status);
    return jsonResponse({});
  });
}

describe("AuthPanel server capabilities and passwordless email OTP", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("hides Telegram, Passkey and email form when the server disables them", async () => {
    const fetch = mockStatus({
      demo_enabled: false,
      email_registration_enabled: false,
      telegram_enabled: false,
      passkey_enabled: false,
    });
    render(<GuestWelcome />);
    fireEvent.click(screen.getByRole("button", { name: i18n.t("today.signIn") }));

    expect(await screen.findByText(i18n.t("auth.registerUnavailable"))).toBeVisible();
    expect(screen.queryByRole("button", { name: i18n.t("auth.telegram") })).toBeNull();
    expect(screen.queryByRole("button", { name: i18n.t("auth.passkey") })).toBeNull();
    expect(screen.queryByRole("button", { name: i18n.t("auth.sendCode") })).toBeNull();
    await waitFor(() => {
      expect(fetch.mock.calls.filter(([input]) => String(input).endsWith("/public/status"))).toHaveLength(1);
    });
  });

  it("hides Passkey even when enabled on the server and signs in with a 6-digit email code", async () => {
    const calls: Array<{ url: string; body?: unknown }> = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, body });
      if (url.endsWith("/api/v1/public/status")) {
        return jsonResponse({
          demo_enabled: false,
          email_registration_enabled: true,
          telegram_enabled: true,
          passkey_enabled: true,
        });
      }
      if (url.endsWith("/api/v1/auth/email/otp/start")) {
        return new Response(null, { status: 202 });
      }
      if (url.endsWith("/api/v1/auth/email/otp/verify")) {
        return jsonResponse({ user_id: "0191ef06-45a3-76d0-b392-31fe9269c046", access_token: "jwt-123" });
      }
      return jsonResponse({});
    });

    render(<GuestWelcome />);
    fireEvent.click(screen.getByRole("button", { name: i18n.t("today.signIn") }));

    expect(await screen.findByRole("button", { name: i18n.t("auth.telegram") })).toBeVisible();
    expect(screen.queryByRole("button", { name: i18n.t("auth.passkey") })).toBeNull();
    expect(screen.queryByLabelText(i18n.t("auth.password"))).toBeNull();

    fireEvent.change(screen.getByLabelText(i18n.t("auth.email")), {
      target: { value: "runner@example.com" },
    });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("auth.sendCode") }));

    expect(await screen.findByText(i18n.t("auth.otpSent"))).toBeVisible();
    expect(calls.find((c) => c.url.endsWith("/otp/start"))?.body).toEqual({
      email: "runner@example.com",
      locale: "en",
    });

    fireEvent.change(screen.getByLabelText(i18n.t("auth.code")), {
      target: { value: "12a34b567" },
    });
    expect(screen.getByLabelText(i18n.t("auth.code"))).toHaveValue("123456");

    fireEvent.click(screen.getByRole("button", { name: i18n.t("auth.signIn") }));
    await waitFor(() => {
      expect(localStorage.getItem("eh_access_token")).toBe("jwt-123");
    });
    expect(calls.find((c) => c.url.endsWith("/otp/verify"))?.body).toEqual({
      email: "runner@example.com",
      code: "123456",
    });
  });
});
