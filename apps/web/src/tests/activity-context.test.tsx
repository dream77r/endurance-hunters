import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Activity } from "../api";
import { saveSessionToken } from "../authSession";
import { todayIso } from "../format";
import i18n from "../i18n";
import { ProAnalyticsPage } from "../pages/ProAnalyticsPage";
import { TodayWindowPage } from "../pages/TodayWindowPage";

const activity: Activity = {
  id: "a1",
  owner_id: "u1",
  sport: "run",
  name: "Intervals",
  start_at: "2026-12-01T10:00:00Z",
  duration_sec: 1800,
  distance_m: 5000,
  tags: ["heat"],
  rpe: 7,
  interval_rpe: [{ label: "4th", offset_sec: 600, rpe: 9 }],
  auto_share_blocked: false,
  auto_share_reason: null,
  has_relative_stream: false,
  merged_into_id: null,
  merged_activity_ids: [],
  created_at: "2026-12-01T10:30:00Z",
};

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("condition tags and RPE", () => {
  it("saves compact morning check-in tags", async () => {
    saveSessionToken("local-token", "local-user");
    const writes: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.includes("/calendar/sessions")) return Response.json([]);
      if (url.includes("/calendar/week")) {
        return Response.json({ owner: "local-user", plan: { id: "p" }, days: [] });
      }
      if (init.method === "PUT") {
        const body = JSON.parse(String(init.body));
        writes.push(body);
        return Response.json({ id: "c1", ...body });
      }
      return Response.json({
        date: todayIso(),
        checkin: null,
        metrics: {},
        baselines: {},
        verdict: { code: "ready", intensity: "as_planned", reasons: [], signals_used: 0 },
        load: { day: {}, week: {} },
        freshness: { sleep: null, hrv: null, rhr: null },
      });
    }));
    render(<TodayWindowPage hasSession />);
    const travel = await screen.findByRole("button", { name: "Перелёт или поездка" });
    expect(travel).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(travel);
    expect(travel).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Жара" }));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить чек-ин" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ tags: ["travel", "heat"] });
  });

  it("edits workout tags, session RPE and interval RPE in the workout card", async () => {
    const patches: unknown[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.includes("recorded-volume")) return Response.json([]);
      if (url.includes("power-peaks")) return Response.json({ windows_sec: [], power_watts: [] });
      if (url.includes("/performance")) {
        return Response.json({
          samples: 120,
          windows_sec: [5, 15],
          pace_sec_km: [300, 310],
          zones_seconds: null,
          score: null,
          drift_pct: null,
          threshold_date: null,
        });
      }
      if (url.includes("/social/cards")) return Response.json([]);
      if (url.includes(`/activities/${activity.id}/context`) && init.method === "PATCH") {
        const body = JSON.parse(String(init.body));
        patches.push(body);
        return Response.json({ ...activity, ...body });
      }
      return Response.json({ items: [activity] });
    }));
    render(<ProAnalyticsPage hasSession initialTab="session" />);
    fireEvent.click(await screen.findByText(i18n.t("activityContext.summary")));
    expect(screen.getByRole("button", { name: "Жара" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Классика" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Лыжероллеры" })).toBeVisible();
    expect(screen.getByLabelText("RPE тренировки")).toHaveValue("7");
    expect(screen.getByLabelText("Отрезок 1")).toHaveValue("4th");

    fireEvent.click(screen.getByRole("button", { name: "Добавить отрезок" }));
    fireEvent.change(screen.getByLabelText("Отрезок 2"), { target: { value: "6th" } });
    fireEvent.change(screen.getByLabelText("Время от старта, с 2"), { target: { value: "1200" } });
    fireEvent.change(screen.getByLabelText("RPE отрезка 2"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("RPE тренировки"), { target: { value: "8" } });
    fireEvent.click(screen.getByRole("button", { name: "Дорожка" }));
    fireEvent.click(screen.getByRole("button", { name: "Сохранить условия" }));

    await waitFor(() => expect(patches).toHaveLength(1));
    expect(patches[0]).toEqual({
      tags: ["heat", "treadmill"],
      rpe: 8,
      interval_rpe: [
        { label: "4th", offset_sec: 600, rpe: 9 },
        { label: "6th", offset_sec: 1200, rpe: 10 },
      ],
    });
    expect(await screen.findByText(i18n.t("activityContext.saved"))).toBeVisible();
  });

  it("unmerges merged duplicates from the workout card", async () => {
    const merged: Activity = { ...activity, merged_activity_ids: ["a2"] };
    let unmerged = false;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url.includes("recorded-volume")) return Response.json([]);
      if (url.includes("power-peaks")) return Response.json({ windows_sec: [], power_watts: [] });
      if (url.includes("/performance")) {
        return Response.json({
          samples: 60, windows_sec: [], pace_sec_km: [], zones_seconds: null,
          score: null, drift_pct: null, threshold_date: null,
        });
      }
      if (url.includes("/social/cards")) return Response.json([]);
      if (url.includes("/activities/a1/unmerge") && init.method === "POST") {
        unmerged = true;
        return Response.json({ unmerged: ["a2"] });
      }
      return Response.json({
        items: unmerged ? [{ ...activity, merged_activity_ids: [] }, { ...activity, id: "a2" }] : [merged],
      });
    }));
    render(<ProAnalyticsPage hasSession initialTab="session" />);
    fireEvent.click(await screen.findByRole("button", { name: i18n.t("settings.unmerge") }));
    expect(await screen.findByText(i18n.t("settings.unmerged", { count: 1 }))).toBeVisible();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: i18n.t("settings.unmerge") })).toBeNull(),
    );
  });
});
