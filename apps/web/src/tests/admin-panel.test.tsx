import { fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import i18n from "../i18n";
import { extensions } from "../extensions";
import { AdminPage } from "../pages/AdminPage";
import { parseRoute, useRoute } from "../router";

afterEach(() => {
  vi.unstubAllGlobals();
  delete extensions.Admin;
  delete extensions.AdminTabs;
  history.replaceState({}, "", "/");
});

it("lets the server owner save a shared AI key and daily token limit", async () => {
  let savedBody: Record<string, unknown> | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, options: RequestInit = {}) => {
      if (path.endsWith("/ai/coach/admin/config") && (options.method ?? "GET") === "GET") {
        return Response.json({
          providers: [
            {
              id: "openrouter",
              label: "OpenRouter",
              transport: "openai",
              default_base_url: "https://openrouter.ai/api/v1",
              default_model: "deepseek/deepseek-chat-v3-0324",
              example_models: ["deepseek/deepseek-chat-v3-0324"],
              supports_oauth: true,
              requires_base_url: false,
            },
            {
              id: "deepseek",
              label: "DeepSeek",
              transport: "openai",
              default_base_url: "https://api.deepseek.com/v1",
              default_model: "deepseek-chat",
              example_models: ["deepseek-chat"],
              supports_oauth: false,
              requires_base_url: false,
            },
          ],
          source: "none",
          enabled: false,
          provider: null,
          base_url: null,
          model: null,
          key_hint: null,
          daily_token_limit: 50000,
          today_total_tokens: 1200,
          today_active_users: 2,
        });
      }
      if (path.endsWith("/ai/coach/admin/overview")) {
        return Response.json({
          today: "2026-12-20",
          summary: {
            users_total: 2,
            users_active_today: 2,
            server_tokens_today: 1200,
            server_tokens_total: 8400,
            server_requests_today: 3,
            server_requests_total: 19,
            near_limit_today: 2,
            limit_reached_today: 1,
            subscription_requests: 4,
            default_daily_limit: 50000,
          },
          models: [
            {
              provider: "deepseek",
              model: "deepseek-chat",
              using_server_key: true,
              tokens_today: 1200,
              tokens_total: 8400,
              requests_today: 3,
              requests_total: 19,
            },
          ],
          users: [
            { id: "new", contact: "new@example.org", key_mode: "server", model: "new-default", models_used: [], tokens_today: 0, tokens_total: 0, requests_total: 0, requests_today: 0, daily_limit: 500000 },
            {
              id: "01940000-0000-7000-8000-000000000001",
              contact: "athlete@example.org",
              auth_kind: "email",
              is_demo: false,
              registered_at: "2026-12-20T08:00:00+00:00",
              key_mode: "server",
              provider: "deepseek",
              model: "deepseek-chat",
              daily_limit: 50000,
              tokens_today: 1200,
              requests_today: 3,
              tokens_total: 8400,
              requests_total: 19,
              last_active_date: "2026-12-20",
              models_used: ["deepseek-chat"],
            },
            {
              id: "01940000-0000-7000-8000-000000000002",
              contact: "Telegram · 019400",
              auth_kind: "telegram",
              is_demo: false,
              registered_at: "2026-12-19T08:00:00+00:00",
              key_mode: "byok",
              provider: "openrouter",
              model: "anthropic/claude-sonnet-4",
              daily_limit: null,
              tokens_today: 0,
              requests_today: 0,
              tokens_total: 0,
              requests_total: 0,
              last_active_date: null,
              models_used: ["anthropic/claude-sonnet-4"],
            },
          ],
        });
      }
      if (path.endsWith("/ai/coach/admin/config") && options.method === "PUT") {
        savedBody = JSON.parse(String(options.body));
        return Response.json({
          providers: [
            {
              id: "deepseek",
              label: "DeepSeek",
              transport: "openai",
              default_base_url: "https://api.deepseek.com/v1",
              default_model: "deepseek-chat",
              example_models: ["deepseek-chat"],
              supports_oauth: false,
              requires_base_url: false,
            },
          ],
          source: "db",
          enabled: true,
          provider: "deepseek",
          base_url: null,
          model: "deepseek-chat",
          key_hint: "...4321",
          daily_token_limit: 30000,
          today_total_tokens: 1200,
          today_active_users: 2,
        });
      }
      return Response.json({});
    }),
  );

  render(<AdminPage hasSession />);
  expect(await screen.findByRole("tab", { name: i18n.t("admin.tabAi") })).toHaveAttribute("aria-selected", "true");
  for (const [key, count] of [["nearLimit", 2], ["limitReached", 1], ["subscriptions", 4]] as const) {
    expect(screen.getByText(i18n.t(`admin.${key}`)).parentElement).toHaveTextContent(String(count));
  }
  expect(screen.getAllByText("deepseek-chat").length).toBeGreaterThanOrEqual(1);

  fireEvent.click(screen.getByRole("button", { name: "DeepSeek" }));
  fireEvent.change(screen.getByLabelText(i18n.t("admin.dailyLimitLabel")), {
    target: { value: "30000" },
  });
  fireEvent.change(screen.getByLabelText(i18n.t("settings.aiKeyLabel")), {
    target: { value: "sk-deepseek-secret-4321" },
  });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("admin.save") }));

  await waitFor(() => expect(savedBody?.provider).toBe("deepseek"));
  expect(savedBody?.daily_token_limit).toBe(30000);
  expect(savedBody?.api_key).toBe("sk-deepseek-secret-4321");
  expect(await screen.findByText(i18n.t("admin.saved"))).toBeInTheDocument();

  fireEvent.click(screen.getByRole("tab", { name: i18n.t("admin.tabUsers") }));
  expect(await screen.findByText("athlete@example.org")).toBeInTheDocument();
  expect(screen.getByText("new-default")).toBeInTheDocument();
  expect(screen.getByText("Telegram · 019400")).toBeInTheDocument();
  expect(screen.getByText(i18n.t("admin.keyByok"))).toBeInTheDocument();
  expect(screen.getByText("anthropic/claude-sonnet-4")).toBeInTheDocument();
});

it("splits cloud admin sections across tabs and opens #telegram directly when AdminTabs is enabled", async () => {
  extensions.AdminTabs = true;
  extensions.Admin = ({ section, profileTimezone }) => (
    <div data-testid={`ee-${section}`}>{`${section}:${profileTimezone ?? ""}`}</div>
  );
  history.replaceState({}, "", "/dream#telegram");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      if (path.endsWith("/ai/coach/admin/config")) {
        return Response.json({
          providers: [],
          source: "none",
          enabled: false,
          provider: null,
          base_url: null,
          model: null,
          key_hint: null,
          daily_token_limit: 50000,
          today_total_tokens: 0,
          today_active_users: 0,
        });
      }
      return Response.json({
        today: "2026-12-28",
        summary: {
          users_total: 1,
          users_active_today: 0,
          server_tokens_today: 0,
          server_tokens_total: 0,
          server_requests_today: 0,
          server_requests_total: 0,
          default_daily_limit: 50000,
        },
        models: [],
        users: [],
      });
    }),
  );

  render(<AdminPage hasSession profileTimezone="Europe/Moscow" />);
  expect(await screen.findByTestId("ee-telegram")).toHaveTextContent("telegram:Europe/Moscow");
  fireEvent.click(screen.getByRole("tab", { name: i18n.t("admin.tabAi") }));
  expect(await screen.findByTestId("ee-ai")).toHaveTextContent("ai:Europe/Moscow");
  fireEvent.click(screen.getByRole("tab", { name: i18n.t("admin.tabUsers") }));
  expect(await screen.findByTestId("ee-activity")).toHaveTextContent("activity:Europe/Moscow");
});

it("blocks non-admin users with a clear forbidden message", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ detail: "Admin access required" }, { status: 403 })),
  );

  render(<AdminPage hasSession />);
  expect(await screen.findByText(i18n.t("admin.forbiddenTitle"))).toBeInTheDocument();
});

it.each(["/dream", "/dream/"])("opens the admin page at %s", path => {
  expect(parseRoute(path)).toEqual({ name: "admin" });
});

it.each(["/admin", "/admin/"])("preserves bookmarks from %s without adding history", path => {
  const original = location.href;
  try {
    history.replaceState({}, "", path + "?view=usage#limits");
    const length = history.length;
    const { result } = renderHook(useRoute);
    expect(result.current.name).toBe("admin");
    expect(location.pathname + location.search + location.hash).toBe("/dream?view=usage#limits");
    expect(history.length).toBe(length);
  } finally {
    history.replaceState({}, "", original);
  }
});
