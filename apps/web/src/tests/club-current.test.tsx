import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import "../i18n";
import { SocialClubsPage } from "../pages/SocialClubsPage";

afterEach(() => { vi.unstubAllGlobals(); history.replaceState(null, "", "/"); });

it("opens an active club event and keeps GPS settings collapsed below the feed", async () => {
  const hill = { id: "hill", name: "Зимний подъём", mode: "mono_sport_elevation", slug: "hill", target_value: 100 };
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/current-challenges")) return Response.json([hill]);
    if (path.endsWith("/challenges/hill")) return Response.json({
      challenge: hill, participant_count: 1, leaderboard: [], entry: { progress_value: 12, target_value: 100 },
    });
    if (path.includes("/activities?")) return Response.json({ items: [] });
    if (path.endsWith("/achievements")) return Response.json({ catalog: [], earned: [] });
    return Response.json([]);
  }));
  render(<SocialClubsPage hasSession />);
  expect(await screen.findByText(/12.*100/)).toBeVisible();
  expect(screen.getByRole("link", { name: /Общие клубы/ })).toHaveAttribute("href", "/community?view=clubs");
  expect(screen.getByRole("link", { name: /Сегменты и рекорды/ })).toHaveAttribute("href", "/community?view=segments");
  expect(vi.mocked(fetch).mock.calls.some(([path]) => String(path).includes("/community/"))).toBe(false);
  const summary = screen.getByText("Приватные GPS-зоны").closest("details");
  expect(summary).toBeTruthy();
  expect(summary).not.toHaveAttribute("open");
});

it("shows the club discussion on request and changes a reaction once", async () => {
  let reacted = false;
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    if (path.endsWith("/social/cards")) return Response.json([
      { id: "card", activity_id: "ride", caption: "Первая гонка", clipped_track: [], sport: "bike" },
    ]);
    if (path.endsWith("/reaction")) {
      reacted = init.method === "PUT";
      return new Response(null, { status: 204 });
    }
    if (path.endsWith("/discussion")) return Response.json({
      own: false, has_photo: false, reacted, reactions: Number(reacted),
      comments: [{ id: "c", author: "athlete-abc", text: "Вместе на финише" }],
    });
    if (path.includes("/activities?")) return Response.json({ items: [] });
    if (path.endsWith("/achievements")) return Response.json({ catalog: [], earned: [] });
    return Response.json([]);
  }));
  render(<SocialClubsPage hasSession />);
  fireEvent.click(await screen.findByRole("button", { name: "Обсуждение и фото" }));
  expect(await screen.findByText("Вместе на финише")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Поддержать/ }));
  expect(await screen.findByRole("button", { name: /Убрать поддержку.*1/ })).toHaveAttribute("aria-pressed", "true");
});

it("names the audience before publishing and keeps blocked imports out of the picker", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.endsWith("/clubs")) return Response.json([{ id: "club", name: "Команда", members: 4 }]);
    if (path.includes("/activities?")) return Response.json({ items: [
      { id: "a", sport: "running", auto_share_blocked: true },
      { id: "b", sport: "cycling", auto_share_blocked: false },
    ] });
    if (path.endsWith("/achievements")) return Response.json({ catalog: [], earned: [] });
    return Response.json([]);
  }));
  render(<SocialClubsPage hasSession />);
  fireEvent.click(screen.getByRole("link", { name: /Поделиться/ }));
  const audience = await screen.findByLabelText("Кто увидит карточку");
  await screen.findByRole("option", { name: "Команда" });
  expect(screen.getByRole("combobox", { name: "Тренировка" }).querySelectorAll("option")).toHaveLength(2);
  expect(screen.getByText(/Только вы увидите/)).toBeVisible();
  fireEvent.change(audience, { target: { value: "club" } });
  expect(screen.getByText(/Участники клуба «Команда»/)).toBeVisible();
  expect(vi.mocked(fetch).mock.calls.every(([, options]) => !options?.body)).toBe(true);
  fireEvent.click(screen.getByRole("link", { name: /Группы подготовки/ }));
  fireEvent.click(screen.getByRole("link", { name: /Поделиться/ }));
  expect(audience).toHaveValue("club");
});

it("joins with a full code and shows the club feed without reloading the page", async () => {
  let joined = false;
  const club = { id: "00000000-0000-4000-b000-000000000000", name: "Парк", members: 2 };
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: RequestInit) => {
    if (path.endsWith("/clubs/" + club.id + "/join") && init.method === "POST") {
      joined = true;
      return Response.json(club);
    }
    if (path.endsWith("/clubs")) return Response.json(joined ? [club] : []);
    if (path.endsWith("/social/cards")) return Response.json(joined
      ? [{ id: "card", activity_id: "run", caption: "Круг по парку", clipped_track: [], sport: "run" }] : []);
    if (path.includes("/activities?")) return Response.json({ items: [] });
    if (path.endsWith("/achievements")) return Response.json({ catalog: [], earned: [] });
    return Response.json([]);
  }));
  render(<SocialClubsPage hasSession />);
  fireEvent.click(screen.getByRole("link", { name: "Клубы дневника" }));
  fireEvent.change(screen.getByLabelText("Код клуба дневника"), { target: { value: " " + club.id + " " } });
  fireEvent.click(screen.getByRole("button", { name: "Вступить" }));
  expect(await screen.findByText(/Вы вступили в клуб «Парк»/)).toBeVisible();
  expect(await screen.findByText(/Круг по парку/)).toBeVisible();
  fireEvent.click(screen.getByRole("link", { name: "Клубы дневника" }));
  expect(screen.getByLabelText("Код для приглашения")).toHaveValue(club.id);
});

it("opens the local group invitation without fetching any club data and offers one form at a time", async () => {
  history.replaceState(null, "", "/clubs?pod=AB1234");
  const requests: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    requests.push(path);
    return Response.json([]);
  }));
  render(<SocialClubsPage hasSession />);
  expect(await screen.findByDisplayValue("AB1234")).toBeVisible();
  expect(screen.queryByLabelText("Название группы")).toBeNull();
  expect(requests.every(p => p.includes("/pods"))).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Новая группа" }));
  expect(screen.getByLabelText("Название группы")).toBeVisible();
  expect(screen.queryByDisplayValue("AB1234")).toBeNull();
});

it("dates a diary achievement by its earliest recorded award", async () => {
  vi.stubGlobal("fetch", vi.fn(async (path: string) => {
    if (path.includes("/activities?")) return Response.json({ items: [] });
    if (path.endsWith("/achievements")) return Response.json({
      catalog: [{ key: "challenge_finisher", category: "competition", earned: true,
        title: { ru: "Финишёр", en: "Finisher" } }],
      earned: ["2026-09-10","2025-05-05"].map(awarded_on => ({ achievement_key: "challenge_finisher", awarded_on })),
    });
    return Response.json([]);
  }));
  render(<SocialClubsPage hasSession />);
  expect(await screen.findByText(/5 мая 2025/)).toBeInTheDocument();
});
