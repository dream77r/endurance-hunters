import { fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import i18n from "../i18n";
import { ToolsPage } from "../pages/ToolsPage";

it("renders examples without JS and recalculates locally in both languages", async () => {
  const fetch = vi.spyOn(globalThis, "fetch");
  try {
    for (const language of ["ru", "en"]) {
      await i18n.changeLanguage(language);
      const html = renderToStaticMarkup(<ToolsPage />);
      expect(html).not.toContain("tools.");
      expect(html).toContain("2:45:00");
      const view = render(<ToolsPage />);
      fireEvent.change(screen.getByLabelText(i18n.t("tools.weight")), { target: { value: "60,0" } });
      expect(screen.getByText(language === "ru" ? /4,00 Вт\/кг/ : /4.00 W\/kg/)).toBeVisible();
      fireEvent.change(screen.getByLabelText(i18n.t("tools.distance")), { target: { value: "10000000" } });
      expect(screen.getByText(i18n.t("tools.runError"))).toBeVisible();
      view.unmount();
    }
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

it("keeps the conversion local, cleans up downloads and checks size before reading", async () => {
  const revoke = vi.fn();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:route";
    static revokeObjectURL = revoke;
  });
  try {
    render(<ToolsPage />);
    const input = screen.getByLabelText(i18n.t("tools.choose"));
    const text = vi.fn(async () => "<TrainingCenterDatabase><Track><Trackpoint><Position><LatitudeDegrees>10</LatitudeDegrees><LongitudeDegrees>20</LongitudeDegrees></Position></Trackpoint></Track></TrainingCenterDatabase>");
    fireEvent.change(input, { target: { files: [{ size: 200, text }] } });
    expect(await screen.findByText(i18n.t("tools.download"))).toHaveAttribute("href", "blob:route");
    fireEvent.change(input, { target: { files: [{ size: 5_000_001, text }] } });
    expect(screen.getByRole("alert")).toBeVisible();
    expect(text).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith("blob:route");
    expect(screen.queryByText(i18n.t("tools.download"))).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
