import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import "../i18n";
import i18n from "../i18n";
import type { Activity } from "../api";
import { ShareCardModal } from "../components/ShareCardModal";
import {
  computeSecondaryRate,
  DEFAULT_SHARE_FIELDS,
  drawShareCard,
  formatShareDistanceKm,
  formatShareDuration,
  type ShareCardLabels,
} from "../components/shareCardCanvas";

const LABELS: ShareCardLabels = {
  brand: "Endurance Hunters",
  sportLabel: "Велосипед",
  duration: "Время",
  pace: "Темп",
  speed: "Скорость",
  rpe: "Нагрузка",
  unitKm: "км",
  unitKmh: "км/ч",
  unitMinKm: "мин/км",
  unitMin100m: "/100м",
};

const SAMPLE: Activity = {
  id: "act-1",
  owner_id: "user-1",
  sport: "ride",
  name: "Утренняя база",
  start_at: "2026-12-20T07:30:00Z",
  duration_sec: 5052,
  distance_m: 42800,
  tags: [],
  rpe: 6,
  interval_rpe: null,
  auto_share_blocked: false,
  auto_share_reason: null,
  has_relative_stream: false,
  merged_into_id: null,
  merged_activity_ids: [],
  created_at: "2026-12-20T09:00:00Z",
};

describe("shareCardCanvas helpers", () => {
  it.each(["journal", "photo"] as const)("uses the bundled font without squeezing labels in %s", theme => {
    const lines: { text: string; font: string; width?: number }[] = [];
    const ctx = new Proxy({
      font: "",
      measureText: (text: string) => ({ width: text.length * 16 }),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      fillText(text: string, _x: number, _y: number, width?: number) {
        lines.push({ text, font: this.font, width });
      },
    }, { get: (target, key) => Reflect.get(target, key) ?? vi.fn() });
    const canvas = { getContext: () => ctx } as unknown as HTMLCanvasElement;
    drawShareCard(canvas, {
      activity: SAMPLE, theme, format: "post", fields: DEFAULT_SHARE_FIELDS, labels: LABELS,
      photo: null, dateLabel: "20 дек", title: "Tempo", numberScale: 1.3,
      metrics: { averagePower: { label: "Средняя мощность", value: "180", unit: "Вт" } },
    });
    expect(lines.some(line => line.text === "Endurance Hunters")).toBe(true);
    expect(lines.some(line => line.text === "Средняя мощность")).toBe(true);
    expect(lines.every(line => line.font.includes("JetBrains Mono") && line.width == null)).toBe(true);
  });

  it("formats duration and distance without inventing zeros", () => {
    expect(formatShareDuration(5052)).toBe("1:24:12");
    expect(formatShareDuration(185)).toBe("3:05");
    expect(formatShareDistanceKm(42800)).toBe("42.8");
    expect(formatShareDistanceKm(5234)).toBe("5.23");
    expect(formatShareDistanceKm(112400)).toBe("112");
  });

  it("computes cycling speed, running pace, and swimming pace", () => {
    expect(computeSecondaryRate("ride", 42800, 5052, LABELS)).toEqual({
      label: "Скорость",
      value: "30.5 км/ч",
    });
    expect(computeSecondaryRate("run", 10000, 3000, LABELS)).toEqual({
      label: "Темп",
      value: "5:00 мин/км",
    });
    expect(computeSecondaryRate("swim", 1000, 1200, LABELS)).toEqual({
      label: "Темп",
      value: "2:00 /100м",
    });
    expect(computeSecondaryRate("ride", null, 3600, LABELS)).toBeNull();
    expect(computeSecondaryRate("run", 5000, null, LABELS)).toBeNull();
    expect(computeSecondaryRate("nordic_ski", 10000, 1800, LABELS)).toEqual({
      label: "Скорость",
      value: "20.0 км/ч",
    });
  });
});

describe("ShareCardModal", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  });

  it("scales the figures and shares only the optional project URL", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { canShare: () => true, share });
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb => cb(new Blob()));
    try {
      render(<ShareCardModal activities={[SAMPLE]} onClose={vi.fn()} />);
      const slider = screen.getByRole("slider", { name: "Размер цифр" });
      fireEvent.change(slider, { target: { value: "125" } });
      expect(slider).toHaveValue("125");
      const two = screen.getByRole("button", { name: "2 колонки" });
      fireEvent.click(two);
      expect(two).toHaveAttribute("aria-pressed", "true");
      const link = screen.getByRole("checkbox", { name: /endurance-hunters.org/ });
      const send = screen.getByRole("button", { name: "Поделиться" });
      fireEvent.click(send);
      await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
      expect(share.mock.calls[0][0].url).toBe("https://endurance-hunters.org/");
      fireEvent.click(link);
      fireEvent.click(send);
      await waitFor(() => expect(share).toHaveBeenCalledTimes(2));
      expect(share.mock.calls[1][0]).not.toHaveProperty("url");
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  it("uses the localized name for winter and other sport cards", () => {
    const onClose = vi.fn();
    render(
      <ShareCardModal
        activities={[{ ...SAMPLE, name: null, sport: "nordic_ski" }]}
        onClose={onClose}
      />,
    );
    expect(screen.getByDisplayValue("Лыжные гонки")).toBeInTheDocument();
  });

  it("renders controls for style, format, photo upload, and closes cleanly", () => {
    const onClose = vi.fn();
    render(<ShareCardModal activities={[SAMPLE]} onClose={onClose} />);

    expect(screen.getByRole("dialog", { name: "Карточка тренировки" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Журнал" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Кадр" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stories 9:16" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Пост 4:5" })).toBeInTheDocument();
    expect(screen.getByText("Добавить фото")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Поделиться" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Скачать PNG" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Кадр" }));
    fireEvent.click(screen.getByRole("button", { name: "Пост 4:5" }));
    expect(screen.getByText("Главная цифра")).toBeInTheDocument();
    expect(screen.getByText("Что показывать")).toBeInTheDocument();
    const rpeButtons = screen.getAllByRole("button", { name: "Усилие RPE" });
    expect(rpeButtons.length).toBe(2);
    // Toggle off RPE in "Что показывать"
    expect(rpeButtons[1]).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(rpeButtons[1]);
    expect(screen.getAllByRole("button", { name: "Усилие RPE" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

it("offers measured power and stress but keeps morning readiness private by default", async () => {
  await i18n.changeLanguage("ru");
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async url =>
    Response.json(String(url).includes("performance")
      ? { average_power_watts: 180, np_watts: 200, intensity_factor: 0.8, score: 75, training_load: 144 }
      : { date: "2026-12-20", metrics: {
        sleep_duration_minutes: { value: 409 }, hrv_rmssd_ms: { value: 54.2 },
        resting_heart_rate_bpm: { value: 48 }, body_battery_at_wake: { value: 85 },
        sleep_score: { value: 81 },
      } }));
  try {
    const { rerender } = render(<ShareCardModal activities={[SAMPLE]} onClose={vi.fn()} />);
    for (const label of ["Средняя мощность", "Нормализованная мощность", "NP в % от FTP", "Нагрузка TSS", "Нагрузка Garmin"]) {
      const [hero, field] = await screen.findAllByRole("button", { name: label });
      fireEvent.click(hero);
      expect(hero).toHaveAttribute("aria-pressed", "true");
      expect(field).toHaveAttribute("aria-pressed", "true");
    }
    for (const name of ["Сон 6 ч 49 мин", "HRV 54 мс", "Пульс покоя 48 уд/мин", "Body Battery 85/100", "Оценка сна 81/100"]) {
      const field = await screen.findByRole("button", { name });
      expect(field).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(field);
      expect(field).toHaveAttribute("aria-pressed", "true");
    }
    rerender(<ShareCardModal activities={[{ ...SAMPLE, id: "undated", start_at: null }]} onClose={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /HRV/ })).toBeNull();
  } finally {
    fetchMock.mockRestore();
  }
});
