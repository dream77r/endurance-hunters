import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { YearReview } from "../components/YearReview";
import * as exporter from "../components/videoRecapExport";
import * as audio from "../components/videoRecapAudio";
import "../i18n";

vi.mock("../components/yearArt", () => ({ drawYear: vi.fn() }));
vi.mock("../components/videoRecapCanvas", () => ({
  preloadRecapPatches: vi.fn(async () => {}),
  renderRecapFrame: vi.fn(() => ({ segIdx: 0 })),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("VideoRecapModal integration", () => {
  it("opens from YearReview, updates duration, switches audio without double-starting, and shows device connect guide", async () => {
    const rows = [
      { sport: "run", day: "2026-01-05", seconds: 3000, meters: 10000, share: true },
      { sport: "bike", day: "2026-01-12", seconds: 5400, meters: 55000, share: true },
      { sport: "swim", day: "2026-01-19", seconds: 2100, meters: 1900, share: false },
    ];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(rows)));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);

    const startSpy = vi.fn();
    const stopSpy = vi.fn();
    class FakeAudioContext {
      state = "running";
      currentTime = 0;
      destination = {};
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createBufferSource = () => ({
        buffer: null,
        loop: false,
        connect: vi.fn(),
        start: startSpy,
        stop: stopSpy,
      });
    }
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.spyOn(audio, "renderSoundtrackBuffer").mockResolvedValue({ duration: 12 } as AudioBuffer);

    render(<YearReview />);
    fireEvent.click(screen.getByText("Итоги года и личные награды"));

    const openBtn = await screen.findByRole("button", { name: "Создать видеоролик" });
    fireEvent.click(openBtn);

    const dialog = await screen.findByRole("dialog", { name: "Конструктор видеоитогов" }, { timeout: 5000 });
    const studio = within(dialog);

    // Duration summary is visible and changes when switching to Fast Reels preset or Slow 1.7x pace
    const initialDur = studio.getByText(/сцен · ~/).textContent;
    fireEvent.click(studio.getByRole("button", { name: /Reels/ }));
    const fastDur = studio.getByText(/сцен · ~/).textContent;
    expect(fastDur).not.toBe(initialDur);

    const slowBtn = studio.getByRole("button", { name: "Медленный 1.7×" });
    fireEvent.click(slowBtn);
    expect(slowBtn.getAttribute("aria-pressed")).toBe("true");
    const slowDur = studio.getByText(/сцен · ~/).textContent;
    expect(slowDur).not.toBe(fastDur);

    // Selecting an audio track starts audio ONCE (no double-start) and pausing stops it
    const sprintBtn = studio.getByRole("button", { name: "Спринт · 136 BPM" });
    fireEvent.click(sprintBtn);
    await waitFor(() => expect(startSpy).toHaveBeenCalledTimes(1));
    fireEvent.click(studio.getByRole("button", { name: "Пауза" }));
    expect(stopSpy).toHaveBeenCalledTimes(1);

    const silentBtn = studio.getByRole("button", { name: "Без звука" });
    fireEvent.click(silentBtn);
    expect(silentBtn.getAttribute("aria-pressed")).toBe("true");

    // Privacy toggle is present because one workout has share: false
    const privacyCheckbox = studio.getByLabelText("Исключить приватные тренировки (для публикации)");
    expect(privacyCheckbox).toBeVisible();
    fireEvent.click(privacyCheckbox);
    expect(studio.getByText(/В ролике 2 открытых тренировок/)).toBeVisible();

    // Device & Intervals.icu onboarding guide is shown with real links
    expect(studio.getByText("Как быстро подтянуть тренировки со своих часов")).toBeVisible();
    const intervalsExt = studio.getByRole("link", { name: "intervals.icu" });
    expect(intervalsExt.getAttribute("href")).toBe("https://intervals.icu");
    expect(studio.getByRole("link", { name: /Подключить Garmin/ }).getAttribute("href")).toBe("/settings#garmin");
    expect(studio.getByRole("link", { name: /Подключить Intervals\.icu/ }).getAttribute("href")).toBe("/settings#intervals");
    expect(studio.getByRole("link", { name: "Импорт файлов" }).getAttribute("href")).toBe("/settings#device-files");
  });

  it("invalidates a previously exported private video when privacy mode is toggled so private data cannot be shared", async () => {
    const rows = [
      { sport: "run", day: "2026-01-05", seconds: 3000, meters: 10000, share: true },
      { sport: "run", day: "2026-01-12", seconds: 6000, meters: 21100, share: false },
    ];
    const shareSpy = vi.fn();
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(rows)));
    vi.stubGlobal("navigator", { canShare: () => true, share: shareSpy });
    vi.stubGlobal("URL", class extends URL {
      static createObjectURL = () => "blob:recap-video";
      static revokeObjectURL = vi.fn();
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
    vi.spyOn(exporter, "exportRecapVideo").mockResolvedValue({
      blob: new Blob(["mp4-private"], { type: "video/mp4" }),
      ext: "mp4",
      mime: "video/mp4",
      width: 720,
      height: 1280,
      engine: "WebCodecs H.264",
      hasAudio: false,
      audioSkipped: false,
      renderSec: 1.2,
    });

    render(<YearReview />);
    fireEvent.click(screen.getByText("Итоги года и личные награды"));
    fireEvent.click(await screen.findByRole("button", { name: "Создать видеоролик" }));

    const dialog = await screen.findByRole("dialog", { name: "Конструктор видеоитогов" }, { timeout: 5000 });
    const studio = within(dialog);

    // Export while private workout is included -> Download shown, Share hidden
    fireEvent.click(studio.getByRole("button", { name: /Собрать видео/ }));
    expect(await studio.findByText(/MP4 готов за/)).toBeVisible();
    expect(studio.queryByRole("button", { name: "Поделиться" })).toBeNull();

    // Turning on privacy mode MUST invalidate the old private export immediately (never expose Share for it!)
    fireEvent.click(studio.getByLabelText("Исключить приватные тренировки (для публикации)"));
    await waitFor(() => expect(studio.queryByText(/MP4 готов за/)).toBeNull());
    expect(studio.queryByRole("button", { name: "Поделиться" })).toBeNull();
    expect(shareSpy).not.toHaveBeenCalled();
  });

  it("preserves sought timeline position across rAF ticks when playing silently", async () => {
    const rows = [
      { sport: "run", day: "2026-01-05", seconds: 3000, meters: 10000, share: true },
      { sport: "bike", day: "2026-01-12", seconds: 5400, meters: 55000, share: true },
    ];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json(rows)));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);

    let lastRafCb: FrameRequestCallback | null = null;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => {
      lastRafCb = cb;
      return 1;
    });

    render(<YearReview />);
    fireEvent.click(screen.getByText("Итоги года и личные награды"));
    fireEvent.click(await screen.findByRole("button", { name: "Создать видеоролик" }));
    const dialog = await screen.findByRole("dialog", { name: "Конструктор видеоитогов" }, { timeout: 5000 });
    const studio = within(dialog);

    // Click the 3rd segment on the timeline (Living wheel, around ~5.4s)
    const segButtons = within(studio.getByRole("group", { name: "Таймлайн сцен ролика" })).getAllByRole("button");
    fireEvent.click(segButtons[2]);

    // Trigger next animation frame shortly after seeking — time must stay >= 5.0s, NOT jump back to 0.0s!
    if (lastRafCb) (lastRafCb as FrameRequestCallback)(performance.now() + 16);
    await waitFor(() => {
      const timeText = studio.getByText(/\/ \d+\.\d+ с/).textContent ?? "";
      const currentSec = parseFloat(timeText);
      expect(currentSec).toBeGreaterThanOrEqual(5);
    });
  });

  it("shows the device & Intervals.icu guide immediately when the diary has no workouts yet", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json([])));
    render(<YearReview />);
    fireEvent.click(screen.getByText("Итоги года и личные награды"));

    expect(await screen.findByText("Как быстро подтянуть тренировки со своих часов")).toBeVisible();
    expect(screen.getByRole("link", { name: "intervals.icu" })).toBeVisible();
  });
});
