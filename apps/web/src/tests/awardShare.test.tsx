import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CommunityPage } from "../pages/CommunityPage";
import { answer, mockCommunity, profile } from "./communityFixtures";
import { paintPoster } from "../components/awardArt";
import "../i18n";

vi.mock("../components/awardArt", () => ({
  patchUrl: () => "data:image/svg+xml,preview",
  paintPoster: vi.fn(async () => new Blob(["png"], { type: "image/png" })),
}));

function openBoard() {
  const requests = mockCommunity("stats", () => answer({ groups: [], global_enabled: false,
    global_stats: [], awards: ["first_5k"] }));
  render(<CommunityPage hasSession />);
  return requests;
}

beforeEach(() => {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = vi.fn(() => "blob:award");
    static revokeObjectURL = vi.fn();
  });
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.clearAllMocks(); });

it("only offers earned awards, previews privately and downloads the chosen format without Web Share", async () => {
  const requests = openBoard();
  const share = await screen.findByRole("button", { name: "Поделиться · Первые 5 км" });
  expect(screen.getAllByRole("button", { name: /Поделиться/ })).toHaveLength(1);
  expect(paintPoster).not.toHaveBeenCalled();
  fireEvent.click(share);
  const dialog = within(screen.getByRole("dialog"));
  expect(await dialog.findByRole("link", { name: "Скачать PNG" })).toHaveAttribute("download", "endurance-hunters-4x5.png");
  expect(dialog.queryByRole("button", { name: "Поделиться" })).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: /История/ }));
  await waitFor(() => expect(dialog.getByRole("link")).toHaveAttribute("download", "endurance-hunters-9x16.png"));
  expect(JSON.stringify(vi.mocked(paintPoster).mock.calls)).not.toContain(profile.alias);
  expect(requests.map(r => r.path)).toEqual(["status", "groups"]);
  fireEvent.click(dialog.getByRole("button", { name: "Закрыть" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
});

it("sends only the exact PNG on explicit confirmation and treats cancelling as a no-op", async () => {
  const share = vi.fn().mockRejectedValue(new DOMException("Cancel", "AbortError"));
  vi.stubGlobal("navigator", { share, canShare: () => true });
  openBoard();
  fireEvent.click(await screen.findByRole("button", { name: /Поделиться · Первые/ }));
  const dialog = within(screen.getByRole("dialog"));
  const send = await dialog.findByRole("button", { name: "Поделиться" });
  expect(share).not.toHaveBeenCalled();
  fireEvent.click(send);
  expect(share).toHaveBeenCalledWith({ files: [expect.objectContaining({ type: "image/png", size: 3 })] });
  await waitFor(() => expect(send).toBeEnabled());
  expect(dialog.queryByRole("alert")).toBeNull();
});

it("shares only the athlete's confirmed record, without segment name, route, or rivals", async () => {
  mockCommunity("segments", () => answer({ reviewer: false, segments: [{
    id: "leg", name: "Private hill", sport: "running", route: [[0, 1], [0, 2]], distance_m: 750,
    leaderboard: [{ alias: "Other", me: false, elapsed_ms: 120000, category: "men" },
      { alias: "Mia", me: true, elapsed_ms: 123000, category: "women" }], attempts: [],
  }] }));
  render(<CommunityPage hasSession />);
  const button = await screen.findByRole("button", { name: /Поделиться · QOM/ });
  expect(screen.queryByRole("button", { name: /Поделиться · KOM/ })).toBeNull();
  fireEvent.click(button);
  await screen.findByRole("link", { name: "Скачать PNG" });
  const input = JSON.stringify(vi.mocked(paintPoster).mock.calls);
  expect(input).toContain("QOM");
  expect(input).toContain("02:03");
  expect(input).not.toMatch(/Private hill|Mia|Other|route/);
});
