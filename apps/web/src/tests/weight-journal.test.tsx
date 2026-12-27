import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../i18n";
import { WeightJournal } from "../components/WeightJournal";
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
  fireEvent.click(screen.getByRole("button", { name: "Обновить данные" }));
  expect(await screen.findByText("73,4 кг")).toBeVisible();
  expect(imports).toEqual([{oldest:isoDayOffset(todayIso(), -1), newest:todayIso(),
    include_wellness:true, include_activities:false}]);
});
