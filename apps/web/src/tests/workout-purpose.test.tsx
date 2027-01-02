import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { WorkoutPurpose } from "../components/WorkoutPurpose";
import i18n from "../i18n";
import { MIXED_CYCLING_COMPLIANCE, MIXED_CYCLING_DSL } from "./mixedCyclingFixture";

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
  expect(screen.getByText(/Серия отрезков с паузами/)).toBeVisible();
});

it("explains a custom power workout from its targets without inventing a zone or dates", async () => {
  await i18n.changeLanguage("en");
  render(<WorkoutPurpose item={{...session, dsl: "30m 180W"}} />);
  expect(screen.getByText(/Continuous work for 30 minutes with target 180 W/i)).toBeVisible();
  expect(screen.queryByText(/no intensity zone|described in the session instructions|check the session/i)).toBeNull();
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

it.each(["ru", "en"])("describes a running pace workout without inventing a zone (%s)", async (lang) => {
  await i18n.changeLanguage(lang);
  render(<WorkoutPurpose item={{ ...session, sport: "running", dsl: "30m Pace 5:00/km" }} />);
  const text = document.body.textContent ?? "";
  expect(text).toContain(lang === "ru"
    ? "Непрерывная работа в течение 30 минут с ориентиром Pace 5:00/km"
    : "Continuous work for 30 minutes with target Pace 5:00/km");
  expect(text).toMatch(lang === "ru" ? /Выносливость к ровному темпу/ : /Sustained pace/);
  expect(text).not.toMatch(/\bZ[1-5]\b/);
});

it("describes a swimming pace set from its targets without inventing zones", async () => {
  await i18n.changeLanguage("ru");
  render(<WorkoutPurpose item={{ ...session, sport: "swimming", dsl: "6x(100m Pace 2:00/100m / 20s rest)" }} />);
  const text = document.body.textContent ?? "";
  expect(text).toContain("Серия отрезков с паузами");
  expect(text).toContain("Скорость на отрезках");
  expect(text).not.toMatch(/\bZ[1-5]\b/);
});

it("does not guess LT2 from the session name without a target zone", async () => {
  await i18n.changeLanguage("ru");
  render(<WorkoutPurpose item={{ ...session, name: "LT2 5x5", dsl: "30m 180W", sport: "cycling" }} />);
  const text = document.body.textContent ?? "";
  expect(text).toContain("180 Вт");
  expect(text).toContain("Выносливость к ровной мощности");
  expect(text).not.toMatch(/\bZ[1-5]\b|порог/i);
});

it("hides empty commentary for an unparsed custom workout", async () => {
  await i18n.changeLanguage("ru");
  render(<WorkoutPurpose item={{ ...session, sport: "cycling", dsl: "W28 Long 150min LT2" }} />);
  expect(document.querySelector("dl")).toBeNull();
  expect(document.body.textContent).not.toMatch(
    /У занятия нет|Указаны в описании|Сверяйтесь|входит в недельный план/,
  );
});

const mixedDay = day;
const mixedItem = {
  id: "mixed-cycling",
  sport: "cycling",
  name: "Смешанная велосипедная тренировка",
  dsl: MIXED_CYCLING_DSL,
  duration_sec: 9000,
};
function mixedWeek() {
  const rows = weekDays([{ ...mixedItem, status: "planned" }]);
  const extra: Record<string, number> = {
    "2027-01-05": 7200,
    "2027-01-06": 6000,
    "2027-01-07": 7260,
  };
  return {
    ...week,
    plan: { ...week.plan, goal: "endurance" },
    days: rows.map(row => {
      const duration = extra[row.date];
      return {
        ...row,
        planned: duration != null ? [{
          ...mixedItem,
          id: `mixed-extra-${row.date}`,
          name: "Спокойная база",
          dsl: "120m Z2",
          duration_sec: duration,
          status: "planned",
        }] : row.planned,
      };
    }),
  };
}

it("explains a mixed cycling workout from its structure before it is done", async () => {
  await i18n.changeLanguage("ru");
  render(<WorkoutPurpose item={mixedItem} day={mixedDay} week={mixedWeek()} />);
  const text = document.body.textContent ?? "";
  expect(text).toContain("После двух отрезков по 10 минут на 210–220 Вт нужно ещё 91 минуту ехать ровно в Z2. Так вы учитесь распределять силы, чтобы держать устойчивый темп и во второй половине долгой поездки.");
  expect(text).toContain("Аэробная выносливость, мощность на отрезках");
  expect(text).toContain("До интервалов — спокойный вход: разогрейтесь и настройте дыхание.");
  expect(text).toContain("На отрезках держите целевой ориентир, на паузах восстанавливайте дыхание; начинайте каждый отрезок с запасом, чтобы удержать темп до конца.");
  expect(text).toContain("Сравните начало и конец самого длинного аэробного блока по мощности; если есть пульс на сопоставимой мощности — по нему, иначе по ощущениям.");
  expect(text).toContain("Главный ориентир — закончить длинный аэробный блок с тем же усилием, с каким начали.");
  expect(text).toContain("150 мин из 491 мин в плане на неделю");
  expect(text).toContain("Сумма шагов задания — 149 мин 30 с.");
  expect(screen.getByText(/Роль в неделе/).closest("p"))
    .toHaveTextContent("Сочетает аэробный блок Z2 и интервалы");
  expect(text).toContain("Длинный аэробный блок строит базу, а интервалы добавляют устойчивость к усталости.");
  expect(text).not.toContain("215 Вт · Z");
  expect(text).not.toContain("3 × (30 с 215 Вт / 1 мин 130 Вт)");
  expect(text).not.toContain("2 × (10 мин 210–220 Вт / 7 мин 140–145 Вт)");
  expect(text.match(/91 минут/g)?.length ?? 0).toBe(1);
  expect(text.match(/210–220/g)?.length ?? 0).toBe(1);
  expect(text).not.toMatch(/У занятия нет|Указаны в описании|Сверяйтесь|входит в недельный план/);
});

it("builds the purpose sentence from another mixed structure", async () => {
  await i18n.changeLanguage("ru");
  render(<WorkoutPurpose item={{
    ...session, id: "mixed-other", sport: "cycling", name: "Other mixed ride",
    dsl: "3x(30s 215W / 1m 130W)\n40m Z2", duration_sec: 2670,
  }} />);
  expect(screen.getByText(/После трёх отрезков по 30 секунд на 215 Вт нужно ещё 40 минут ехать ровно в Z2\./))
    .toBeVisible();
});

it("separates plan and result for the completed mixed cycling workout without invented feelings", async () => {
  await i18n.changeLanguage("ru");
  render(<WorkoutPurpose
    item={mixedItem}
    day={mixedDay}
    week={mixedWeek()}
    done
    compliance={MIXED_CYCLING_COMPLIANCE}
  />);
  const text = document.body.textContent ?? "";
  expect(screen.getByText("План", { exact: true })).toBeVisible();
  expect(screen.getByText("Результат", { exact: true })).toBeVisible();
  expect(screen.queryByText("До тренировки")).toBeNull();
  expect(screen.queryByText("Во время тренировки")).toBeNull();
  expect(screen.queryByText("После тренировки")).toBeNull();
  expect(text).toContain("После двух отрезков по 10 минут на 210–220 Вт нужно ещё 91 минуту ехать ровно в Z2. Так вы учитесь распределять силы, чтобы держать устойчивый темп и во второй половине долгой поездки.");
  expect(text).toContain("Сумма шагов задания — 149 минут 30 секунд — на 30 секунд меньше плановой длительности.");
  expect(text).toContain("В записи 149 минут.");
  expect(text).toContain("Совпадение с целью: 91% (мощность).");
  expect(text).toContain("Сравните начало и конец самого длинного аэробного блока по мощности; если есть пульс на сопоставимой мощности — по нему, иначе по ощущениям.");
  expect(text).not.toContain("10 из 10");
  expect(text).not.toContain("3 × (30 с 215 Вт / 1 мин 130 Вт)");
  expect(text).not.toContain("2 × (10 мин 210–220 Вт / 7 мин 140–145 Вт)");
  expect(text).not.toContain("Сумма шагов задания — 149 мин 30 с.");
  expect(text.match(/91 минут/g)?.length ?? 0).toBe(1);
  expect(text.match(/210–220/g)?.length ?? 0).toBe(1);
  expect(text).not.toMatch(/вы почувствуете|прогресс|порог/i);
  expect(text).not.toMatch(/У занятия нет|Указаны в описании|Сверяйтесь|входит в недельный план/);
});

it("provides the same completed-workout plan and result split in English", async () => {
  await i18n.changeLanguage("en");
  render(<WorkoutPurpose
    item={{ ...mixedItem, name: "Mixed ride" }}
    done
    compliance={MIXED_CYCLING_COMPLIANCE}
  />);
  const text = document.body.textContent ?? "";
  expect(screen.getByText("Plan", { exact: true })).toBeVisible();
  expect(screen.getByText("Result", { exact: true })).toBeVisible();
  expect(text).toContain("After two efforts of 10 minutes at 210–220 W, you still need another 91 minutes riding steadily in Z2. This trains pacing so you can hold a steady effort in the second half of a long ride.");
  expect(text).toContain("Step total — 149 minutes 30 seconds — 30 seconds less than the planned duration.");
  expect(text).toContain("Recorded: 149 minutes.");
  expect(text).toContain("Target match: 91% (power).");
  expect(text).toContain("Compare the start and end of the longest aerobic block by power; if heart rate is available at comparable power, use it too, otherwise go by feel.");
  expect(text).not.toContain("10 of 10");
  expect(text).not.toContain("Average recorded power");
  expect(text).not.toMatch(/described in the session|check the session|part of the weekly plan/i);
});

it("keeps completed-workout commentary factual when step data is missing", async () => {
  await i18n.changeLanguage("ru");
  const compliance = {
    ...MIXED_CYCLING_COMPLIANCE,
    steps: MIXED_CYCLING_COMPLIANCE.steps.map(step => ({
      ...step,
      status: "no_data" as const,
      in_target_pct: null,
      step_score_pct: null,
      mean_value: null,
    })),
  };
  render(<WorkoutPurpose item={mixedItem} done compliance={compliance} />);
  const text = document.body.textContent ?? "";
  expect(text).toContain("В записи 149 минут; данных по шагам нет. Сравните начало и конец самого длинного аэробного блока по мощности; если есть пульс на сопоставимой мощности — по нему, иначе по ощущениям.");
  expect(text).not.toContain("10 из 10");
  expect(text).not.toContain("Средняя мощность");
  expect(text).not.toMatch(/вы почувствуете|прогресс|порог/i);
});

it("does not turn 10/10 aggregate counters into an all-target claim", async () => {
  await i18n.changeLanguage("ru");
  const compliance = {
    ...MIXED_CYCLING_COMPLIANCE,
    work_intervals_hit: 10,
    work_intervals_partial: 0,
    steps: MIXED_CYCLING_COMPLIANCE.steps.map((step, index) =>
      index === 2 ? { ...step, status: "partial" as const } : step),
  };
  render(<WorkoutPurpose item={mixedItem} done compliance={compliance} />);
  const text = document.body.textContent ?? "";
  expect(text).not.toContain("10 из 10");
  expect(text).not.toContain("Интервалы:");
  expect(text).toContain("Проверьте в записи шаги, не попавшие в цель: 30 с 215 Вт.");
  expect(text).not.toMatch(/вы почувствуете|прогресс|порог/i);
});

it("uses cycling thresholds for zones and keeps watts without thresholds", async () => {
  await i18n.changeLanguage("ru");
  const item = { ...session, sport: "cycling", dsl: "30m 215W", duration_sec: 1800 };
  const { rerender } = render(<WorkoutPurpose item={item} thresholds={{ cycling_cp_watts: 240 }} />);
  expect(screen.getByText(/Работа в Z3 в течение 30 минут на 215 Вт/)).toBeVisible();
  expect(screen.getAllByText(/215 Вт/).length).toBeGreaterThan(0);

  rerender(<WorkoutPurpose item={item} thresholds={{}} />);
  expect(screen.queryByText(/Z3/)).toBeNull();
  expect(screen.queryByText(/215 Вт · Z3/)).toBeNull();
  expect(screen.getAllByText(/215 Вт/).length).toBeGreaterThan(0);
});

it.each(["ru", "en"])("does not infer a lone session from an incomplete week (%s)", async (lang) => {
  await i18n.changeLanguage(lang);
  const plan = { ...week.plan, goal: undefined };
  const roleLabel = lang === "ru" ? /Роль в неделе/ : /Role in the week/;
  const easy = { ...session, id: "easy", dsl: "45m Z2", duration_sec: 2700 };
  const partial = { ...week, plan, days: [{ date: day, actual: [], planned: [{ ...easy, status: "planned" }] }] };
  const first = render(<WorkoutPurpose item={easy} day={day} week={partial} />);
  expect(screen.queryByText(roleLabel)).toBeNull();
  expect(screen.queryByText(lang === "ru" ? /входит в недельный план/ : /part of the weekly plan/)).toBeNull();
  first.unmount();
  const strength = { ...session, id: "s", sport: "strength", name: "Strength", dsl: "3x8", duration_sec: 1800 };
  const partialStrength = { ...week, plan, days: [{ date: day, actual: [], planned: [{ ...strength, status: "planned" }] }] };
  render(<WorkoutPurpose item={strength} day={day} week={partialStrength} />);
  const preferred = () => screen.getByText(roleLabel).closest("p");
  expect(preferred()).not.toHaveTextContent(lang === "ru" ? /дополняет занятия недели/ : /complements this week/);
  expect(preferred()).not.toHaveTextContent(lang === "ru" ? /только это занятие/ : /only session planned/);
  expect(preferred()).toHaveTextContent(lang === "ru" ? /развивает силу/ : /builds strength/);
});
