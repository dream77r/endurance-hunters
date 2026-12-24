import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import i18n from "../i18n";
import OAuthConsent from "../OAuthConsent";

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
  delete (window as unknown as Record<string, unknown>).Telegram;
});

it("shows the registered destination and sends the approved permissions with the owner's session", async () => {
  await i18n.changeLanguage("en");
  const parameters = {
    client_id: "test-client", redirect_uri: "https://client.example/callback",
    state: "client-state", scope: "read:wellness",
  };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ client_name: "Desktop", scopes: [parameters.scope], parameters }))
    .mockResolvedValueOnce(Response.json({ access_token: "test-session" }))
    .mockResolvedValueOnce(Response.json({}, { status: 409 }));
  vi.stubGlobal("fetch", fetch);
  render(<OAuthConsent />);
  expect(await screen.findByText("Read the wellness window")).toBeInTheDocument();
  expect(screen.getByText(/Desktop · https:\/\/client.example\/callback/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("href",
    parameters.redirect_uri + "?error=access_denied&state=client-state");
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "user@example.org" } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: "test-password" } });
  fireEvent.click(screen.getByRole("button", { name: "Sign in and allow access" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/oauth/authorize", {
    method: "POST", body: JSON.stringify(parameters),
    headers: { Authorization: "Bearer test-session", "Content-Type": "application/json" },
  }));
  expect(await screen.findByRole("alert")).toBeInTheDocument();
});

it("reuses an active browser session in one click and falls back to sign-in on 401", async () => {
  await i18n.changeLanguage("en");
  window.localStorage.setItem("eh_access_token", "active-tg-jwt");
  const parameters = {
    client_id: "test-client", redirect_uri: "http://127.0.0.1:41234/callback",
    state: "cli-state", scope: "read:wellness",
  };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ client_name: "Codex", scopes: ["read:wellness"], parameters }))
    .mockResolvedValueOnce(Response.json({}, { status: 401 }));
  vi.stubGlobal("fetch", fetch);

  render(<OAuthConsent />);
  const allowSession = await screen.findByRole("button", { name: "Allow access with current session" });
  expect(screen.queryByLabelText("Email")).not.toBeInTheDocument();
  fireEvent.click(allowSession);

  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/oauth/authorize", {
    method: "POST",
    body: JSON.stringify(parameters),
    headers: { Authorization: "Bearer active-tg-jwt", "Content-Type": "application/json" },
  }));
  expect(fetch).not.toHaveBeenCalledWith("/api/v1/auth/email/login", expect.anything());
  expect(await screen.findByRole("button", { name: "Sign in and allow access" })).toBeInTheDocument();
  expect(window.localStorage.getItem("eh_access_token")).toBeNull();
});

it("completes consent for a Telegram-only athlete via Telegram OIDC", async () => {
  await i18n.changeLanguage("en");
  const parameters = {
    client_id: "test-client", redirect_uri: "http://127.0.0.1:41234/callback",
    state: "tg-state", scope: "read:wellness",
  };
  const tgAuth = vi.fn((_opts: unknown, cb: (token: string) => void) => cb("tg-id-token"));
  (window as unknown as Record<string, unknown>).Telegram = { Login: { auth: tgAuth } };
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ client_name: "Codex", scopes: ["read:wellness"], parameters }))
    .mockResolvedValueOnce(Response.json({
      request_id: "01930000-0000-7000-8000-000000000001",
      nonce: "abcd1234",
      client_id: "123456",
    }))
    .mockResolvedValueOnce(Response.json({
      user_id: "01930000-0000-7000-8000-000000000002",
      access_token: "telegram-jwt",
    }))
    .mockResolvedValueOnce(Response.json({}, { status: 409 }));
  vi.stubGlobal("fetch", fetch);

  render(<OAuthConsent />);
  const tgButton = await screen.findByRole("button", { name: "Sign in with Telegram" });
  fireEvent.click(tgButton);

  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/auth/telegram/start", { method: "POST" }));
  expect(tgAuth).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/auth/telegram/finish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ request_id: "01930000-0000-7000-8000-000000000001", id_token: "tg-id-token" }),
  }));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/oauth/authorize", {
    method: "POST",
    body: JSON.stringify(parameters),
    headers: { Authorization: "Bearer telegram-jwt", "Content-Type": "application/json" },
  }));
  expect(window.localStorage.getItem("eh_access_token")).toBe("telegram-jwt");
});

it("completes consent for a Passkey athlete via WebAuthn", async () => {
  await i18n.changeLanguage("en");
  const parameters = {
    client_id: "test-client", redirect_uri: "http://127.0.0.1:41234/callback",
    state: "pk-state", scope: "read:plan",
  };
  const getCredential = vi.fn().mockResolvedValue({
    id: "cred-id",
    rawId: new Uint8Array([1, 2, 3]).buffer,
    type: "public-key",
    response: {
      authenticatorData: new Uint8Array([4]).buffer,
      clientDataJSON: new Uint8Array([5]).buffer,
      signature: new Uint8Array([6]).buffer,
      userHandle: new Uint8Array([7]).buffer,
    },
  });
  Object.defineProperty(navigator, "credentials", {
    configurable: true,
    value: { get: getCredential },
  });
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ client_name: "Codex", scopes: ["read:plan"], parameters }))
    .mockResolvedValueOnce(Response.json({
      request_id: "01930000-0000-7000-8000-000000000003",
      options: { challenge: "AQID", rpId: "localhost" },
    }))
    .mockResolvedValueOnce(Response.json({
      user_id: "01930000-0000-7000-8000-000000000004",
      access_token: "passkey-jwt",
    }))
    .mockResolvedValueOnce(Response.json({}, { status: 409 }));
  vi.stubGlobal("fetch", fetch);

  render(<OAuthConsent />);
  const passkeyButton = await screen.findByRole("button", { name: "Sign in with Passkey" });
  fireEvent.click(passkeyButton);

  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/auth/passkeys/login/start", { method: "POST" }));
  expect(getCredential).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/auth/passkeys/login/finish", expect.objectContaining({
    method: "POST",
    headers: { "Content-Type": "application/json" },
  })));
  await waitFor(() => expect(fetch).toHaveBeenCalledWith("/api/v1/oauth/authorize", {
    method: "POST",
    body: JSON.stringify(parameters),
    headers: { Authorization: "Bearer passkey-jwt", "Content-Type": "application/json" },
  }));
});
