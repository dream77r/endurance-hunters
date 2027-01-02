import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { WorkoutPurpose } from "../components/WorkoutPurpose";
import i18n from "../i18n";

const day = "2027-01-09";
const session = { id: "a", sport: "running", name: "Intervals", dsl: "4x (5m Z4 / 2m Z1)", duration_sec: 1680, version: "1", status: "planned" };
const week = {
  owner: "1", role: "owner",
  plan: { id: "p", name: "10 km", start: "2027-01-02", goal: "speed" },
  blocks: [{ name: "Base", start: "2027-01-02", end: "2027-01-08" },
    { name: "Build", start: day, end: "2027-01-20" }],
  days: [{ date: day, actual: [], planned: [session, { ...session, id: "b", status: "skipped" }] }],
};

function weekDays(planned: any[] = []) {
  return ["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09", "2027-01-10"]
    .map(date => ({ date, actual: [], planned: date === day ? planned : [] }));
}

it("connects the session to the current block, goal and active week volume", () => {
  render(<WorkoutPurpose item={session} week={week} day={day} />);
  expect(screen.getByText(/Неделя 2/)).toHaveTextContent("Build");
  expect(screen.queryByText(/Base/)).toBeNull();
  expect(screen.getByText("10 km · Скорость")).toBeVisible();
  expect(screen.getByText(/28 мин из 28/)).toBeVisible();
  expect(screen.getByText(/вблизи порога/)).toBeVisible();
});

it("does not invent intensity or dates for a custom workout", async () => {
  await i18n.changeLanguage("en");
  render(<WorkoutPurpose item={{...session, dsl: "30m 180W"}} />);
  expect(screen.getByText(/no intensity zone/i)).toBeVisible();
  expect(screen.queryByText(/week 1/i)).toBeNull();
});

it("explains the role of an easy day alongside hard work without guessing missing volume", () => {
  const easy = { ...session, id: "easy", dsl: "45m Z2", duration_sec: null };
  const days = [{ date: day, actual: [], planned: [easy, session] }];
  render(<WorkoutPurpose item={easy} day={day} week={{ ...week, days }} />);
  expect(screen.getByText(/более интенсивная работа/)).toBeVisible();
  expect(screen.queryByText(/мин из/)).toBeNull();
});

it("uses the template and its evidence after channel conversion, but not after an edit", () => {
  const item = { ...session, dsl: "4x (5m HR Z4 / 2m HR Z1)" };
  const templates = [{...session, category: "threshold", summary: "Контроль порога", scienceIds: ["study"]}];
  const science = [{ id: "study", title: "Работа у порога", summary: "Обзор",
    evidence_level: "moderate" as const, sources: ["https://pubmed.ncbi.nlm.nih.gov/36900796/"], related_axes: [] }];
  const { rerender } = render(<WorkoutPurpose item={item} templates={templates} science={science} />);
  expect(screen.getByText("Контроль порога")).toBeVisible();
  screen.getByText("Исследования").click();
  expect(screen.getByRole("link")).toHaveAttribute("href", science[0].sources[0]);
  rerender(<WorkoutPurpose item={{ ...item, dsl: "30m 150W" }} templates={templates} science={science} />);
  expect(screen.queryByText("Контроль порога")).toBeNull();
  expect(screen.queryByText("Исследования")).toBeNull();
});

it("does not present a discipline-only coach view as the whole week", () => {
  render(<WorkoutPurpose item={session} day={day} week={{...week, role: "running"}} />);
  expect(screen.queryByText(/мин из/)).toBeNull();
});

it("links the cycling interval study without attributing the exact set to it", () => {
  render(<WorkoutPurpose item={{ ...session, sport: "cycling", category: "threshold" }} />);
  screen.getByText("Исследования").click();
  expect(screen.getByRole("link")).toHaveAttribute("href", "https://pubmed.ncbi.nlm.nih.gov/21812820/");
  expect(screen.getByText(/35 велосипедистов/)).toBeVisible();
});

it("keeps the template purpose when the athlete switches languages", () => {
  const ride = { ...session, sport: "cycling", name: "Long ride", dsl: "90m Z2\n10s Z5" };
  const templates = [{ ...ride, name: "Длительная", alternateName: "Long ride",
    category: "endurance", summary: "Сохраняем ровный темп" }];
  render(<WorkoutPurpose item={ride} templates={templates} />);
  expect(screen.getByText("Сохраняем ровный темп")).toBeVisible();
});

it("keeps running threshold evidence out of cycling sessions", () => {
  const science = [{ id: "norwegian_threshold", title: "Бегуны", summary: "Обзор",
    evidence_level: "moderate" as const, sources: [], related_axes: [] }];
  const { rerender } = render(<WorkoutPurpose item={session} science={science} />);
  expect(screen.getByText("Бегуны")).toBeInTheDocument();
  rerender(<WorkoutPurpose item={{ ...session, sport: "cycling" }} science={science} />);
  expect(screen.queryByText("Бегуны")).toBeNull();
});

it.each([
  "recovery", "endurance", "tempo", "threshold", "vo2", "sprint",
  "fast", "strength", "brick", "test", "custom",
])("explains qualities and feelings before, during and after for %s", (category) => {
  render(<WorkoutPurpose item={{ ...session, category }} />);
  for (const label of ["Зачем эта тренировка", "Что развивает", "До тренировки", "Во время тренировки", "После тренировки", "На что обратить внимание"]) {
    expect(screen.getByText(label)).toBeVisible();
  }
  for (const value of Array.from(document.querySelectorAll("dd"))) expect(value.textContent?.trim()).toBeTruthy();
});

it("links the session to a known goal and stays silent without a goal", () => {
  const noGoal = { ...week, plan: { ...week.plan, goal: undefined } };
  const { rerender } = render(<WorkoutPurpose item={session} week={noGoal} day={day} />);
  expect(screen.queryByText("Связь с целью")).toBeNull();
  expect(screen.queryByText(/Скорость/)).toBeNull();
  rerender(<WorkoutPurpose item={session} week={week} day={day} />);
  expect(screen.getByText(/Связь с целью/).closest("p")).toHaveTextContent("Скорость");
  expect(screen.getByText(/Работа на темпе/)).toBeVisible();
  rerender(<WorkoutPurpose item={session} week={{ ...week, plan: { ...week.plan, goal: "unknown" } }} day={day} />);
  expect(screen.queryByText("Связь с целью")).toBeNull();
  expect(screen.queryByText(/goal\.unknown/)).toBeNull();
});

it("shows the weekly role for a single session and the English fields", async () => {
  await i18n.changeLanguage("en");
  const only = { ...session, id: "easy", dsl: "45m Z2", duration_sec: 2700 };
  const easyWeek = { ...week, days: [{ date: day, actual: [], planned: [only] }] };
  render(<WorkoutPurpose item={only} week={easyWeek} day={day} />);
  expect(screen.getByText(/Role in the week/).closest("p")).toHaveTextContent("Easy work builds volume");
  expect(screen.getByText(/Link to your goal/).closest("p")).toHaveTextContent("Speed");
  for (const label of ["Why this session matters", "What it develops", "Before the session", "During the session", "After the session", "What to watch for"]) {
    expect(screen.getByText(label)).toBeVisible();
  }
});

it("links each embedded research button to its own stable panel and keeps aria-expanded", () => {
  const science = [{ id: "norwegian_threshold", title: "Работа у порога", summary: "Обзор",
    evidence_level: "moderate" as const, sources: [], related_axes: [] }];
  render(<><WorkoutPurpose item={session} science={science} embedded /><WorkoutPurpose item={{ ...session, id: "second" }} science={science} embedded /></>);
  expect(document.querySelectorAll("details details")).toHaveLength(0);
  const buttons = screen.getAllByRole("button", { name: "Исследования" });
  expect(buttons).toHaveLength(2);
  const ids = buttons.map(button => button.getAttribute("aria-controls"));
  expect(ids[0]).toBeTruthy();
  expect(ids[1]).toBeTruthy();
  expect(ids[0]).not.toBe(ids[1]);
  const panels = ids.map(id => document.getElementById(id!));
  panels.forEach(panel => {
    expect(panel).not.toBeNull();
    expect(panel).not.toBeVisible();
  });
  expect(buttons[0]).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(buttons[0]);
  expect(buttons[0]).toHaveAttribute("aria-expanded", "true");
  expect(buttons[1]).toHaveAttribute("aria-expanded", "false");
  expect(panels[0]).toBeVisible();
  expect(panels[1]).not.toBeVisible();
  expect(panels[0]).toHaveTextContent("Работа у порога");
  expect(screen.getAllByRole("button", { name: "Исследования" }).map(button => button.getAttribute("aria-controls")))
    .toEqual(ids);
  fireEvent.click(buttons[1]);
  expect(buttons[1]).toHaveAttribute("aria-expanded", "true");
  expect(panels[1]).toBeVisible();
});

it.each(["ru", "en"])("gives a lone strength session a true role when the goal is not strength_power (%s)", async (lang) => {
  await i18n.changeLanguage(lang);
  const strength = { ...session, id: "s", sport: "strength", name: "Strength", dsl: "3x8", duration_sec: 1800 };
  const { rerender } = render(<WorkoutPurpose item={strength} day={day}
    week={{ ...week, days: weekDays([{ ...strength, status: "planned" }]) }} />);
  const role = () => screen.getByText(lang === "ru" ? /Роль в неделе/ : /Role in the week/).closest("p");
  expect(role()).toHaveTextContent(lang === "ru" ? /только это занятие/ : /only session planned/);
  expect(role()).not.toHaveTextContent(lang === "ru" ? /дополняет занятия недели/ : /complements this week/);
  rerender(<WorkoutPurpose item={strength} day={day}
    week={{ ...week, plan: { ...week.plan, goal: "strength_power" }, days: weekDays([{ ...strength, status: "planned" }]) }} />);
  expect(role()).toHaveTextContent(lang === "ru" ? /главный акцент/ : /main focus/);
});

it.each(["ru", "en"])("keeps a meaningful role for a single test and a single brick (%s)", async (lang) => {
  await i18n.changeLanguage(lang);
  const testSession = { ...session, id: "test", category: "test", name: "Test", dsl: "20m Z4", duration_sec: 1200 };
  const first = render(<WorkoutPurpose item={testSession} day={day}
    week={{ ...week, plan: { ...week.plan, goal: undefined }, days: weekDays([{ ...testSession, status: "planned" }]) }} />);
  expect(screen.getByText(lang === "ru" ? /Роль в неделе/ : /Role in the week/).closest("p"))
    .toHaveTextContent(lang === "ru" ? /Тест в плане нужен/ : /The test checks/);
  first.unmount();
  const brick = { ...session, id: "brick", category: "brick", name: "Brick", dsl: "30m Z2", duration_sec: 2700 };
  render(<WorkoutPurpose item={brick} day={day}
    week={{ ...week, plan: { ...week.plan, goal: undefined }, days: weekDays([{ ...brick, status: "planned" }]) }} />);
  expect(screen.getByText(lang === "ru" ? /Роль в неделе/ : /Role in the week/).closest("p"))
    .toHaveTextContent(lang === "ru" ? /Брик соединяет/ : /brick combines/i);
});

it.each(["ru", "en"])("does not infer a lone session from an incomplete week (%s)", async (lang) => {
  await i18n.changeLanguage(lang);
  const plan = { ...week.plan, goal: undefined };
  const easy = { ...session, id: "easy", dsl: "45m Z2", duration_sec: 2700 };
  const partial = { ...week, plan, days: [{ date: day, actual: [], planned: [{ ...easy, status: "planned" }] }] };
  const first = render(<WorkoutPurpose item={easy} day={day} week={partial} />);
  const preferred = () => screen.getByText(lang === "ru" ? /Роль в неделе/ : /Role in the week/).closest("p");
  expect(preferred()).not.toHaveTextContent(lang === "ru" ? /только это занятие/ : /only session planned/);
  expect(preferred()).toHaveTextContent(lang === "ru" ? /входит в недельный план/ : /part of the weekly plan/);
  first.unmount();
  const strength = { ...session, id: "s", sport: "strength", name: "Strength", dsl: "3x8", duration_sec: 1800 };
  const partialStrength = { ...week, plan, days: [{ date: day, actual: [], planned: [{ ...strength, status: "planned" }] }] };
  render(<WorkoutPurpose item={strength} day={day} week={partialStrength} />);
  expect(preferred()).not.toHaveTextContent(lang === "ru" ? /дополняет занятия недели/ : /complements this week/);
  expect(preferred()).not.toHaveTextContent(lang === "ru" ? /только это занятие/ : /only session planned/);
  expect(preferred()).toHaveTextContent(lang === "ru" ? /развивает силу/ : /builds strength/);
});
