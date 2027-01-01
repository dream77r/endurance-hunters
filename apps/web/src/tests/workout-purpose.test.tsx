import { render, screen } from "@testing-library/react";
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

it("connects the session to the current block, goal and active week volume", () => {
  render(<WorkoutPurpose item={session} week={week} day={day} />);
  expect(screen.getByText(/Неделя 2/)).toHaveTextContent("Build");
  expect(screen.queryByText(/Base/)).toBeNull();
  expect(screen.getByText(/Скорость/)).toHaveTextContent("10 km");
  expect(screen.getByText(/28 мин из 28/)).toBeVisible();
  expect(screen.getByText(/порог/i)).toBeVisible();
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
