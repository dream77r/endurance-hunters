import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ErrorBoundary } from "../components/ErrorBoundary";
import i18n from "../i18n";
import { AiCoachPage } from "../pages/AiCoachPage";
import { saveSessionToken } from "../authSession";

function Boom(): never {
  throw new Error("boom");
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("ErrorBoundary", () => {
  it("shows fallback alert when child throws and recovers on resetKey change", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender } = render(
      <ErrorBoundary resetKey="clubs">
        <Boom />
      </ErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeVisible();
    expect(screen.getByText(i18n.t("errors.boundaryTitle"))).toBeVisible();

    rerender(
      <ErrorBoundary resetKey="today">
        <p>Recovered</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText("Recovered")).toBeVisible();
  });
});

describe("AiCoachPage demo mode", () => {
  it("explains that AI coach is disabled in demo mode instead of asking for API key", () => {
    saveSessionToken("demo-token", "demo-user", true);
    render(<AiCoachPage hasSession />);

    expect(screen.getByText(i18n.t("aiChat.demoNoticeTitle"))).toBeVisible();
    expect(screen.getByText(i18n.t("aiChat.demoNoticeBody"))).toBeVisible();
  });
});
