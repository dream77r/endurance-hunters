import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { YearReview } from "../components/YearReview";
import { drawYear } from "../components/yearArt";
import "../i18n";

vi.mock("../components/yearArt", () => ({ drawYear: vi.fn() }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("keeps private data out of shareable PNGs and resets the preview on year change", async () => {
  const row = { sport: "run", day: "2024-03-03", seconds: 1800, meters: 5000, share: true };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json([
    { ...row, day: "2023-12-31", share: false }, row, { ...row, day: "2024-06-01", meters: 60000, share: false },
  ])));
  vi.stubGlobal("navigator", { canShare: () => true, share: vi.fn() });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(cb => cb(new Blob(["png"])));
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:year";
    static revokeObjectURL = vi.fn();
  });
  render(<YearReview />);
  fireEvent.click(screen.getByText("Итоги года и личные награды"));
  const download = await screen.findByText("Сохранить для себя");
  expect(screen.queryByRole("button", { name: /Поделиться · Мой год/ })).toBeNull();
  fireEvent.click(download);
  const privateView = within(screen.getByRole("dialog"));
  expect(await privateView.findByText("Скачать PNG")).toBeVisible();
  expect(privateView.queryByRole("button", { name: "Поделиться" })).toBeNull();
  fireEvent.click(privateView.getByRole("button", { name: "Закрыть" }));
  fireEvent.click(screen.getByText("Показать без них"));
  fireEvent.click(screen.getByRole("button", { name: /Поделиться · Мой год/ }));
  const publicView = within(screen.getByRole("dialog"));
  expect(await publicView.findByRole("button", { name: "Поделиться" })).toBeVisible();
  const poster = vi.mocked(drawYear).mock.calls.at(-1)![1];
  expect(poster.months[5]).toBe(0);
  expect(poster.metrics[1][0]).toBe("5");
  fireEvent.click(publicView.getByRole("button", { name: "Закрыть" }));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "2023" } });
  expect(screen.queryByText("Показать без них")).toBeNull();
  expect(screen.getByText("Сохранить для себя")).toBeVisible();
});
