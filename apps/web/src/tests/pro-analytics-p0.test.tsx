import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../i18n";
import i18n from "../i18n";
import { KeyMetricsCard } from "../components/AnalyticsCards";
import {
  EfTrendCard,
  FtpTteCard,
  PowerCurveComparisonCard,
  ZoneDistributionCard,
} from "../components/ProAnalyticsPanels";
import { ProAnalyticsPage } from "../pages/ProAnalyticsPage";
import type { EfTrendSummary, FtpTteSummary, PowerPeaks, ThresholdVersion } from "../api";

beforeEach(async () => {
  await i18n.changeLanguage("ru");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Pro analytics P0 panels", () => {
  it("switches W / W/kg across key metrics and power curve, and stays honest without weight", () => {
    const thresholds: ThresholdVersion[] = [
      { id: "1", metric: "ftp_watts", value: 280, effective_from: "2026-12-01", created_at: "2026-12-01T00:00:00Z" },
      { id: "2", metric: "tte_sec", value: 2400, effective_from: "2026-12-01", created_at: "2026-12-01T00:00:00Z" },
      { id: "3", metric: "weight_kg", value: 70, effective_from: "2026-12-01", created_at: "2026-12-01T00:00:00Z" },
    ];
    const { rerender } = render(
      <KeyMetricsCard thresholds={thresholds} onDate="2026-12-20" locale="ru" />,
    );
    expect(screen.getByText("280")).toBeVisible();
    expect(screen.getByText("40 мин")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Вт/кг" }));
    expect(screen.getByText("4,00")).toBeVisible();

    // Without weight, switching to W/kg shows honest hint rather than fake zero.
    rerender(
      <KeyMetricsCard
        thresholds={thresholds.slice(0, 1)}
        onDate="2026-12-20"
        locale="ru"
        unit="wkg"
        weightKg={null}
      />,
    );
    expect(screen.getByText(/укажите вес/i)).toBeVisible();
  });

  it("renders extended 1s-90m power curve comparing 12w peaks against selected session", () => {
    const peaks: PowerPeaks = {
      days: 90,
      windows_sec: [5, 15, 60, 300, 1200, 3600],
      power_watts: [900, 750, 500, 340, 280, 250],
      extended_windows_sec: [1, 5, 15, 30, 60, 120, 300, 480, 600, 1200, 2400, 3600, 5400],
      extended_power_watts: [1050, 900, 750, 620, 500, 410, 340, 315, 300, 280, 265, 250, 230],
      weight_kg: 70,
      activities: 5,
      samples: 12000,
    };
    const onUnit = vi.fn();
    render(
      <PowerCurveComparisonCard
        peaks={peaks}
        sessionWindows={peaks.extended_windows_sec}
        sessionPower={[800, 700, 600, 500, 420, 350, 300, 280, 270, 250, null, null, null]}
        unit="w"
        weightKg={70}
        onUnitChange={onUnit}
        locale="ru"
      />,
    );
    expect(document.querySelector('[data-series="12w"]')).toBeInTheDocument();
    expect(document.querySelector('[data-series="session"]')).toBeInTheDocument();
    expect(screen.getByText("1050 Вт")).toBeVisible();
    expect(screen.getByText("230 Вт")).toBeVisible();
  });

  it("renders 7 power zones and 5 HR zones for both workout and weekly views", () => {
    render(
      <ZoneDistributionCard
        sessionPowerZones={[60, 300, 600, 900, 120, 60, 10]}
        sessionHrZones={[120, 900, 600, 300, 130]}
        sessionHrBasis="lthr"
        weeklyZones={{
          days: 84,
          end: "2026-12-20",
          activities: 2,
          power_zones_sec: [120, 600, 1200, 1800, 240, 120, 20],
          hr_zones_sec: [240, 1800, 1200, 600, 260],
          weeks: [
            {
              week_start: "2026-12-14",
              power_zones_sec: [120, 600, 1200, 1800, 240, 120, 20],
              hr_zones_sec: [240, 1800, 1200, 600, 260],
              activities: 2,
            },
          ],
        }}
        locale="ru"
      />,
    );
    expect(screen.getByText(/Z7 · 10 с/)).toBeVisible();
    expect(screen.getByText(/по LTHR/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "По неделям (12 нед)" }));
    expect(screen.getByText(/14 дек/)).toBeVisible();
  });

  it("renders EF trend personal band, verdict, estimate badge, and honest empty state", () => {
    const trend: EfTrendSummary = {
      days: 84,
      end: "2026-12-20",
      is_estimate: true,
      assumptions: ["ef_np_over_avg_hr"],
      points: [
        { activity_id: "a", date: "2026-10-10", name: "Base", ef: 1.4, np_watts: 196, average_hr_bpm: 140, duration_sec: 3600 },
        { activity_id: "b", date: "2026-12-15", name: "Build", ef: 1.6, np_watts: 224, average_hr_bpm: 140, duration_sec: 3600 },
      ],
      window_4w_median: 1.6,
      window_12w_median: 1.45,
      band_low: 1.42,
      band_high: 1.56,
      delta_pct: 10.3,
      sample_count_4w: 2,
      sample_count_12w: 6,
      verdict: "rising",
    };
    const { rerender } = render(<EfTrendCard trend={trend} locale="ru" />);
    expect(screen.getByText("Оценка")).toBeVisible();
    expect(screen.getByText("Растёт")).toBeVisible();
    expect(screen.getByText("+10.3%")).toBeVisible();
    expect(document.querySelector(".pro-ef-band")).toBeInTheDocument();

    rerender(<EfTrendCard trend={{ ...trend, points: [], verdict: "insufficient_data" }} locale="ru" />);
    expect(screen.getByText(/Нет данных/i)).toBeVisible();
  });

  it("shows FTP/TTE estimate basis, 12-week history, and submits manual confirmation", async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: "t2", metric: "ftp_watts", value: 266 }));
    vi.stubGlobal("fetch", fetchMock);
    const onConfirmed = vi.fn(async () => {});
    const summary: FtpTteSummary = {
      days: 84,
      end: "2026-12-20",
      is_estimate: true,
      assumptions: ["ftp_95pct_20m_or_60m_or_cp"],
      confirmed_ftp_watts: 250,
      confirmed_ftp_effective_from: "2026-11-01",
      confirmed_ftp_source: "manual",
      confirmed_ftp_basis: null,
      confirmed_tte_sec: 2100,
      confirmed_tte_effective_from: "2026-11-01",
      estimated_ftp_watts: 266,
      estimated_tte_sec: 2700,
      basis: "peak20m",
      basis_window_sec: 1200,
      basis_peak_watts: 280,
      basis_activity_id: "act-1",
      basis_activity_name: "20m Test",
      basis_activity_date: "2026-12-16",
      weight_kg: 70,
      ftp_history: [
        { id: "t1", metric: "ftp_watts", value: 250, effective_from: "2026-11-01", created_at: "2026-11-01T00:00:00Z" },
      ],
      tte_history: [],
    };
    render(
      <FtpTteCard
        summary={summary}
        unit="w"
        weightKg={70}
        locale="ru"
        today="2026-12-20"
        readOnly={false}
        onConfirmed={onConfirmed}
      />,
    );
    expect(screen.getByText(/Пик 20 мин \(280 Вт × 0,95\)/)).toBeVisible();
    expect(screen.getByText(/20m Test/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "Подтвердить порог" }));
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/thresholds",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("supports excluding a workout from analytics and recalculating on ProAnalyticsPage", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string, init?: RequestInit) => {
        calls.push(`${init?.method ?? "GET"} ${path}`);
        if (path.includes("/analytics")) {
          return Response.json({
            id: "act-1",
            owner_id: "u1",
            sport: "bike",
            name: "Morning Ride",
            start_at: "2026-12-18T08:00:00Z",
            duration_sec: 3600,
            distance_m: 30000,
            tags: [],
            rpe: null,
            interval_rpe: null,
            auto_share_blocked: false,
            auto_share_reason: null,
            exclude_from_analytics: true,
            analytics_threshold_date: null,
            has_relative_stream: false,
            merged_into_id: null,
            merged_activity_ids: [],
            created_at: "2026-12-18T09:00:00Z",
          });
        }
        if (path.includes("/recalculate")) {
          return Response.json({
            samples: 3600,
            windows_sec: [5, 15, 60, 300, 1200, 3600],
            pace_sec_km: [null, null, null, null, null, null],
            zones_seconds: null,
            power_zones_sec: [0, 3600, 0, 0, 0, 0, 0],
            hr_zones_sec: [0, 3600, 0, 0, 0],
            hr_zone_basis: "lthr",
            score: 55,
            drift_pct: 2.1,
            threshold_date: "2026-12-20",
            analytics_threshold_date: "2026-12-20",
            exclude_from_analytics: false,
            warnings: [],
          });
        }
        if (path.includes("recorded-volume")) return Response.json([]);
        if (path.includes("power-peaks")) return Response.json({ days: 90, windows_sec: [], power_watts: [], activities: 0, samples: 0 });
        if (path.includes("/summary/zones")) return Response.json({ days: 84, end: "2026-12-20", activities: 0, power_zones_sec: null, hr_zones_sec: null, weeks: [] });
        if (path.includes("/summary/ef-trend")) return Response.json({ days: 84, end: "2026-12-20", is_estimate: true, assumptions: [], points: [], window_4w_median: null, window_12w_median: null, band_low: null, band_high: null, delta_pct: null, sample_count_4w: 0, sample_count_12w: 0, verdict: "insufficient_data" });
        if (path.includes("/summary/ftp-estimate")) return Response.json({ days: 84, end: "2026-12-20", is_estimate: true, assumptions: [], confirmed_ftp_watts: null, confirmed_ftp_effective_from: null, confirmed_ftp_source: null, confirmed_ftp_basis: null, confirmed_tte_sec: null, confirmed_tte_effective_from: null, estimated_ftp_watts: null, estimated_tte_sec: null, basis: "none", basis_window_sec: null, basis_peak_watts: null, basis_activity_id: null, basis_activity_name: null, basis_activity_date: null, weight_kg: null, ftp_history: [], tte_history: [] });
        if (path.includes("/thresholds")) return Response.json({ thresholds: [] });
        if (path.includes("/social/cards")) return Response.json([]);
        if (path.includes("/performance")) {
          return Response.json({
            samples: 3600,
            windows_sec: [5, 15, 60, 300, 1200, 3600],
            pace_sec_km: [null, null, null, null, null, null],
            zones_seconds: null,
            score: 60,
            drift_pct: 2.1,
            threshold_date: "2026-12-18",
            exclude_from_analytics: false,
            warnings: ["missing_ftp"],
          });
        }
        return Response.json({
          items: [
            {
              id: "act-1",
              owner_id: "u1",
              sport: "bike",
              name: "Morning Ride",
              start_at: "2026-12-18T08:00:00Z",
              duration_sec: 3600,
              distance_m: 30000,
              tags: [],
              rpe: null,
              interval_rpe: null,
              auto_share_blocked: false,
              auto_share_reason: null,
              exclude_from_analytics: false,
              analytics_threshold_date: null,
              has_relative_stream: false,
              merged_into_id: null,
              merged_activity_ids: [],
              created_at: "2026-12-18T09:00:00Z",
            },
          ],
        });
      }),
    );

    render(<ProAnalyticsPage hasSession initialTab="session" />);
    expect(await screen.findByText(/Задайте FTP на дату тренировки/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Исключить из аналитики" }));
    await waitFor(() => expect(calls.some((c) => c.startsWith("PATCH /api/v1/activities/act-1/analytics"))).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "Пересчитать по актуальным порогам" }));
    await waitFor(() => expect(calls.some((c) => c.startsWith("POST /api/v1/activities/act-1/recalculate"))).toBe(true));
  });
});
