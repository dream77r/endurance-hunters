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
