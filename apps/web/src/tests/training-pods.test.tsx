import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TrainingPodsPanel } from "../components/TrainingPodsPanel";
import i18n from "../i18n";

const POD = {
  id: "pod-1",
  invite_code: "SPRING27",
  name: "Spring Half Crew",
  goal_label: "Half marathon · 5-6 h/week",
  target_race_date: "2027-04-18",
  timezone: "Europe/Moscow",
  max_members: 4,
  members_count: 2,
  role: "owner",
};

const BOARD = {
  pod: POD,
  date: "2026-12-05",
  members: [
    {
      member_id: "u-1",
      display_name: "Alice R.",
      role: "owner",
      is_self: true,
      today_status: "completed_plan",
      today_planned_count: 1,
      today_completed_count: 1,
      adherence_7d_pct: 85.0,
      week_days: [
        { date: "2026-11-29", status: "rest_day" },
        { date: "2026-11-30", status: "completed_plan" },
        { date: "2026-12-01", status: "completed_plan" },
        { date: "2026-12-02", status: "rest_day" },
        { date: "2026-12-03", status: "missed" },
        { date: "2026-12-04", status: "completed_plan" },
        { date: "2026-12-05", status: "completed_plan" },
      ],
    },
    {
      member_id: "u-2",
      display_name: "Bob T.",
      role: "member",
      is_self: false,
      today_status: "rest_day",
      today_planned_count: 0,
      today_completed_count: 0,
      adherence_7d_pct: null,
      week_days: [
        { date: "2026-11-29", status: "rest_day" },
        { date: "2026-11-30", status: "rest_day" },
        { date: "2026-12-01", status: "rest_day" },
        { date: "2026-12-02", status: "rest_day" },
        { date: "2026-12-03", status: "rest_day" },
        { date: "2026-12-04", status: "rest_day" },
        { date: "2026-12-05", status: "rest_day" },
      ],
    },
  ],
  notes: [
    {
      id: "n-1",
      author_id: "u-1",
      display_name: "Alice R.",
      local_date: "2026-12-05",
      body: "Kept it easy in Z2 today.",
      created_at: "2026-12-05T08:00:00Z",
    },
  ],
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("TrainingPodsPanel", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
    localStorage.setItem("eh_access_token", "token-1");
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("renders calm plan-adherence statuses including rest days and posts a daily note", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.endsWith("/api/v1/pods") && (!init?.method || init.method === "GET")) {
        return jsonResponse([POD]);
      }
      if (url.endsWith("/api/v1/pods/pod-1/board")) {
        return jsonResponse(BOARD);
      }
      if (url.endsWith("/api/v1/pods/pod-1/notes") && init?.method === "POST") {
        return jsonResponse(
          {
            id: "n-2",
            author_id: "u-1",
            display_name: "Alice R.",
            local_date: "2026-12-05",
            body: "Great rest day, Bob!",
            created_at: "2026-12-05T09:00:00Z",
          },
          201,
        );
      }
      return jsonResponse({}, 404);
    });

    render(<TrainingPodsPanel hasSession />);

    await waitFor(() => {
      expect(screen.getByText("Spring Half Crew")).toBeTruthy();
    });
    expect(screen.getByText("Plan done")).toBeTruthy();
    expect(screen.getByText("Rest day")).toBeTruthy();
    expect(screen.getByText("7d plan: 85%")).toBeTruthy();
    expect(screen.getByText("Kept it easy in Z2 today.")).toBeTruthy();

    fireEvent.change(
      screen.getByPlaceholderText("Short check-in or encouragement for your crew (up to 280 chars)"),
      { target: { value: "Great rest day, Bob!" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(screen.getByText("Great rest day, Bob!")).toBeTruthy();
    });
    expect(fetchMock).toHaveBeenCalled();
  });
});
