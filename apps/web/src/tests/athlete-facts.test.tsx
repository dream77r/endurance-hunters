import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import i18n from "../i18n";
import { SettingsIntegrationsPage } from "../pages/SettingsIntegrationsPage";

afterEach(() => vi.unstubAllGlobals());

it("adds, hides and deletes profile facts in settings", async () => {
  const requests: { path: string; method?: string; body?: string }[] = [];
  let facts = [
    {
      id: "f1",
      category: "health",
      content: "Берегу колено",
      active: true,
      created_at: "2026-12-16T10:00:00Z",
      updated_at: "2026-12-16T10:00:00Z",
    },
  ];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    const method = options.method ?? "GET";
    const body = options.body ? String(options.body) : undefined;
    requests.push({ path, method, body });
    if (path.endsWith("/athlete-facts") && method === "GET") return Response.json({ facts });
    if (path.endsWith("/athlete-facts") && method === "POST") {
      const payload = JSON.parse(body!);
      const created = {
        id: "f2",
        ...payload,
        active: true,
        created_at: "2026-12-16T11:00:00Z",
        updated_at: "2026-12-16T11:00:00Z",
      };
      facts = [...facts, created];
      return Response.json(created, { status: 201 });
    }
    if (path.endsWith("/athlete-facts/f1") && method === "PATCH") {
      facts = facts.map((fact) => (fact.id === "f1" ? { ...fact, active: false } : fact));
      return Response.json(facts[0]);
    }
    if (path.endsWith("/athlete-facts/f1") && method === "DELETE") {
      facts = facts.filter((fact) => fact.id !== "f1");
      return new Response(null, { status: 204 });
    }
    return Response.json({ linked: false, providers: [], tokens: [], items: [] });
  }));

  render(<SettingsIntegrationsPage hasSession />);
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.navAi")) }));
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.factsTitle")) }));
  expect(await screen.findByText("Берегу колено")).toBeInTheDocument();

  fireEvent.change(screen.getByLabelText(i18n.t("settings.factsCategory")), {
    target: { value: "schedule" },
  });
  fireEvent.change(screen.getByLabelText(i18n.t("settings.factsContent")), {
    target: { value: "Тренировки только до 6 утра" },
  });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("settings.factsAdd") }));
  expect(await screen.findByText("Тренировки только до 6 утра")).toBeInTheDocument();
  const created = requests.find((request) => request.method === "POST");
  expect(JSON.parse(created!.body!)).toEqual({
    category: "schedule",
    content: "Тренировки только до 6 утра",
  });

  fireEvent.click(screen.getAllByRole("button", { name: i18n.t("settings.factsDeactivate") })[0]);
  expect(await screen.findByText(new RegExp(i18n.t("settings.factsInactive")))).toBeInTheDocument();
  const toggled = requests.find((request) => request.method === "PATCH");
  expect(JSON.parse(toggled!.body!)).toEqual({ active: false });

  fireEvent.click(screen.getAllByRole("button", { name: i18n.t("settings.factsDelete") })[0]);
  await waitFor(() => expect(screen.queryByText("Берегу колено")).toBeNull());
  expect(screen.getByText("Тренировки только до 6 утра")).toBeInTheDocument();
});
