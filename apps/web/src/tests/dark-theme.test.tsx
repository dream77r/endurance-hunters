import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GuestWelcome } from "../components/GuestWelcome";
import { PublicLayout } from "../components/PublicLayout";
import i18n from "../i18n";

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const SOURCES = Object.entries(
  import.meta.glob("../**/*.tsx", { query: "?raw", import: "default", eager: true }) as Record<string, string>,
).filter(([path]) => !path.includes(".test."));

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  document.documentElement.dataset.theme = "dark";
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).endsWith("/public/status")) return jsonResponse({ demo_enabled: true });
    return jsonResponse({});
  }));
});

afterEach(() => {
  delete document.documentElement.dataset.theme;
  vi.unstubAllGlobals();
});

describe("dark theme surfaces", () => {
  it("renders guest panels and the sign-in form with theme tokens instead of white", async () => {
    const { container } = render(<GuestWelcome />);
    const demo = await screen.findByRole("button", { name: i18n.t("guest.tryDemo") });
    const hero = demo.closest("section");
    expect(hero).toHaveClass("bg-[var(--eh-bg)]");
    expect(container.querySelectorAll(".bg-white")).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: i18n.t("today.signIn") }));
    const form = container.querySelector("form");
    expect(form).toHaveClass("bg-[var(--eh-bg)]");
    expect(form?.className).not.toMatch(/\bbg-white\b/);
  });

  it("uses the themed page background on public layouts", () => {
    const { container } = render(<PublicLayout><p>ok</p></PublicLayout>);
    const page = container.firstElementChild;
    expect(page).toHaveClass("bg-[var(--eh-page)]");
    expect(page?.className).not.toMatch(/\bbg-white\b/);
  });

  it("keeps light-only palette utilities and literal colors out of TSX surfaces", () => {
    const forbidden: Array<[string, RegExp]> = [
      ["bg-white", /\bbg-white(?:\/\d+)?\b/],
      ["stone/amber palette", /\b(?:bg|text|border|ring|divide|decoration)-(?:stone|amber)-\d{2,3}\b/],
      ["literal color utility", /\b(?:bg|text|border|ring|divide|decoration|shadow|outline)-\[[^\]]*(?:#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\()/],
      ["literal SVG paint", /\b(?:fill|stroke)="(?:#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\()/],
      ["white text on ink fill", /\bbg-\[var\(--eh-ink\)\][^"`']*\btext-white\b/],
    ];
    const offenders: string[] = [];
    for (const [path, source] of SOURCES) {
      for (const [name, pattern] of forbidden) {
        if (pattern.test(source)) offenders.push(`${path}: ${name}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
