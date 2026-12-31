import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import i18n from "../i18n";
import { SettingsIntegrationsPage } from "../pages/SettingsIntegrationsPage";

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/");
});

it("syncs the linked account and processes each selected device file", async () => {
  const names: string[] = [];
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    requests.push(path);
    if (path.endsWith("/status")) return Response.json({ linked: true });
    if (path.endsWith("/open-wearables/providers")) return Response.json([
      { provider: "garmin", name: "Garmin", ready: false, connected: false },
      { provider: "whoop", name: "WHOOP", ready: true, connected: false },
      { provider: "polar", name: "Polar", ready: true, connected: true },
    ]);
    if (path.endsWith("/pull/polar?days=7")) return Response.json({ queued: true, days: 7 }, { status: 202 });
    if (path.endsWith("/import-archive")) return Response.json({
      imported: 2, existing: 1, skipped: 2, failed: ["missing.tcx"],
    });
    if (path.endsWith("/upload")) {
      names.push(((options.body as FormData).get("file") as File).name);
      return Response.json({}, { status: names.length === 1 ? 422 : 201 });
    }
    if (path.endsWith("/sync")) {
      return Response.json({ created: 2, updated: 0, unchanged: 0, skipped: 0 });
    }
    return Response.json({ providers: [], tokens: [], items: [] });
  }));
  render(<SettingsIntegrationsPage hasSession />);
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.sourceCloudTitle")) }));
  expect(await screen.findByRole("button", { name: "Подключить WHOOP" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Подключить Garmin" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Загрузить данные за период" }));
  await waitFor(() => expect(requests).toContain("/api/v1/integrations/open-wearables/sync"));
  fireEvent.click(screen.getByRole("button", { name: "Запросить историю Polar" }));
  expect(await screen.findByText(/Запрос на 7 дн/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.sourceFilesTitle")) }));
  const input = screen.getByLabelText(i18n.t("settings.uploadFile"));
  fireEvent.change(input, { target: { files: [new File([], "old.fit"), new File([], "ride.fit")] } });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("settings.uploadSubmit") }));
  await waitFor(() => expect(names).toEqual(["old.fit", "ride.fit"]));
  expect(await screen.findByRole("alert")).toHaveTextContent("old.fit");
  const archive = screen.getByLabelText(i18n.t("settings.archiveFile"));
  fireEvent.change(archive, { target: { files: [new File([], "history.zip")] } });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("settings.archiveSubmit") }));
  expect(await screen.findByText(/missing.tcx/)).toBeInTheDocument();
});

it("imports Intervals events only into the selected calendar using the saved connection", async () => {
  let submitted: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    if (path.endsWith("/plans")) return Response.json({ plans: [{ id: "season", name: "Season" }] });
    if (path.endsWith("/intervals/config")) {
      return Response.json({ configured: true, key_hint: "...9876", athlete_id: "i1" });
    }
    if (path.endsWith("/intervals/import")) {
      submitted = JSON.parse(String(options.body));
      return Response.json({ imported: 0, existing: 0, skipped: 0, events: { imported: 1, existing: 0, skipped: 0 } });
    }
    return Response.json({ linked: false, providers: [], tokens: [], items: [] });
  }));
  render(<SettingsIntegrationsPage hasSession />);
  fireEvent.click(screen.getByRole("tab", { name: /Intervals\.icu/ }));
  await screen.findByRole("option", { name: "Season" });
  const calendar = screen.getByLabelText("Календарь для занятий Intervals.icu");
  expect(calendar).toHaveValue("");
  fireEvent.change(calendar, { target: { value: "season" } });
  fireEvent.submit(calendar.closest("form")!);
  await waitFor(() => expect(submitted?.plan_id).toBe("season"));
  expect(submitted?.api_key).toBeUndefined();
  expect(submitted?.athlete_id).toBe("i1");
  expect(await screen.findByText(/Занятия в календаре/)).toBeInTheDocument();
});

it("connects Intervals.icu once and reuses the saved key for imports", async () => {
  let config: { configured: boolean; key_hint: string | null; athlete_id: string | null } = {
    configured: false, key_hint: null, athlete_id: null,
  };
  let saved: Record<string, unknown> | undefined;
  let imported: Record<string, unknown> | undefined;
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    if (path.endsWith("/intervals/config")) {
      if (options.method === "PUT") {
        saved = JSON.parse(String(options.body));
        config = { configured: true, key_hint: "...9876", athlete_id: String(saved?.athlete_id) };
        return Response.json(config);
      }
      if (options.method === "DELETE") {
        config = { configured: false, key_hint: null, athlete_id: null };
        return new Response(null, { status: 204 });
      }
      return Response.json(config);
    }
    if (path.endsWith("/intervals/import")) {
      imported = JSON.parse(String(options.body));
      return Response.json({ imported: 1, existing: 0, skipped: 0 });
    }
    return Response.json({ linked: false, providers: [], tokens: [], plans: [], items: [], facts: [] });
  }));
  render(<SettingsIntegrationsPage hasSession />);
  fireEvent.click(screen.getByRole("tab", { name: /Intervals\.icu/ }));
  fireEvent.click(await screen.findByRole("button", { name: i18n.t("settings.intervalsApiKey") }));
  fireEvent.change(await screen.findByLabelText(i18n.t("settings.intervalsAthlete")), {
    target: { value: "i42" },
  });
  fireEvent.change(screen.getByLabelText(i18n.t("settings.intervalsKey")), {
    target: { value: "test-9876" },
  });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("settings.intervalsVaultSave") }));
  await waitFor(() => expect(saved).toEqual({ api_key: "test-9876", athlete_id: "i42" }));
  expect(await screen.findByText(/9876/)).toBeInTheDocument();
  const importForm = screen.getByLabelText(i18n.t("settings.intervalsOldest")).closest("form")!;
  fireEvent.submit(importForm);
  await waitFor(() => expect(imported).toBeDefined());
  expect(imported?.api_key).toBeUndefined();
  expect(imported?.athlete_id).toBe("i42");
  expect(await screen.findByText(/Импортировано/)).toBeInTheDocument();
});

it("connects Intervals.icu by OAuth when the server has an OAuth app", async () => {
  const fetchMock = vi.fn(async (path: string, options: RequestInit) => {
    if (path.endsWith("/intervals/config")) {
      return Response.json({
        configured: false, key_hint: null, athlete_id: null,
        auth_mode: null, oauth_available: true,
      });
    }
    if (path.endsWith("/intervals/oauth/start")) {
      expect(options.method).toBe("POST");
      return Response.json({ authorize_url: "https://intervals.icu/oauth/authorize?client_id=eh" });
    }
    return Response.json({ linked: false, providers: [], tokens: [], plans: [], items: [], facts: [] });
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<SettingsIntegrationsPage hasSession />);
  fireEvent.click(screen.getByRole("tab", { name: /Intervals\.icu/ }));
  expect(screen.queryByLabelText(i18n.t("settings.intervalsKey"))).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: i18n.t("settings.intervalsConnect") }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    "/api/v1/integrations/intervals/oauth/start",
    expect.objectContaining({ method: "POST" }),
  ));
});

it("shows the saved Intervals.icu OAuth connection and consumes the callback notice", async () => {
  window.history.replaceState({}, "", "/settings?intervals=connected");
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/intervals/config")) {
      return Response.json({
        configured: true, key_hint: null, athlete_id: "i42",
        auth_mode: "oauth", oauth_available: true,
      });
    }
    return Response.json({ linked: false, providers: [], tokens: [], plans: [], items: [], facts: [] });
  }));
  try {
    render(<SettingsIntegrationsPage hasSession />);
    expect(await screen.findByText(i18n.t("settings.intervalsOauthConnected"))).toBeVisible();
    expect(await screen.findByRole("status")).toHaveTextContent(i18n.t("settings.intervalsSavedOk"));
    expect(window.location.search).toBe("");
    expect(screen.getByRole("button", { name: i18n.t("settings.intervalsRefresh") })).toBeVisible();
  } finally {
    window.history.replaceState({}, "", "/");
  }
});

it("offers a personal Garmin import to the enabled athlete and shows measured values", async () => {
  const requests: { path: string; body: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    if (path.endsWith("/garmin/status")) return Response.json({ personal: true, ready: false, connected: false });
    if (path.endsWith("/garmin/personal")) {
      requests.push({ path, body: String(options.body) });
      return Response.json({ created: 1, updated: 0, unchanged: 0, skipped: 0,
        workouts: { imported: 0, existing: 0, skipped: 0 } });
    }
    if (path.includes("/garmin/metrics?day=")) return Response.json({ resting_heart_rate_bpm: 47 });
    return Response.json({ linked: false, providers: [], tokens: [], items: [] });
  }));
  render(<SettingsIntegrationsPage hasSession />);
  fireEvent.click(await screen.findByText(i18n.t("garmin.options")));
  fireEvent.click(await screen.findByText("Синхронизация по личному ключу Garmin"));
  const input = screen.getByLabelText("Личный ключ Garmin для этой загрузки");
  fireEvent.change(input, { target: { value: "sample" } });
  fireEvent.click(screen.getByRole("button", { name: "Загрузить занятия и показатели" }));
  expect(await screen.findByText("47")).toBeInTheDocument();
  expect(requests).toHaveLength(1);
  expect(JSON.parse(requests[0].body).api_key).toBe("sample");
  expect(input).toHaveValue("");
});

it("reuses a saved Garmin credential, controls auto refresh and opens daily reports", async () => {
  const requests: { path: string; method?: string; body?: string }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    requests.push({ path, method: options.method, body: options.body as string });
    if (path.endsWith("/garmin/status")) return Response.json({ personal: true, can_save_key: true,
      saved_key: true, extended: true, auto_sync: false });
    if (path.endsWith("/garmin/key") || path.endsWith("/garmin/schedule")) return new Response(null, { status: 204 });
    if (path.endsWith("/garmin/personal")) return Response.json({ created: 0, updated: 0,
      unchanged: 0, skipped: 0, workouts: { imported: 0, existing: 0, skipped: 0 }, report_count: 1 });
    if (path.includes("/garmin/reports?")) return Response.json({ daily: { floorsAscended: 19 } });
    if (path.includes("/garmin/metrics?")) return Response.json({});
    return Response.json({ linked: false, providers: [], tokens: [], items: [] });
  }));
  render(<SettingsIntegrationsPage hasSession />);
  fireEvent.click(await screen.findByText(i18n.t("garmin.options")));
  fireEvent.click(await screen.findByText("Синхронизация по личному ключу Garmin"));
  expect(screen.getByText(/FIT.*GPS/)).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("Автообновление тренировок каждые 15 минут"));
  await waitFor(() => expect(screen.getByLabelText("Автообновление тренировок каждые 15 минут")).toBeChecked());
  fireEvent.click(screen.getByRole("button", { name: "Загрузить занятия и показатели" }));
  expect(await screen.findByText("19")).toBeInTheDocument();
  const syncs = requests.filter(r => r.path.endsWith("/garmin/personal"));
  expect(syncs).toHaveLength(7);
  for (const r of syncs) {
    const body = JSON.parse(r.body!);
    expect(body.oldest).toBe(body.newest);
    expect(body.extended).toBe(true);
    expect(body.api_key).toBeUndefined();
  }
  fireEvent.click(screen.getByRole("button", { name: "Удалить ключ" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Загрузить занятия и показатели" })).toBeDisabled());
});

it("imports 90 days of Garmin history in 30-day chunks without triggering daily report fan-out", async () => {
  const requests: { oldest: string; newest: string; extended: boolean }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, options: RequestInit) => {
    if (path.endsWith("/garmin/status")) {
      return Response.json({
        personal: true,
        can_save_key: true,
        saved_key: true,
        extended: true,
        auto_sync: true,
      });
    }
    if (path.endsWith("/garmin/personal")) {
      requests.push(JSON.parse(String(options.body)));
      return Response.json({
        created: 3,
        updated: 0,
        unchanged: 0,
        skipped: 0,
        workouts: { imported: 2, existing: 0, skipped: 0 },
        hrv_nights: 10,
        hrv_unavailable: false,
        report_count: 0,
        unavailable: [],
        rate_limited: false,
      });
    }
    if (path.includes("/garmin/reports?") || path.includes("/garmin/metrics?")) {
      return Response.json({});
    }
    return Response.json({ linked: false, providers: [], tokens: [], items: [] });
  }));
  render(<SettingsIntegrationsPage hasSession />);
  fireEvent.click(await screen.findByText(i18n.t("garmin.options")));
  fireEvent.click(screen.getByRole("button", { name: i18n.t("garmin.last90") }));
  fireEvent.click(screen.getByRole("button", { name: i18n.t("garmin.readPersonal") }));
  await waitFor(() => expect(requests).toHaveLength(3));
  for (const body of requests) {
    expect(body.extended).toBe(false);
    const spanDays =
      (Date.parse(body.newest) - Date.parse(body.oldest)) / 86400000 + 1;
    expect(spanDays).toBeGreaterThanOrEqual(1);
    expect(spanDays).toBeLessThanOrEqual(30);
  }
});

it("keeps manual Garmin JSON import and measurements available without Garmin Connect", async () => {
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    requests.push(path);
    if (path.endsWith("/garmin/status")) {
      return Response.json({ ready: false, personal: false, connected: false, catalog_error: false });
    }
    if (path.endsWith("/garmin/wellness-file")) {
      return Response.json({ created: 1, updated: 0, unchanged: 0, skipped: 0 });
    }
    if (path.includes("/garmin/metrics?day=")) return Response.json({ resting_heart_rate_bpm: 47 });
    return Response.json({ linked: false, providers: [], tokens: [], items: [] });
  }));
  render(<SettingsIntegrationsPage hasSession />);
  expect(await screen.findByText(i18n.t("garmin.unavailable"))).toBeVisible();
  expect(screen.getByRole("heading", { name: i18n.t("garmin.title"), level: 4 })).toBeInTheDocument();
  fireEvent.click(await screen.findByText(i18n.t("garmin.options")));
  fireEvent.click(screen.getByText(i18n.t("garmin.importHealth")));
  fireEvent.change(screen.getByLabelText(i18n.t("garmin.selectJson")), {
    target: { files: [new File(["{}"], "sleepData.json", { type: "application/json" })] },
  });
  fireEvent.click(screen.getByRole("button", { name: i18n.t("garmin.loadHealth") }));
  expect(await screen.findByText(/sleepData\.json/)).toBeInTheDocument();
  expect(requests.some((path) => path.endsWith("/garmin/wellness-file"))).toBe(true);
  fireEvent.click(screen.getByText(i18n.t("garmin.measurements")));
  expect(await screen.findByText("47")).toBeInTheDocument();
});

it.each(["ru", "en"])("organizes Settings into Devices, AI, Profile and System tabs (%s)", async (lang) => {
  await i18n.changeLanguage(lang);
  try {
    vi.stubGlobal("fetch", vi.fn(async (path: string) => path.includes("/calendar/sessions")
      ? Response.json([])
      : Response.json({ linked: false, providers: [], tokens: [], plans: [], items: [], facts: [] })));
    render(<SettingsIntegrationsPage hasSession />);
    expect(screen.getByRole("heading", { name: i18n.t("settings.quickStartTitle") })).toBeVisible();
    expect(screen.getByRole("heading", { name: i18n.t("garmin.title") })).toBeVisible();
    expect(screen.queryByText(i18n.t("settings.tokensTitle"))).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.sourceFilesTitle")) }));
    expect(location.hash).toBe("#device-files");
    expect(screen.getByLabelText(i18n.t("settings.uploadFile"))).toBeVisible();
    expect(screen.getByLabelText(i18n.t("settings.archiveFile"))).toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: /Intervals\.icu/ }));
    expect(screen.getByText(i18n.t("settings.intervalsTitle"))).toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.sourceCloudTitle")) }));
    expect(screen.getByText(i18n.t("settings.wearablesTitle"))).toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.navAi")) }));
    expect(screen.getByText(i18n.t("settings.starterTitle"))).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.factsTitle")) }));
    expect(screen.getByText(i18n.t("settings.factsHint"))).toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.navSystem")) }));
    expect(screen.getByRole("heading", { name: i18n.t("settings.priorityTitle") })).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.tokensTitle")) }));
    expect(screen.getByText(i18n.t("settings.tokenGuide"))).toBeVisible();
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(i18n.t("settings.activitiesTitle")) }));
    expect(screen.getByRole("heading", { name: i18n.t("settings.activitiesTitle") })).toBeVisible();
  } finally {
    await i18n.changeLanguage("ru");
  }
});
