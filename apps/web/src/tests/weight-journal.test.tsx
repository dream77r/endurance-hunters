import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../i18n";
import { computeWeightYScale, WeightJournal } from "../components/WeightJournal";
import { todayIso, isoDayOffset } from "../format";

afterEach(() => vi.unstubAllGlobals());

it("previews Garmin and saves only after confirmation", async () => {
  const writes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.includes("/garmin/weight")) return Response.json({ weights: [71.5] });
    if (init.method === "POST") {
      const body = JSON.parse(String(init.body));
      writes.push(body);
      return Response.json(body);
    }
    return Response.json({ thresholds: [
      { metric: "weight_kg", value: 72, effective_from: isoDayOffset(todayIso(), -3) },
      { metric: "ftp_watts", value: 216, effective_from: isoDayOffset(todayIso(), -5) },
    ] });
  }));
  render(<WeightJournal />);
  fireEvent.click(await screen.findByText("Дневник веса"));
  fireEvent.click(await screen.findByText("Из Garmin"));
  await screen.findByDisplayValue("71.5");
  expect(writes).toHaveLength(0);
  fireEvent.click(screen.getByText("Сохранить вес"));
  expect(await screen.findByText(/71,75/)).toBeInTheDocument();
  expect(writes).toEqual([expect.objectContaining({metric:"weight_kg", value:71.5,
    effective_from:todayIso(), recalculate_future:false, upsert:false})]);
  expect(screen.getByText(/3,02/)).toBeInTheDocument();
});

it("sends an image only on request and lets the athlete correct a dated reading", async () => {
  const calls: RequestInit[] = [];
  const day = isoDayOffset(todayIso(), -1);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === "POST") {
      calls.push(init);
      if (url.endsWith("/weight-preview")) return Response.json({ kg: 74.2, day });
      return Response.json(JSON.parse(String(init.body)));
    }
    return Response.json({ thresholds: [{ metric: "weight_kg", value: 71, effective_from: day }] });
  }));
  render(<WeightJournal />);
  fireEvent.click(screen.getByText("Дневник веса"));
  await screen.findByText("71 кг", {selector:"button strong"});
  fireEvent.click(screen.getByText("Из фото или скриншота"));
  const image = new File(["test"], "scale.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Из фото или скриншота"), {target:{files:[image]}});
  expect(calls).toHaveLength(0);
  fireEvent.click(screen.getByText("Отправить ИИ для распознавания"));
  const input = await screen.findByDisplayValue("74.2");
  expect(calls).toHaveLength(1);
  expect((calls[0].body as FormData).get("image")).toBe(image);
  expect(screen.getByLabelText("Дата взвешивания")).toHaveValue(day);
  fireEvent.change(input, {target:{value:"74,1"}});
  fireEvent.click(screen.getByText("Заменить замер"));
  await screen.findByText("74,1 кг", {selector:"button strong"});
  expect(JSON.parse(String(calls[1].body))).toMatchObject({upsert:true,value:74.1,effective_from:day});
});

it.each([false, true])("refreshes Intervals wellness and the journal with Garmin linked=%s", async linked => {
  const { TodayWindowPage } = await import("../pages/TodayWindowPage");
  let synced = false;
  const imports: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/garmin/status")) return Response.json({ personal: linked, saved_key: linked });
    if (url.endsWith("/garmin/personal")) return Response.json({}, {status:429});
    if (url.endsWith("/intervals/config")) return Response.json({ configured: true });
    if (url.endsWith("/intervals/import")) {
      imports.push(JSON.parse(String(init.body)));
      synced = true;
      return Response.json({ wellness: {created: 1} });
    }
    if (url.endsWith("/thresholds")) return Response.json({ thresholds: synced
      ? [{metric:"weight_kg", effective_from:todayIso(), value:73.4, source:"intervals_icu"}] : [] });
    if (url.includes("/calendar/sessions")) return Response.json([]);
    return Response.json({checkin:null, metrics:{}, verdict:{signals_used:0}, load:{day:{}}, baselines:{}});
  }));
  render(<TodayWindowPage hasSession />);
  await screen.findByText("Дневник веса");
  fireEvent.click(document.querySelector<HTMLButtonElement>(".today-readiness-toggle")!);
  fireEvent.click(screen.getByRole("button", { name: "Обновить данные" }));
  expect(await screen.findByText("73,4 кг")).toBeVisible();
  expect(imports).toEqual([{oldest:isoDayOffset(todayIso(), -1), newest:todayIso(),
    include_wellness:true, include_activities:false}]);
});

it("shows selected period average for 90 days and syncs history from Garmin", async () => {
  const syncCalls: unknown[] = [];
  let synced = false;
  const today = todayIso();
  const d4 = isoDayOffset(today, -4);
  const d40 = isoDayOffset(today, -40);
  const d70 = isoDayOffset(today, -70);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/garmin/weight/sync") && init?.method === "POST") {
      syncCalls.push(JSON.parse(String(init.body)));
      synced = true;
      return Response.json({ created: 2, updated: 0, unchanged: 1, skipped: 0, days: 90, readings: 3 });
    }
    return Response.json({
      thresholds: synced
        ? [
            { metric: "weight_kg", value: 86.0, effective_from: d70, source: "garmin" },
            { metric: "weight_kg", value: 85.0, effective_from: d40, source: "garmin" },
            { metric: "weight_kg", value: 84.6, effective_from: d4, source: "garmin" },
          ]
        : [{ metric: "weight_kg", value: 84.6, effective_from: d4, source: "garmin" }],
    });
  }));
  render(<WeightJournal />);
  fireEvent.click(await screen.findByText("Дневник веса"));
  const select = await screen.findByLabelText("Период графика");
  fireEvent.change(select, { target: { value: "90" } });
  expect(await screen.findByText(/Среднее за 90 дн\./)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Синхронизировать за 90 дн. из Garmin" }));
  expect(await screen.findByText(/85,2 кг/)).toBeInTheDocument();
  expect(screen.getByText(/Среднее за 7 дней/)).toBeInTheDocument();
  expect(syncCalls).toEqual([{ days: 90, newest: today }]);
});

it("shows 90-day average even when there are no weigh-ins in the last 7 days", async () => {
  const today = todayIso();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    thresholds: [
      { metric: "weight_kg", value: 86.0, effective_from: isoDayOffset(today, -60), source: "garmin" },
      { metric: "weight_kg", value: 84.0, effective_from: isoDayOffset(today, -20), source: "garmin" },
    ],
  })));
  render(<WeightJournal />);
  fireEvent.click(await screen.findByText("Дневник веса"));
  fireEvent.change(await screen.findByLabelText("Период графика"), { target: { value: "90" } });
  expect(await screen.findByText(/Среднее за 90 дн\./)).toBeInTheDocument();
  expect(screen.getByText(/85 кг/)).toBeInTheDocument();
  expect(screen.queryByText(/Среднее за 7 дней/)).not.toBeInTheDocument();
});

it("builds readable Y-axis ticks and renders scale labels and average line on the weight chart", async () => {
  expect(computeWeightYScale(84.6, 96.0)).toEqual({ min: 80, max: 100, ticks: [80, 85, 90, 95, 100] });
  expect(computeWeightYScale(84.6, 87.4)).toEqual({ min: 84, max: 88, ticks: [84, 85, 86, 87, 88] });
  expect(computeWeightYScale(84.6, 84.6)).toEqual({ min: 83, max: 87, ticks: [83, 84, 85, 86, 87] });

  const today = todayIso();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({
    thresholds: [
      { metric: "weight_kg", value: 96.0, effective_from: isoDayOffset(today, -300), source: "garmin" },
      { metric: "weight_kg", value: 89.5, effective_from: isoDayOffset(today, -120), source: "garmin" },
      { metric: "weight_kg", value: 84.6, effective_from: isoDayOffset(today, -4), source: "garmin" },
    ],
  })));
  render(<WeightJournal />);
  fireEvent.click(await screen.findByText("Дневник веса"));
  fireEvent.change(await screen.findByLabelText("Период графика"), { target: { value: "365" } });
  const chart = await screen.findByRole("img", { name: "Динамика веса" });
  const yTicks = Array.from(chart.querySelectorAll("[data-y-tick]")).map(el => el.getAttribute("data-y-tick"));
  expect(yTicks).toEqual(["80", "85", "90", "95", "100"]);
  expect(chart.querySelector("[data-avg-line='true']")).toBeInTheDocument();
  expect(chart.textContent).toContain("ср.");
});
