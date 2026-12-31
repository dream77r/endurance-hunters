import { describe, expect, it, vi } from "vitest";
import type { Fact } from "../year";
import {
  DEFAULT_METRIC_TOGGLES,
  DEFAULT_SCENES,
  applyVideoPreset,
  availablePeriods,
  buildPeriodRecap,
  buildVideoTimeline,
  computeSceneDuration,
  resolveServiceDomain,
} from "../videoRecapModel";
import { renderRecapFrame, sanitizeSignature, type VideoCanvasStrings } from "../components/videoRecapCanvas";

const SAMPLE_HISTORY: Fact[] = [
  { day: "2025-12-20", sport: "run", seconds: 2400, meters: 20000, share: true },
  { day: "2026-01-05", sport: "run", seconds: 3000, meters: 10000, share: true },
  { day: "2026-01-12", sport: "bike", seconds: 5400, meters: 52000, share: true },
  { day: "2026-01-19", sport: "swim", seconds: 2100, meters: 1900, share: true },
  { day: "2026-01-26", sport: "run", seconds: 7200, meters: 21100, share: false },
  { day: "2026-02-02", sport: "run", seconds: null, meters: null, share: true },
];

function makeMockCtx() {
  const drawnTexts: { text: string; direction: string }[] = [];
  const fakeGrad = { addColorStop: vi.fn() };
  const ctx = {
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    beginPath: vi.fn(),
    closePath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    arcTo: vi.fn(),
    arc: vi.fn(),
    bezierCurveTo: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    clip: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    measureText: (txt: string) => ({ width: txt.length * 14 }),
    fillText(this: { direction: string }, txt: string) {
      drawnTexts.push({ text: txt, direction: this.direction });
    },
    createLinearGradient: () => fakeGrad,
    createRadialGradient: () => fakeGrad,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "butt",
    lineJoin: "miter",
    globalAlpha: 1,
    font: "",
    textAlign: "center",
    direction: "inherit",
  } as unknown as CanvasRenderingContext2D;
  return { ctx, drawnTexts };
}

function makeStrings(serviceDomain = "endurance-hunters.org"): VideoCanvasStrings {
  return {
    introBadge: "YEAR IN REVIEW",
    introHeadline: "2026",
    introSubtitle: "Year in motion",
    archetype: "Run · Bike",
    metricsTitle: "KEY NUMBERS",
    metricsSub: "Your volume",
    sessionsLabel: "WORKOUTS",
    distanceLabel: "DISTANCE",
    hoursLabel: "IN MOTION",
    sportsTitle: "SPORTS",
    unitKm: "km",
    unitHours: "h",
    ringTitle: "YEAR WHEEL",
    ringSub: "Each ray",
    activeDaysLabel: "ACTIVE DAYS",
    peakLine: "Peak: Jan",
    regularityLine: "Consistency",
    peaksTitle: "SUMMITS",
    peaksSub: "Height",
    peakBadge: "Peak: 4",
    bucketLabels: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    streakTitle: "STREAK",
    streakUnit: "WEEKS",
    streakSessionsLabel: "WORKOUTS",
    streakHoursLabel: "HOURS",
    streakEmpty: "Empty",
    medalsTitle: "AWARDS",
    medalsSub: "Selected",
    medalTitleOf: m => m.id,
    medalSubOf: () => "Detail",
    compareTitle: "SCALE",
    compareSub: "Easy",
    compareCardOf: () => ({ badge: "42K", big: "2 marathons", detail: "85 km" }),
    outroSubtitle: "Next season",
    outroCta: "Make yours",
    sportLabel: s => s,
    partialNote: "Partial",
    emptySceneHint: "No scenes",
    serviceDomain,
  };
}

describe("videoRecapModel", () => {
  it("lists both yearly and monthly periods newest first", () => {
    const periods = availablePeriods(SAMPLE_HISTORY);
    expect(periods.slice(0, 2).map(p => p.id)).toEqual(["2026", "2025"]);
    expect(periods.filter(p => p.kind === "month").map(p => p.id)).toEqual(["2026-02", "2026-01", "2025-12"]);
  });

  it("keeps missing metrics as null instead of fabricating zeros", () => {
    const period = { id: "2026-02", kind: "month" as const, year: 2026, month: 2, count: 1 };
    const recap = buildPeriodRecap(SAMPLE_HISTORY, period, false);
    expect(recap.count).toBe(1);
    expect(recap.meters).toBeNull();
    expect(recap.seconds).toBeNull();
    expect(recap.partial).toBe(true);
    expect(recap.comparisons.map(c => c.id)).toEqual(["activeShare"]);
  });

  it("excludes private workouts when safeOnly is enabled and handles all-private periods cleanly", () => {
    const period = { id: "2026", kind: "year" as const, year: 2026, count: 5 };
    const full = buildPeriodRecap(SAMPLE_HISTORY, period, false);
    const safe = buildPeriodRecap(SAMPLE_HISTORY, period, true);
    expect(full.hasPrivate).toBe(true);
    expect(full.count).toBe(5);
    expect(safe.count).toBe(4);
    expect(safe.publicCount).toBe(4);
    expect(full.meters).toBe(85000);
    expect(safe.meters).toBe(63900);
    expect(full.streak?.weeks).toBe(5);

    const privateOnlyPeriod = buildPeriodRecap(
      [
        { day: "2025-05-01", sport: "run", seconds: 3600, meters: 12000, share: true },
        { day: "2026-03-10", sport: "run", seconds: 3000, meters: 10000, share: false },
      ],
      { id: "2026", kind: "year", year: 2026, count: 1 },
      true,
    );
    expect(privateOnlyPeriod.count).toBe(0);
    expect(privateOnlyPeriod.achievements).toEqual([]);
    expect(privateOnlyPeriod.comparisons).toEqual([]);
    expect(privateOnlyPeriod.streak).toBeNull();

    const tl = buildVideoTimeline(DEFAULT_SCENES, 1, 0, 0, {
      data: privateOnlyPeriod,
      metricToggles: DEFAULT_METRIC_TOGGLES,
    });
    expect(tl.segments).toEqual([]);
    expect(tl.total).toBe(0);
  });

  it("does not mislabel a shorter workout as a personal record when earlier history has a longer one", () => {
    // 2025-12-20 has a 20km public run; 2026-01-05 has only a 10km public run (21.1km is private).
    const safe2026 = buildPeriodRecap(
      SAMPLE_HISTORY,
      { id: "2026", kind: "year", year: 2026, count: 5 },
      true,
    );
    expect(safe2026.achievements.find(a => a.id === "record_run")).toBeUndefined();
    // Bike 52km in 2026 IS genuinely an all-time record.
    expect(safe2026.achievements.find(a => a.id === "record_bike")?.isRecord).toBe(true);
  });

  it("never leaks prior private workout distance via record delta into a public period", () => {
    const history: Fact[] = [
      { day: "2025-12-10", sport: "run", seconds: 2400, meters: 8000, share: false },
      { day: "2026-01-10", sport: "run", seconds: 3000, meters: 10000, share: true },
    ];
    // January 2026 has no private rows, so it is shareable even with safeOnly=false:
    // its record delta must NOT expose the private 8km December run!
    const jan = buildPeriodRecap(
      history,
      { id: "2026-01", kind: "month", year: 2026, month: 1, count: 1 },
      false,
    );
    expect(jan.hasPrivate).toBe(false);
    const runRec = jan.achievements.find(a => a.id === "record_run");
    expect(runRec?.value).toBe(10000);
    expect(runRec?.previousMeters).toBeUndefined();
  });

  it("weights sports by session count when any duration is missing and always sums to 100%", () => {
    const rows: Fact[] = [
      { day: "2026-01-01", sport: "run", seconds: 1800, meters: 5000, share: true },
      { day: "2026-01-02", sport: "run", seconds: null, meters: 5000, share: true },
      { day: "2026-01-03", sport: "bike", seconds: 3600, meters: 30000, share: true },
      { day: "2026-01-04", sport: "swim", seconds: 1200, meters: 1000, share: true },
      { day: "2026-01-05", sport: "rowing", seconds: 1500, meters: 4000, share: true },
    ];
    const recap = buildPeriodRecap(rows, { id: "2026", kind: "year", year: 2026, count: 5 }, true);
    expect(recap.sports.length).toBe(3); // top 2 + grouped "other"
    expect(recap.sports.reduce((acc, s) => acc + s.pct, 0)).toBe(100);
    // Run has 2 of 5 sessions = 40% (not distorted by null duration being treated as 0)
    expect(recap.sports.find(s => s.sport === "run")?.pct).toBe(40);
  });

  it("excludes scenes from timeline when user unchecks all of their items", () => {
    const period = { id: "2026", kind: "year" as const, year: 2026, count: 5 };
    const data = buildPeriodRecap(SAMPLE_HISTORY, period, true);
    const allEnabled = DEFAULT_SCENES.map(s => ({ ...s, enabled: true }));
    const tl = buildVideoTimeline(allEnabled, 1, 0, 0, {
      data,
      metricToggles: { sessions: false, distance: false, hours: false, sports: false },
    });
    const ids = tl.segments.map(s => s.scene.id);
    expect(ids).not.toContain("medals");
    expect(ids).not.toContain("compare");
    expect(ids).not.toContain("metrics");
  });

  it("scales scene duration with selected medals, comparisons, and pace including slow 1.7x", () => {
    const medalsScene = DEFAULT_SCENES.find(s => s.id === "medals")!;
    const d1 = computeSceneDuration(medalsScene, 1, 2, 2);
    const d2 = computeSceneDuration(medalsScene, 1, 5, 2);
    const dFast = computeSceneDuration(medalsScene, 0.75, 5, 2);
    const dSlow = computeSceneDuration(medalsScene, 1.7, 5, 2);
    expect(d2).toBeGreaterThan(d1);
    expect(dFast).toBeLessThan(d2);
    expect(dSlow).toBeGreaterThan(d2);

    const balanced = buildVideoTimeline(DEFAULT_SCENES, 1, 4, 2);
    expect(balanced.status).toBe("ideal");

    const slowTimeline = buildVideoTimeline(DEFAULT_SCENES, 1.7, 4, 2);
    expect(slowTimeline.total).toBeGreaterThan(balanced.total);
    expect(slowTimeline.status).toBe("long");

    const fastPreset = applyVideoPreset(DEFAULT_SCENES, "fast");
    expect(fastPreset.pace).toBe(0.75);
    const fastTimeline = buildVideoTimeline(fastPreset.scenes, fastPreset.pace, 4, 2);
    expect(fastTimeline.total).toBeLessThan(balanced.total);
  });

  it("resolves the Endurance Hunters service domain for .ru and default .org hosts", () => {
    expect(resolveServiceDomain("endurance-hunters.ru")).toBe("endurance-hunters.ru");
    expect(resolveServiceDomain("www.endurance-hunters.ru")).toBe("endurance-hunters.ru");
    expect(resolveServiceDomain("endurance-hunters.org")).toBe("endurance-hunters.org");
    expect(resolveServiceDomain("localhost")).toBe("endurance-hunters.org");
  });

  it("draws the mandatory LTR service domain on every scene and strips BiDi overrides from signature", () => {
    expect(sanitizeSignature("abc\u202Edef")).toBe("abcdef");

    const period = { id: "2026", kind: "year" as const, year: 2026, count: 5 };
    const data = buildPeriodRecap(SAMPLE_HISTORY, period, true);
    const allEnabled = DEFAULT_SCENES.map(s => ({ ...s, enabled: true }));
    const timeline = buildVideoTimeline(allEnabled, 1, data.achievements.length, data.comparisons.length, {
      data,
      metricToggles: DEFAULT_METRIC_TOGGLES,
    });
    const strings = makeStrings("endurance-hunters.org");

    for (const seg of timeline.segments) {
      const { ctx, drawnTexts } = makeMockCtx();
      renderRecapFrame({
        ctx,
        width: 540,
        height: 960,
        time: seg.start + seg.dur * 0.5,
        format: "9x16",
        theme: "sun",
        signature: "@athlete\u202Espoof",
        photo: null,
        data,
        timeline,
        metricToggles: DEFAULT_METRIC_TOGGLES,
        selectedMedals: data.achievements,
        selectedComparisons: data.comparisons,
        strings,
        lang: "en",
      });
      const domainCall = drawnTexts.find(call => call.text === "endurance-hunters.org");
      expect(domainCall, `scene ${seg.scene.id} must draw domain`).toBeDefined();
      expect(domainCall?.direction).toBe("ltr");
      expect(drawnTexts.some(call => call.text.includes("\u202E"))).toBe(false);
    }
  });

  it("does not duplicate active days on outro when both distance and duration are null", () => {
    const onlyCount = buildPeriodRecap(
      [{ day: "2026-02-02", sport: "run", seconds: null, meters: null, share: true }],
      { id: "2026-02", kind: "month", year: 2026, month: 2, count: 1 },
      true,
    );
    const outroOnly = [{ id: "outro" as const, enabled: true, baseDur: 2.0 }];
    const timeline = buildVideoTimeline(outroOnly, 1, 0, 0, {
      data: onlyCount,
      metricToggles: DEFAULT_METRIC_TOGGLES,
    });
    const { ctx, drawnTexts } = makeMockCtx();
    renderRecapFrame({
      ctx,
      width: 540,
      height: 960,
      time: 1.0,
      format: "9x16",
      theme: "sun",
      signature: "",
      photo: null,
      data: onlyCount,
      timeline,
      metricToggles: DEFAULT_METRIC_TOGGLES,
      selectedMedals: [],
      selectedComparisons: [],
      strings: makeStrings(),
      lang: "en",
    });
    const activeDayLabels = drawnTexts.filter(c => c.text === "ACTIVE DAYS");
    expect(activeDayLabels).toHaveLength(1);
    // Uses official BrandMark fill calls (3 bars + 1 salmon dot) and avoids system-ui font on iOS Safari.
    expect(ctx.font).not.toContain("system-ui");
    expect(ctx.font).not.toContain("-apple-system");
  });
});
