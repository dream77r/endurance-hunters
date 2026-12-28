import { fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import i18n from "../i18n";
import { cardText } from "../tools/summary/card";
import { SummaryPage } from "../pages/SummaryPage";
import { emptyRows, sampleRows, summarize } from "../tools/summary/model";

it("separates missing data from zero and totals only complete metrics", () => {
  const rows = emptyRows();
  expect(summarize(rows, "week")).toBeNull();
  rows.run = { km: "12,5", target: "25", time: "1:03:00" };
  rows.swim = { km: "1.5", target: "", time: "" };
  expect(summarize(rows, "week")).toMatchObject({ km: 14, target: null, time: null });
  expect(summarize(rows, "plan")).toBeNull();
  rows.swim = { km: "0", target: "3", time: "" };
  expect(summarize(rows, "plan")).toMatchObject({ km: 12.5, target: 28 });
  rows.swim.km = "";
  expect(summarize(rows, "plan")).toMatchObject({ km: null, target: 28 });
  rows.run.time = "1:66:00";
  expect(summarize(rows, "week")).toBeNull();
  rows.run.time = "0:03:00";
  rows.run.km = "-42";
  expect(summarize(rows, "record")).toBeNull();
});

it("renders all six card modes in both locales without a browser", async () => {
  for (const language of ["ru", "en"]) {
    await i18n.changeLanguage(language);
    const html = renderToStaticMarkup(<SummaryPage />);
    expect(html).not.toContain("summaryCard.");
    expect(html.match(/<option/g)).toHaveLength(6);
    expect(html).not.toContain("type=\"file\"");
  }
});

it("only exports on request and clears the preview when input becomes invalid", async () => {
  const context = {
    save: vi.fn(), restore: vi.fn(), translate: vi.fn(), scale: vi.fn(),
    fillRect: vi.fn(), fillText: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(),
    lineTo: vi.fn(), bezierCurveTo: vi.fn(), closePath: vi.fn(), arc: vi.fn(),
    fill: vi.fn(), stroke: vi.fn(), measureText: () => ({ width: 100 }),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const png = vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AA");
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const fetch = vi.spyOn(globalThis, "fetch");
  try {
    render(<SummaryPage />);
    const download = screen.getByText(i18n.t("summaryCard.download"));
    expect(download).toBeDisabled();
    fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "21,1" } });
    expect(await screen.findByRole("img")).toBeVisible();
    expect(png).not.toHaveBeenCalled();
    fireEvent.click(download);
    expect(png).toHaveBeenCalledWith("image/png");
    expect(click).toHaveBeenCalledOnce();
    expect(context.fillText.mock.calls.flat()).toContain("endurance-hunters.ru/tools");
    fireEvent.change(screen.getAllByRole("textbox")[0], { target: { value: "abc" } });
    expect(screen.queryByRole("img")).toBeNull();
    expect(download).toBeDisabled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

it("requires both goals per race leg and totals only the selected legs in event order", () => {
  const rows = sampleRows("race");
  const result = summarize(rows, "race");
  expect(result?.items.map(row => row.sport)).toEqual(["swim", "bike", "run"]);
  expect(result).toMatchObject({ km: 51.5, time: 9600 });
  rows.swim.time = "";
  expect(summarize(rows, "race")).toBeNull();
  rows.swim.km = "";
  expect(summarize(rows, "race")).toMatchObject({ km: 50, time: 7800 });
});

it("keeps race day, seconds and hours visible and rejects signed metrics", () => {
  const rows = sampleRows("race");
  rows.swim.time = "0:03:09";
  const card = cardText(summarize(rows, "race")!, "race", "2027-09-13", "ru", key => key, true);
  expect(card.date).toBe("2027-09-13");
  expect(card.lines[0].detail).toBe("0:03:09");
  expect(card.description).toContain("raceTotal");
  expect(card.description).toContain("2:13:09");
  for (const value of ["+1", "-1", "1e2"]) {
    rows.run.km = value;
    expect(summarize(rows, "race")).toBeNull();
  }
});
