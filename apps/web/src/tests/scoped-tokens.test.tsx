import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import i18n from "../i18n";
import { SettingsIntegrationsPage } from "../pages/SettingsIntegrationsPage";

afterEach(() => vi.unstubAllGlobals());

it("lets a coach scope a token to a linked athlete and shows the binding", async () => {
  let created: Record<string, unknown> | undefined;
  const tokens = [
    {
      id: "t1",
      subject_athlete_id: null,
      name: "Existing",
      token_prefix: "eh_pat_1234",
      scopes: ["read:plan"],
      expires_at: null,
      revoked_at: null,
      last_used_at: null,
      created_at: "2026-12-16T10:00:00Z",
    },
  ];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    if (path.endsWith("/calendar/athletes")) {
      return Response.json([{ id: "a1", label: "student@example.org", role: "head" }]);
    }
    if (path.endsWith("/tokens") && (options.method ?? "GET") === "GET") {
      return Response.json({ tokens });
    }
    if (path.endsWith("/tokens") && options.method === "POST") {
      created = JSON.parse(String(options.body));
      return Response.json(
        { ...tokens[0], id: "t2", name: created!.name, subject_athlete_id: "a1", access_token: "secret" },
        { status: 201 },
      );
    }
    if (path.endsWith("/state-window/checkin") || path.endsWith("/athlete-facts")) {
      return Response.json({ facts: [] });
    }
    return Response.json({ linked: false, providers: [], tokens: [], items: [] });
  }));

  render(<SettingsIntegrationsPage hasSession />);
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.navSystem")) }));
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.tokensTitle")) }));
  const select = await screen.findByLabelText(i18n.t("settings.tokensSubject"));
  fireEvent.change(select, { target: { value: "a1" } });
  fireEvent.change(screen.getByLabelText(i18n.t("settings.tokensName")), {
    target: { value: "Student token" },
  });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("settings.tokensCreate") }));
  await waitFor(() => expect(created?.subject_athlete_id).toBe("a1"));
  expect(
    await screen.findByText(new RegExp(`Ученик: student@example\\.org`)),
  ).toBeInTheDocument();
});
