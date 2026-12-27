import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import i18n from "../i18n";
import { AgentsPage, connectionExamples } from "../pages/AgentsPage";

it.each(["ru", "en"])("shows setup without fetching athlete data (%s)", async lang => {
  await i18n.changeLanguage(lang);
  const fetch = vi.spyOn(globalThis, "fetch");
  try {
    const { container } = render(<AgentsPage origin="https://endurance-hunters.ru" />);
    expect(screen.getByRole("heading", { name: i18n.t("agents.heading") })).toBeVisible();
    expect(container.querySelector("#support a")).toHaveAttribute("href", "https://github.com/dream77r/endurance-hunters/issues");
    expect(container.querySelector('a[href$="/privacy"]')).toHaveAttribute("href", lang === "en" ? "/en/privacy" : "/privacy");
    expect(container.textContent).toContain("https://endurance-hunters.org/api/mcp");
    expect(container.textContent).toContain("read:activities");
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    fetch.mockRestore();
  }
});

it("does not send self-hosted users to the public diary", () => {
  for (const origin of ["", "https://example.org"]) {
    const examples = connectionExamples(origin);
    expect(JSON.stringify(examples)).not.toContain("endurance-hunters.org");
    expect(JSON.parse(examples.opencode).mcp.endurance.url).toBe(examples.url);
    expect(examples.codex).toContain(examples.url);
    expect(examples.claudeCode).toContain(examples.url);
    expect(examples.bb).toContain("--home project");
  }
});

it.each(["ru", "en"])("offers local calculator installs without a hosted diary (%s)", async lang => {
  await i18n.changeLanguage(lang);
  const { container } = render(<AgentsPage origin="https://example.org" />);
  expect(container.querySelector('a[href$="/tools"]')).toHaveAttribute("href", lang === "en" ? "/en/tools" : "/tools");
  const section = container.querySelector("#install")!;
  expect(section.querySelector("a")).toHaveAttribute("href", "https://github.com/dream77r/endurance-hunters-tools");
  expect(section.textContent).not.toContain("install.");
  expect(section.textContent).not.toContain("endurance-hunters.org");
  expect(Array.from(section.querySelectorAll("pre"), pre => pre.textContent)).toEqual([
    "npx skills@1.12.2 add dream77r/endurance-hunters --list",
    "npx skills@1.12.2 add dream77r/endurance-hunters -a opencode --skill running-pace watts-per-kg triathlon-splits",
    "codex plugin marketplace add dream77r/endurance-hunters-tools@v0.1.0",
    "codex plugin add endurance-hunters-calculators@endurance-tools",
    "bb plugin install git:https://github.com/dream77r/endurance-hunters-tools.git@v0.1.0",
  ]);
});
