import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it } from "vitest";
import { CommunityPage } from "../pages/CommunityPage";
import { answer, linked, mockCommunity } from "./communityFixtures";

const route = [[55.700, 37.600], [55.71, 37.60]];
const candidate = { id: "a1", start_at: "2026-05-01T05:30:00Z", day: "2026-05-01",
  elapsed_ms: 213456, fingerprint: "7".repeat(64), digest: "8".repeat(64), point_count: 33 };
const segment = { id: "s1", name: "North ridge", sport: "running", distance_m: 1112, route, attempts: [],
  leaderboard: [
    { alias: "Ava", me: false, category: "women", elapsed_ms: 210456 },
    { alias: "Leo", me: false, category: "men", elapsed_ms: 210456 },
    { alias: "Mia", me: true, category: "open", elapsed_ms: 222123 },
  ] };
const payload = { reviewer: false, segments: [segment] };
const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }));
const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });

it("shows tied records and shares only a chosen attempt with a separate GPS consent", async () => {
  let sent = false;
  const requests = mockCommunity("segments", (path, _, method) => {
    if (path === "segments") return answer({ ...payload, segments: [{ ...segment, attempts: sent
      ? [{ ...candidate, category: "women", status: "pending", reason: null }] : [] }] });
    if (path === "segments/s1/candidates") return answer({ activities: [candidate] });
    if (path === "segments/s1/attempts" && method === "POST") sent = true;
    if (path === "segments/s1/attempts/" + candidate.fingerprint && method === "DELETE") sent = false;
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  expect(await screen.findByText(segment.name)).toBeVisible();
  expect(screen.getByText("KOM")).toBeVisible();
  expect(screen.getByText("QOM")).toBeVisible();
  expect(screen.getByText("Личный рекорд")).toBeVisible();
  expect(screen.getByText("Ava · Leo")).toBeVisible();
  expect(screen.queryByText("Судейство")).toBeNull();
  expect(requests.map(r => r.path)).toEqual(["status", "segments"]);
  await click("Найти в дневнике");
  await click("Выбрать попытку");
  fill("Категория", "women");
  fill("Как проверить результат", "Протокол 123");
  expect(screen.getByText(/GPS/)).toBeVisible();
  expect(sent).toBe(false);
  await click("Разрешить и отправить");
  expect(await screen.findByText("На проверке")).toBeVisible();
  expect(requests.find(r => r.path === "segments/s1/attempts")?.body).toEqual({
    activity_id: "a1", digest: candidate.digest, consent: true, category: "women", evidence: "Протокол 123",
  });
  await click("Отозвать");
  expect(sent).toBe(true);
  await click("Отозвать попытку");
  await waitFor(() => expect(sent).toBe(false));
});

it("does not load sensitive review data until requested or allow a reviewer to decide on their own track", async () => {
  const review = { id: "r1", segment_id: segment.id, alias: "Ava", day: candidate.day, elapsed_ms: 125000,
    category: "women", status: "pending", evidence: "Протокол 123", track: [[55.7, 37.6, 0], [55.71, 37.6, 125000]],
    reason: null, own: false };
  const calls = mockCommunity("segments", path => {
    if (path === "segments") return answer({ ...payload, reviewer: true });
    if (path === "segments/review") return answer({ items: [review, { ...review, id: "r2", alias: "Mia", own: true }] });
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  const reviewButton = await screen.findByRole("button", { name: "Судейство" });
  expect(calls.some(r => r.path.includes("review"))).toBe(false);
  fireEvent.click(reviewButton);
  expect(await screen.findByText(/Свою попытку/)).toBeVisible();
  fill("Обоснование решения", "Сверено с протоколом");
  const approve = screen.getByRole("button", { name: "Подтвердить результат" });
  expect(approve).toBeDisabled();
  fireEvent.click(screen.getByLabelText(/независимо/));
  fireEvent.click(approve);
  await waitFor(() => expect(calls.find(r => r.method === "POST")).toEqual({
    method: "POST", path: "segments/review/r1", body: { approve: true, reason: "Сверено с протоколом", verified: true,
      expected_status: "pending" },
  }));
});

it("lets a reviewer check the public segment outline locally before creating it", async () => {
  const calls = mockCommunity("segments", path => path === "segments" ? answer({ ...payload, reviewer: true }) : undefined);
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("Создать сегмент"));
  fill("Название сегмента", "Riverside");
  fill("Координаты маршрута", "55.7, 37.6\n55.71, 37.6");
  expect(screen.getByRole("img", { name: "Предпросмотр маршрута" })).toBeVisible();
  expect(calls.some(r => r.method === "POST")).toBe(false);
  await click("Опубликовать сегмент");
  expect(calls.find(r => r.method === "POST")).toEqual({
    method: "POST", path: "segments", body: { name: "Riverside", sport: "running", route },
  });
});

it("lets the athlete withdraw a queued attempt during a hub outage and recover after refresh", async () => {
  let withdrawn = false;
  const calls = mockCommunity("segments", (path, _, method) => {
    if (path === "segments") return answer({}, 503);
    if (method === "DELETE") {
      withdrawn = true;
      return answer({ ok: true, queued: true }, 202);
    }
  }, () => ({ ...linked, queued: 1, segment_deliveries: [{ status: withdrawn ? "withdrawing" : "queued",
    segment_id: segment.id, fingerprint: candidate.fingerprint, name: segment.name }] }));
  render(<CommunityPage hasSession />);
  await screen.findByRole("alert");
  expect(screen.getByText(/North ridge/)).toBeVisible();
  await click("Отозвать");
  await click("Отозвать попытку");
  expect(await screen.findByText("Ожидает отзыва")).toBeVisible();
  expect(calls.find(r => r.method === "DELETE")?.path).toBe("segments/s1/attempts/" + candidate.fingerprint);
});

it("returns to the first review page after revoking an approval, and erases private cases on account switch", async () => {
  const first = { id: "r1", segment_id: segment.id, alias: "Ava", day: candidate.day, elapsed_ms: 125000,
    category: "women", status: "pending", evidence: "Закрытый протокол", track: [[55.7, 37.6, 0], [55.71, 37.6, 125000]],
    reason: null, own: false };
  let switched = false;
  const calls = mockCommunity("segments", path => {
    if (path === "segments") return answer({ ...payload, reviewer: !switched });
    if (path === "segments/review") return answer({ items: [first], more: true });
    if (path === "segments/review?offset=8") return answer({ items: [
      { ...first, id: "r9", status: "approved", reason: "Зачтено", evidence: "", track: [] },
    ], more: false });
    return answer({ ok: true });
  }, () => switched ? { ...linked, profile: { id: "p3", alias: "Alex" } } : linked);
  render(<CommunityPage hasSession />);
  await click("Судейство");
  await click("Далее");
  await screen.findByText(/Решение судьи/);
  expect(screen.getByText(/Снятие удалит/)).toBeVisible();
  expect(screen.queryByText(/Закрытый протокол/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Подтвердить результат" })).toBeNull();
  fill("Обоснование решения", "Результат аннулирован");
  await click("Снять результат");
  expect(await screen.findByText(/Закрытый протокол/)).toBeVisible();
  expect(calls.find(r => r.method === "POST")).toMatchObject({
    path: "segments/review/r9", body: { approve: false, reason: "Результат аннулирован", verified: false,
      expected_status: "approved" },
  });
  const count = calls.filter(c => c.path.startsWith("segments/review")).length;
  expect(count).toBe(4); // Two requested pages, one decision and one refreshed first page.
  switched = true;
  await click("Обновить");
  await screen.findByText("Alex");
  expect(screen.queryByText(/Закрытый протокол/)).toBeNull();
  expect(screen.queryByText("Судейство")).toBeNull();
  expect(calls.filter(c => c.path.startsWith("segments/review"))).toHaveLength(count);
});

it("reads a GPX locally and publishes only the selected public coordinates, without file metadata", async () => {
  const calls = mockCommunity("segments", () => answer({ ...payload, reviewer: true }));
  render(<CommunityPage hasSession />);
  fireEvent.click(await screen.findByText("Создать сегмент"));
  fill("Название сегмента", "Парк");
  const file = { size: 245, text: async () => '<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Private</name>' +
    '<trkseg><trkpt lat="55.7" lon="37.6"><time>2026-02-28T12:30:00Z</time></trkpt>' +
    '<trkpt lat="55.71" lon="37.6" /></trkseg></trk></gpx>' };
  fireEvent.change(screen.getByLabelText("Прочитать GPX на этом устройстве"), { target: { files: [file] } });
  expect(await screen.findByRole("img", { name: "Предпросмотр маршрута" })).toBeVisible();
  expect(calls.some(c => c.method === "POST")).toBe(false);
  await click("Опубликовать сегмент");
  expect(calls.find(c => c.method === "POST")?.body).toEqual({ name: "Парк", sport: "running", route });
});

it("leaves no private review evidence on screen after permissions are revoked", async () => {
  let denied = false;
  mockCommunity("segments", path => {
    if (path === "segments") return denied ? answer({}, 403) : answer({ ...payload, reviewer: true });
    if (path === "segments/review") return answer({ items: [{ id: "r1", segment_id: segment.id, alias: "Ava",
      day: candidate.day, elapsed_ms: 125000, category: "women", status: "pending",
      evidence: "Review card 23", track: [], reason: null, own: false }], more: false });
    return answer({ ok: true });
  });
  render(<CommunityPage hasSession />);
  await click("Судейство");
  expect(await screen.findByText(/Review card 23/)).toBeVisible();
  denied = true;
  await click("Обновить");
  await screen.findByRole("alert");
  expect(screen.queryByText(/Review card 23/)).toBeNull();
  expect(screen.queryByText("Судейство")).toBeNull();
});

it("warns of a changed review status and waits for a fresh decision before revoking an approved attempt", async () => {
  let changed = false;
  const calls = mockCommunity("segments", path => {
    if (path === "segments") return answer({ ...payload, reviewer: true });
    if (path === "segments/review") return answer({ items: [{ id: "case", segment_id: segment.id, alias: "Rio",
      day: candidate.day, elapsed_ms: 125000, category: "open", status: changed ? "approved" : "pending",
      evidence: "", track: [], reason: null, own: false }], more: false });
    if (path === "segments/review/case") changed = true;
    return answer({}, 409);
  });
  render(<CommunityPage hasSession />);
  await click("Судейство");
  await screen.findByLabelText("Обоснование решения");
  fill("Обоснование решения", "Нет подтверждения");
  await click("Отклонить попытку");
  expect(await screen.findByRole("alert")).toHaveTextContent(/статус заявки изменился/i);
  await click("Повторить");
  expect(await screen.findByText(/Снятие удалит/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Снять результат" })).toBeDisabled();
  expect(calls.filter(c => c.method === "POST")).toHaveLength(1);
});


it.each([404, 409, 410])("drops the whole private case when a decision returns %i", async status => {
  mockCommunity("segments", path => {
    if (path === "segments") return answer({ ...payload, reviewer: true });
    if (path === "segments/review") return answer({ items: [{
      id: "case", segment_id: segment.id, alias: "Rio", category: "open", day: candidate.day,
      elapsed_ms: 125000, status: "pending", evidence: "Timing chip 880",
      track: [[55.7001234, 37.60, 0], [55.71, 37.60, 125000]], own: false, reason: null,
    }], more: false });
    return answer({}, status);
  });
  render(<CommunityPage hasSession />);
  await click("Судейство");
  expect(await screen.findByText(/Timing chip 880/)).toBeVisible();
  expect(screen.getByText(/55\.7001234/)).toBeInTheDocument();
  fill("Обоснование решения", "Нет подтверждения");
  await click("Отклонить попытку");
  expect(await screen.findByRole("alert")).toHaveTextContent(/статус заявки изменился/i);
  expect(screen.queryByText(/Timing chip 880/)).toBeNull();
  expect(screen.queryByText(/55\.7001234/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Отклонить попытку" })).toBeNull();
});
