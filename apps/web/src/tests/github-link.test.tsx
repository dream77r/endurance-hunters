import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatStarCount, GITHUB_URL, GitHubLink } from "../components/GitHubLink";
import i18n from "../i18n";

beforeEach(async () => {
  await i18n.changeLanguage("ru");
  sessionStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe("GitHubLink", () => {
  it("formats star counts compactly", () => {
    expect(formatStarCount(0)).toBe("0");
    expect(formatStarCount(42)).toBe("42");
    expect(formatStarCount(1000)).toBe("1k");
    expect(formatStarCount(1250)).toBe("1.3k");
    expect(formatStarCount(20600)).toBe("21k");
  });

  it("renders a link to the GitHub repository with fallback label", () => {
    render(<GitHubLink />);
    const link = screen.getByRole("link", { name: i18n.t("github.aria") });
    expect(link).toHaveAttribute("href", GITHUB_URL);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveTextContent("GitHub");
  });

  it("shows live star count when GitHub API responds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ stargazers_count: 1480 })),
    );
    render(<GitHubLink fetchStars />);
    await waitFor(() => expect(screen.getByText("1.5k")).toBeVisible());
    expect(screen.getByRole("link", { name: /1480/ })).toHaveAttribute("href", GITHUB_URL);
  });

  it("falls back calmly when the repository is private or unreachable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 404 })),
    );
    render(<GitHubLink fetchStars />);
    expect(await screen.findByText("GitHub")).toBeVisible();
  });
});

it("shares one anonymous GitHub request across header and menu, then reuses the count", async () => {
  const fetch = vi.fn(async () => Response.json({ stargazers_count: 0 }));
  vi.stubGlobal("fetch", fetch);
  const view = render(<><GitHubLink fetchStars /><GitHubLink fetchStars /></>);
  await waitFor(() => expect(screen.getAllByText("0")).toHaveLength(2));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/api.github.com\//),
    expect.objectContaining({ credentials: "omit", referrerPolicy: "no-referrer" }));
  view.unmount();
  render(<GitHubLink fetchStars />);
  expect(screen.getByText("0")).toBeVisible();
  expect(fetch).toHaveBeenCalledTimes(1);
});
