import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "../i18n";
import { CalendarAndNavigatorPage } from "../pages/CalendarAndNavigatorPage";

const navigator = {
  experience: "beginner_lt_1y",
  goal: "endurance",
  recommended: {
    season_structure: "linear",
    intensity_distribution: "polarized_80_20",
    workout_focus: "endurance",
  },
  summary: "Спокойная база и поляризованное распределение.",
  cautions: [],
  availability: {
    season_structure: { linear: true },
    intensity_distribution: { polarized_80_20: true, norwegian_threshold: false },
    workout_focus: { endurance: true },
  },
  science_cards: [],
  collections: [],
};

const catalogue = {
  locale: "ru",
  axes: {
    season_structure: [
      { code: "linear", title: "Линейная", description: "Ровный рост.", caution: null },
    ],
    intensity_distribution: [
      { code: "polarized_80_20", title: "Поляризованная", description: "80/20.", caution: null },
      {
        code: "norwegian_threshold",
        title: "Норвежский двойной порог",
        description: "Два порога в день.",
        caution: "Только для опытных.",
      },
    ],
    workout_focus: [
      { code: "endurance", title: "Выносливость", description: "База.", caution: null },
    ],
  },
  science: [],
  collections: [],
};

const preview = {
  device: "wahoo",
  compatibility: {
    device: "wahoo",
    compatible: true,
    warnings: [
      {
        code: "wahoo_dual_target",
        severity: "warning",
        message:
          "Wahoo не объединяет Pace/Power и HR в одном шаге: цель будет упрощена до одного канала.",
        step: "30m Pace/HR",
      },
    ],
  },
  plan: { duration_sec: 1800, distance_m: null, primary: {}, steps: [] },
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("CalendarAndNavigatorPage workout DSL preview", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    window.localStorage.clear();
    window.localStorage.setItem("eh_access_token", "test-jwt");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it("previews a Wahoo dual-target warning before any export and explains the beginner block", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/v1/plans")) return json({ plans: [] });
      if (url.includes("/api/v1/plans/") && url.endsWith("/workouts")) {
        return json({ workouts: [] });
      }
      if (url.includes("/api/v1/thresholds")) return json({ thresholds: [] });
      if (url.includes("/api/v1/ai/proposals")) return json({ proposals: [] });
      if (url.includes("/api/v1/methodology/navigator")) return json({ ...navigator, availability: {} });
      if (url.includes("/api/v1/methodology/availability")) {
        return json({ experience: "beginner_lt_1y", availability: navigator.availability });
      }
      if (url.includes("/api/v1/methodology")) return json(catalogue);
      if (url.includes("/api/v1/workouts/preview-device")) return json(preview);
      return json({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<CalendarAndNavigatorPage hasSession />);
    fireEvent.click(screen.getByText(i18n.t("planner.planSettings")));

    expect(await screen.findByText(/Недоступно для этого стажа/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Модель часов"), { target: { value: "wahoo" } });
    fireEvent.change(screen.getByLabelText("Workout DSL"), {
      target: { value: "30m Pace 4:30/km + HR 150" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Проверить совместимость" }));

    expect(await screen.findByText("wahoo_dual_target")).toBeInTheDocument();
    expect(screen.getByText(/Wahoo не объединяет/)).toBeInTheDocument();

    const previewCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/api/v1/workouts/preview-device"),
    );
    expect(previewCall).toBeTruthy();
    const body = JSON.parse(String(previewCall?.[1]?.body)) as {
      device: string;
      workout_dsl: string;
    };
    expect(body.device).toBe("wahoo");
    expect(body.workout_dsl).toContain("Pace 4:30/km");
    fireEvent.change(screen.getByLabelText("Модель часов"), { target: { value: "coros" } });
    expect(screen.queryByText("wahoo_dual_target")).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/export"))).toBe(false);
  });

  it("previews the saved workout on the chosen watch and waits for acknowledgement before export", async () => {
    const plan = {
      id: "plan-1",
      name: "Base",
      goal: "endurance",
      experience: "beginner_lt_1y",
      season_structure: "linear",
      intensity_distribution: "polarized_80_20",
      workout_focus: "endurance",
      start_date: "2026-12-01",
      end_date: "2027-02-01",
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:00Z",
    };
    const workout = {
      id: "workout-1",
      plan_id: "plan-1",
      meso_block_id: null,
      scheduled_date: "2026-12-02",
      sport: "running",
      name: "Tempo",
      workout_dsl: "30m Pace 4:30/km + HR 150",
      duration_sec: 1800,
      distance_m: null,
      target_power_watts: null,
      target_pace_sec_km: 270,
      target_hr_bpm: 150,
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/export")) {
        return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
      }
      if (url.endsWith("/api/v1/plans")) return json({ plans: [plan] });
      if (url.includes("/api/v1/plans/") && url.endsWith("/workouts")) {
        return json({ workouts: [workout] });
      }
      if (url.includes("/api/v1/thresholds")) return json({ thresholds: [] });
      if (url.includes("/api/v1/ai/proposals")) return json({ proposals: [] });
      if (url.includes("/api/v1/methodology/navigator")) return json({ ...navigator, availability: {} });
      if (url.includes("/api/v1/methodology/availability")) {
        return json({ experience: "beginner_lt_1y", availability: navigator.availability });
      }
      if (url.includes("/api/v1/methodology")) return json(catalogue);
      if (url.includes("/api/v1/workouts/preview-device")) return json(preview);
      return json({}, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    class StubUrl extends URL {
      static createObjectURL = () => "blob:test";
      static revokeObjectURL = () => undefined;
    }
    vi.stubGlobal("URL", StubUrl);
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(<CalendarAndNavigatorPage hasSession />);
    fireEvent.click(screen.getByText(i18n.t("planner.planSettings")));

    fireEvent.change(screen.getByLabelText("Модель часов"), { target: { value: "wahoo" } });
    fireEvent.click(await screen.findByRole("button", { name: "2026-12-02 · FIT" }));

    expect(await screen.findByText("wahoo_dual_target")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/export"))).toBe(false);

    const previewCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/api/v1/workouts/preview-device"),
    );
    expect(previewCall).toBeTruthy();
    const body = JSON.parse(String(previewCall?.[1]?.body)) as {
      device: string;
      workout_dsl: string;
    };
    expect(body.device).toBe("wahoo");
    expect(body.workout_dsl).toBe("30m Pace 4:30/km + HR 150");
    expect(String(previewCall?.[0])).toContain("locale=ru");

    expect(JSON.parse(String(previewCall?.[1]?.body)).threshold_date).toBe(workout.scheduled_date);
    const confirm = "Экспортировать с подтверждением";
    for (const [label, value] of [["Модель часов", "coros"], ["Формат", "ics"]]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
      expect(screen.queryByRole("button", { name: confirm })).not.toBeInTheDocument();
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/export"))).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: /2026-12-02 ·/ }));
      await screen.findByRole("button", { name: confirm });
    }
    fireEvent.click(screen.getByRole("button", { name: confirm }));

    await screen.findByText(i18n.t("common.saved"));
    expect(download).toHaveBeenCalledTimes(1);
    const exportCall = await vi.waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => String(url).includes("/export"));
      expect(call).toBeTruthy();
      return call;
    });
    expect(String(exportCall?.[0])).toContain("acknowledge_warnings=true");
    expect(String(exportCall?.[0])).toContain("device=coros");
    expect(String(exportCall?.[0])).toContain("format=ics");
  });
});
