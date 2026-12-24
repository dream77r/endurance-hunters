import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import "../i18n";
import i18n from "../i18n";
import {
  buildLoadGuide,
  buildPowerProfile,
  buildWeekOverview,
  latestThresholds,
  normalizeSport,
  type LoadGuideModel,
} from "../analyticsCards";
import type { Activity, ThresholdVersion } from "../api";
import type { DailyLoadPoint } from "../components/TrainingLoadChart";
import {
  KeyMetricsCard,
  LoadGuideCard,
  PowerProfileCard,
  WeekOverviewCard,
} from "../components/AnalyticsCards";

function loadDays(count: number, minutes: number, ctl = 50, atl = 40): DailyLoadPoint[] {
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(Date.UTC(2026, 10, 10 + index)).toISOString().slice(0, 10);
    return { date, minutes, ctl, atl, tsb: ctl - atl };
  });
}

beforeEach(async () => {
  await i18n.changeLanguage("ru");
});

describe("analytics card helpers", () => {
  it("builds a Monday-based week from recorded volume and dominant sport", () => {
    const today = "2026-12-23";
    const volume: DailyLoadPoint[] = ["2026-12-21", "2026-12-22"].map((date, index) => ({
      date, minutes: index === 0 ? 42 : 55, ctl: 20, atl: 25, tsb: -5,
    }));
    const activities = [
      { id: "a", sport: "cycling", start_at: "2026-12-22T08:00:00", duration_sec: 3600, name: "Ride" },
      { id: "b", sport: "running", start_at: "2026-12-22T17:00:00", duration_sec: 1200, name: "Run" },
    ] as Activity[];
    const model = buildWeekOverview(today, volume, activities, "ru");
    expect(model.startDate).toBe("2026-12-21");
    expect(model.endDate).toBe("2026-12-27");
    expect(model.days[0].minutes).toBe(42);
    expect(model.days[0].isRest).toBe(false);
    expect(model.days[1].minutes).toBe(55);
    expect(model.days[1].sport).toBe("bike");
    expect(model.days[1].activityName).toBe("Ride");
    expect(model.days[2].isRest).toBe(true);
    expect(model.totalMinutes).toBe(97);
  });

  it("recognizes winter and other activities instead of collapsing them into other", () => {
    expect(normalizeSport("nordic_ski")).toBe("nordic_ski");
    expect(normalizeSport("CrossCountrySkiing")).toBe("nordic_ski");
    expect(normalizeSport("xc_skate_ski")).toBe("nordic_ski");
    expect(normalizeSport("RollerSki")).toBe("roller_ski");
    expect(normalizeSport("SkiErg")).toBe("ski_erg");
    expect(normalizeSport("AlpineSki")).toBe("alpine_ski");
    expect(normalizeSport("ski_touring")).toBe("backcountry_ski");
    expect(normalizeSport("Snowboarding")).toBe("snowboard");
    expect(normalizeSport("IceHockey")).toBe("hockey");
    expect(normalizeSport("Rowing")).toBe("rowing");
    expect(normalizeSport("CrossFit")).toBe("crossfit");
    expect(normalizeSport("mystery_sport")).toBe("other");
  });

  it("shows hockey and cross-country skiing by name on the week card", () => {
    const today = "2026-12-23";
    const volume: DailyLoadPoint[] = ["2026-12-21", "2026-12-22"].map((date, index) => ({
      date, minutes: index === 0 ? 75 : 60, ctl: 20, atl: 25, tsb: -5,
    }));
    const activities = [
      { id: "h", sport: "hockey", start_at: "2026-12-21T18:00:00", duration_sec: 4500, name: "Hockey" },
      { id: "s", sport: "nordic_ski", start_at: "2026-12-22T08:00:00", duration_sec: 3600, name: "Ski" },
    ] as Activity[];
    const model = buildWeekOverview(today, volume, activities, "ru");
    expect(model.days[0].sport).toBe("hockey");
    expect(model.days[1].sport).toBe("nordic_ski");
    render(<WeekOverviewCard model={model} locale="ru" />);
    expect(screen.getAllByText("Хоккей").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Лыжные гонки").length).toBeGreaterThan(0);
  });

  it("builds six load-guide weeks and waits for a 42-day base", () => {
    const short = buildLoadGuide("2026-12-23", loadDays(10, 60, 30, 35));
    expect(short.weeks).toHaveLength(6);
    expect(short.hasFullBase).toBe(false);
    expect(short.zone).toBe("warmup");
    expect(short.bands).toHaveLength(0);

    const full = buildLoadGuide("2026-12-23", loadDays(42, 60, 60, 55));
    expect(full.hasFullBase).toBe(true);
    expect(full.baseline).toBe(420);
    expect(full.zone).toBe("optimal");
    expect(full.bands.map((band) => band.key)).toEqual(["underload", "optimal", "elevated", "overload"]);
    expect(full.currentLoad).toBeGreaterThan(0);
  });

  it("normalizes measured power peaks into a personal profile", () => {
    const profile = buildPowerProfile({
      days: 90,
      windows_sec: [5, 15, 60, 300, 1200, 3600],
      power_watts: [900, 800, 500, 350, 280, 240],
      activities: 3,
      samples: 100,
    });
    expect(profile).not.toBeNull();
    expect(profile?.axes).toHaveLength(6);
    expect(profile?.strongestIndex).toBe(0);
    expect(profile?.axes[0].relative).toBe(10);
    expect(profile?.axes[2].relative).toBeCloseTo(500 / 900 * 10, 5);
    expect(buildPowerProfile({ days: 90, windows_sec: [5, 15], power_watts: [100, 90], activities: 1, samples: 2 })).toBeNull();
  });

  it("picks only thresholds effective on the date", () => {
    const thresholds: ThresholdVersion[] = [
      { id: "1", metric: "ftp_watts", value: 240, effective_from: "2026-11-01", created_at: "2026-11-01T00:00:00Z" },
      { id: "2", metric: "ftp_watts", value: 260, effective_from: "2026-12-10", created_at: "2026-12-10T00:00:00Z" },
      { id: "3", metric: "ftp_watts", value: 300, effective_from: "2027-01-01", created_at: "2026-12-20T00:00:00Z" },
    ];
    expect(latestThresholds(thresholds, "2026-12-23").ftp_watts.value).toBe(260);
    expect(latestThresholds(thresholds, "2026-11-10").ftp_watts.value).toBe(240);
  });
});

describe("analytics cards", () => {
  it("renders week rings, load guide, thresholds and power profile cards", () => {
    const today = "2026-12-23";
    const volume: DailyLoadPoint[] = Array.from({ length: 63 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 9, 22 + index)).toISOString().slice(0, 10);
      return { date, minutes: index % 7 === 0 ? 0 : 65, ctl: 55, atl: index === 62 ? 60 : 45, tsb: 0 };
    });
    const week = buildWeekOverview(today, volume, [], "ru");
    const guide: LoadGuideModel = buildLoadGuide(today, volume);
    const thresholds: ThresholdVersion[] = [
      { id: "1", metric: "ftp_watts", value: 248, effective_from: "2026-12-01", created_at: "2026-12-01T00:00:00Z" },
      { id: "2", metric: "threshold_hr_bpm", value: 171, effective_from: "2026-12-01", created_at: "2026-12-01T00:00:00Z" },
      { id: "3", metric: "threshold_pace_sec_km", value: 250, effective_from: "2026-12-01", created_at: "2026-12-01T00:00:00Z" },
      { id: "4", metric: "css_mps", value: 1, effective_from: "2026-12-01", created_at: "2026-12-01T00:00:00Z" },
    ];
    render(
      <>
        <WeekOverviewCard model={week} locale="ru" />
        <LoadGuideCard model={guide} />
        <KeyMetricsCard thresholds={thresholds} onDate={today} locale="ru" />
        <PowerProfileCard
          peaks={{
            days: 90,
            windows_sec: [5, 15, 60, 300, 1200, 3600],
            power_watts: [900, 800, 500, 350, 280, 240],
            activities: 2,
            samples: 900,
          }}
          locale="ru"
        />
      </>,
    );

    expect(screen.getByText("248")).toBeVisible();
    expect(screen.getByText("4:10")).toBeVisible();
    expect(screen.getByText("1:40")).toBeVisible();
    expect(screen.getByText(i18n.t("pro.zoneOptimal"))).toBeVisible();
    expect(screen.getAllByText("FTP").length).toBeGreaterThan(0);
    expect(screen.getByText("5с", { selector: "text" })).toBeVisible();
    expect(screen.getByRole("button", { name: /60м · 240/ })).toBeVisible();
    expect(screen.getByText(/Пик 900 Вт/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /5м · 350/ }));
    expect(screen.getByText(/Пик 350 Вт/)).toBeVisible();

    // Week detail changes when another day is selected.
    const weekButtons = screen.getAllByRole("button", { name: /дек/ });
    expect(weekButtons.length).toBeGreaterThan(0);
    fireEvent.click(weekButtons[weekButtons.length - 1]);
  });
});
