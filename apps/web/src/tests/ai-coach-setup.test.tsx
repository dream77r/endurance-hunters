import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import i18n from "../i18n";
import { SettingsIntegrationsPage } from "../pages/SettingsIntegrationsPage";

afterEach(() => vi.unstubAllGlobals());

function mockSettingsFetch() {
  return vi.fn(async (path: string) => {
    if (path.includes("/ai/starter-kit")) {
      return Response.json({
        locale: "ru",
        remote_mcp_url: "https://diary.example.org/api/mcp",
        profile: {},
        system_prompt: "Ты тренер по выносливости.",
        skill_markdown: "# Тренер",
        client_configs: {
          claude_desktop: {
            custom_connector: {
              name: "Endurance Hunters",
              remote_mcp_url: "https://diary.example.org/api/mcp",
              auth: "oauth2_pkce",
              steps: ["Step 1"],
            },
            claude_desktop_config_json: {
              mcpServers: {
                endurance: { command: "uv", args: ["run"] },
              },
            },
          },
          cursor: {
            http: { mcpServers: { endurance: { url: "https://diary.example.org/api/mcp" } } },
          },
          codex: {
            http: '[mcp_servers.endurance]\nurl = "https://diary.example.org/api/mcp"\n',
            stdio: '[mcp_servers.endurance]\ncommand = "uv"\n',
          },
          opencode: {
            http: { mcp: { servers: { endurance: { type: "remote", url: "https://diary.example.org/api/mcp" } } } },
          },
        },
        mcpServers: {},
        verification_command: "curl https://diary.example.org/api/mcp",
      });
    }
    if (path.endsWith("/calendar/athletes")) return Response.json([]);
    if (path.endsWith("/athlete-facts")) return Response.json({ facts: [] });
    return Response.json({ linked: false, providers: [], tokens: [], items: [], plans: [] });
  });
}

it("shows a plain-language one-link AI coach setup without raw developer JSON", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  vi.stubGlobal("fetch", mockSettingsFetch());

  render(<SettingsIntegrationsPage hasSession />);
  fireEvent.click(screen.getByRole("tab", { name: i18n.t("settings.navAi") }));
  fireEvent.click(screen.getByRole("tab", { name: i18n.t("settings.aiSubTabExternal") }));

  const urlField = await screen.findByDisplayValue("https://diary.example.org/api/mcp");
  expect(urlField).toBeInTheDocument();

  // Raw developer JSON should not be shown on the main view
  expect(screen.queryByText(/claude_desktop_config_json/)).not.toBeInTheDocument();
  expect(screen.queryByText(/DATABASE_URL/)).not.toBeInTheDocument();

  // Copying the link works in one click
  fireEvent.click(screen.getByRole("button", { name: i18n.t("settings.aiCopyLink") }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://diary.example.org/api/mcp"));

  // Switching to Cursor shows a one-click install link
  fireEvent.click(screen.getByRole("button", { name: i18n.t("settings.aiTabCursor") }));
  const cursorLink = screen.getByRole("link", { name: i18n.t("settings.aiCursorOpen") });
  expect(cursorLink.getAttribute("href")).toMatch(/^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?/);

  // Switching to plain chat shows the no-setup path to calendar
  fireEvent.click(screen.getByRole("button", { name: i18n.t("settings.aiTabPlainChat") }));
  expect(screen.getByRole("link", { name: i18n.t("settings.aiPlainChatOpen") })).toBeInTheDocument();

  // Developer configs remain accessible inside the collapsed developer section
  fireEvent.click(screen.getByText(i18n.t("settings.aiDevTitle")));
  expect(await screen.findByText(/DATABASE_URL|endurance_api|claude_desktop_config_json/)).toBeInTheDocument();
});
