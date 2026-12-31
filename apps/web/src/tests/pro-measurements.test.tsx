import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "../i18n";
import { ProAnalyticsPage } from "../pages/ProAnalyticsPage";

afterEach(() => vi.unstubAllGlobals());

it.each([true, false])("opens the workout linked from a medal even after selecting a recent workout (in list: %s)", async inList => {
  const recent = { id: "recent", sport: "run", start_at: "2026-12-01", duration_sec: 1800 };
  const first = { ...recent, id: "first", start_at: "2020-01-01" };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.includes("/activities?limit=")) return Response.json({ items: inList ? [recent, first] : [recent] });
    if (path.endsWith("/activities/first")) return Response.json(first);
    return Response.json({}, { status: 404 });
  }));
  const url = window.location.href;
  try {
    const page = render(<ProAnalyticsPage hasSession initialTab="session" />);
    expect(await screen.findByLabelText("Тренировка для разбора")).toHaveValue("recent");
    history.replaceState(null, "", "/pro?activity=first");
    page.rerender(<ProAnalyticsPage hasSession initialTab="session" />);
    await waitFor(() => expect(screen.getByLabelText("Тренировка для разбора")).toHaveValue("first"));
  } finally {
    history.replaceState(null, "", url);
  }
});

it("uses the chosen workout and leaves gaps in its published route", async () => {
  const cards = ["a", "b"].map((id, n) => ({ id, activity_id:id, caption:id, sport:"run",
    clipped_track: [0,1,10,11].map(s=>({lat:n+s*.001, lon:n+1+s*.001, timestamp_offset_sec:s})) }));
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.includes("recorded-volume")) return Response.json([]);
    if (path.includes("power-peaks")) return Response.json({ windows_sec:[],power_watts:[] });
    if (path.includes("/performance")) return Response.json({ samples:120, windows_sec:[5,15], pace_sec_km:[300,310], power_watts:[], zones_seconds:null, score:null, drift_pct:4.5, threshold_date:"2026-12-01" });
    if (path.includes("/social/cards")) return Response.json(cards);
    return Response.json({ items: cards.map(c=>({id:c.id,name:"Run "+c.id,sport:"run",start_at:"2026-12-01",duration_sec:1800})) });
  }));
  render(<ProAnalyticsPage hasSession initialTab="session" />);
  const select = await screen.findByLabelText("Тренировка для разбора");
  fireEvent.change(select, {target:{value:"b"}});
  expect(await screen.findByText(/4[,.]5\s?%/)).toBeInTheDocument();
  expect(document.querySelectorAll('[data-chart="route"] polyline')).toHaveLength(2);
  expect(document.querySelectorAll('[data-chart="ctl-atl-tsb"] polyline')).toHaveLength(0);
});

it("keeps charts with measured series and shows genuine zeros", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.includes("recorded-volume")) return Response.json([
      { date:"2026-01-01", ctl:0, atl:1, tsb:null },
      { date:"2026-01-02", ctl:1, atl:2, tsb:0 },
    ]);
    if (path.includes("power-peaks")) return Response.json({ windows_sec:[5,10], power_watts:[170,140] });
    if (path.includes("/performance")) return Response.json({ samples:12, windows_sec:[5], pace_sec_km:[300],
      zones_seconds:[0,12], score:0, drift_pct:0, threshold_date:null });
    if (path.includes("/social/cards")) return Response.json([]);
    return Response.json({ items:[{id:"x",sport:"run",start_at:null,duration_sec:12}] });
  }));
  render(<ProAnalyticsPage hasSession />);
  expect(await screen.findByRole("tab", { name: "Динамика" })).toHaveAttribute("aria-selected", "true");
  expect(document.querySelectorAll('[data-chart="ctl-atl-tsb"] polyline')).toHaveLength(2);
  expect(document.querySelector('[data-panel="power-curve-comparison"]')).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Разбор тренировки" }));
  expect(await screen.findByText("0.0%")).toBeVisible();
  expect(document.querySelector('[data-chart="zones"] rect')).toBeInTheDocument();
  expect(document.querySelector('[data-chart="mmpace"]')).toBeNull();
  expect(document.querySelector('[data-chart="route"]')).toBeNull();
});
