import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import App from "../App";
import { ApiError, apiRequest } from "../api";
import { AuthPanel } from "../components/AuthPanel";
import i18n from "../i18n";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("expired sessions and auth errors", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, "", "/");
  });

  it("clears an expired token on a protected 401 and returns to the guest screen with a calm notice", async () => {
    localStorage.setItem("eh_access_token", "expired-jwt");
    localStorage.setItem("eh_user_id", "athlete-1");
    let protectedCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/v1/public/status")) {
        return jsonResponse({ demo_enabled: true });
      }
      protectedCalls += 1;
      return jsonResponse({ detail: "Invalid or expired credentials" }, 401);
    });

    render(<App />);

    expect(await screen.findByRole("status")).toHaveTextContent(i18n.t("auth.sessionExpired"));
    await waitFor(() => {
      expect(localStorage.getItem("eh_access_token")).toBeNull();
      expect(localStorage.getItem("eh_user_id")).toBeNull();
    });
    expect(screen.getByRole("button", { name: i18n.t("today.signIn") })).toBeVisible();
    expect(screen.queryByText(i18n.t("today.import"))).toBeNull();
    const callsAfterReset = protectedCalls;
    await waitFor(() => {
      expect(protectedCalls).toBe(callsAfterReset);
    });
  });

  it("does not clear a session when an unauthenticated sign-in returns 401", async () => {
    localStorage.setItem("eh_access_token", "active-jwt");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ detail: "Invalid or expired credentials" }, 401),
    );

    await expect(
      apiRequest("/auth/email/login", {
        body: { email: "runner@example.org", password: "test-password" },
        auth: false,
      }),
    ).rejects.toBeInstanceOf(ApiError);
    expect(localStorage.getItem("eh_access_token")).toBe("active-jwt");
  });

  it.each(["ru", "en"] as const)(
    "resends the sign-in code once with a translated double-click-safe button (%s)",
    async (language) => {
      await i18n.changeLanguage(language);
      const bodies: Array<Record<string, unknown>> = [];
      let finishResend: (() => void) | null = null;
      vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
        const url = String(input);
        if (url.endsWith("/api/v1/auth/email/otp/start")) {
          bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
          if (bodies.length === 1) return Promise.resolve(new Response(null, { status: 202 }));
          return new Promise<Response>((resolve) => {
            finishResend = () => resolve(new Response(null, { status: 202 }));
          });
        }
        return Promise.resolve(jsonResponse({}, 404));
      });

      render(
        <AuthPanel
          open
          setOpen={vi.fn()}
          onChange={vi.fn()}
          serverStatus={{
            demo_enabled: false,
            email_registration_enabled: true,
            telegram_enabled: false,
            passkey_enabled: false,
          }}
        />,
      );

      fireEvent.change(screen.getByLabelText(i18n.t("auth.email")), {
        target: { value: "runner@example.org" },
      });
      fireEvent.click(screen.getByRole("button", { name: i18n.t("auth.sendCode") }));
      await screen.findByText(i18n.t("auth.otpSent"));

      const resend = screen.getByRole("button", { name: i18n.t("auth.resendCode") });
      expect(resend).toBeVisible();
      fireEvent.click(resend);
      await waitFor(() => expect(resend).toBeDisabled());
      fireEvent.click(resend);
      expect(bodies).toEqual([
        { email: "runner@example.org", locale: language },
        { email: "runner@example.org", locale: language },
      ]);
      await act(async () => {
        finishResend?.();
      });
      expect(await screen.findByText(i18n.t("auth.otpResent"))).toBeVisible();
      await waitFor(() => expect(resend).toBeEnabled());
    },
  );

  it("shows a human-readable message for rate limiting instead of a raw error", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse({ detail: "Too Many Requests" }, 429),
    );
    render(
      <AuthPanel
        open
        setOpen={vi.fn()}
        onChange={vi.fn()}
        serverStatus={{
          demo_enabled: false,
          email_registration_enabled: true,
          telegram_enabled: false,
          passkey_enabled: false,
        }}
      />,
    );
    fireEvent.change(screen.getByLabelText(i18n.t("auth.email")), {
      target: { value: "runner@example.org" },
    });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("auth.sendCode") }));
    expect(await screen.findByRole("alert")).toHaveTextContent(i18n.t("errors.429"));
  });
});
