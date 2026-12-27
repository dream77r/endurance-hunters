import { inspectFile } from "./track.mjs";
import { calculate, formatTime } from "./calculators.mjs";

const copy = {
  ru: {
    tabs: ["Бег", "Вело", "Триатлон", "Трек"],
    choose: "Выбрать TCX или GPX", size: "Максимальный размер 5 MB.",
    fileHint: "До 5 MB. Время от первой до последней пригодной точки, включая паузы. Прочерк означает, что время нельзя определить.",
    invalidFile: "Некорректный файл или нет пригодных точек трека.",
    usable: "Точки", skipped: "Пропущено", elapsed: "Время", loading: "Читаем файл…",
    private: "Файл остаётся на устройстве. Координаты не выводятся.",
    pace: ["Дистанция, км", "Время", "Сплиты, км"],
    "watts-per-kg": ["Мощность, Вт", "Масса, кг"],
    triathlon: ["Плавание, м", "Вело, км", "Бег, км", "Темп на 100 м", "Скорость, км/ч", "Темп на км", "Транзитка T1", "Транзитка T2"],
    hint: "Время в формате мм:сс или ч:мм:сс.",
    invalid: "Проверьте значения и формат времени.",
    range: "Дистанция бега до 500 км.",
    ratio: "Вт/кг", perKm: "мин/км", speed: "км/ч",
    legs: ["Вода", "Вело", "Бег", "Финиш"],
    table: ["Километры", "Со старта"],
    local: "Расчёт на устройстве", link: "Открыть на сайте ↗",
  },
  en: {
    tabs: ["Run", "Bike", "Triathlon", "Track"],
    choose: "Choose a TCX or GPX file", size: "Maximum file size is 5 MB.",
    fileHint: "Up to 5 MB. Elapsed time spans the first to last valid point, including stops. A dash means time is unavailable.",
    invalidFile: "Invalid file or no usable track points.",
    usable: "Points", skipped: "Skipped", elapsed: "Elapsed", loading: "Reading file…",
    private: "The file stays on your device. Coordinates stay hidden.",
    pace: ["Distance, km", "Time", "Split step, km"],
    "watts-per-kg": ["Power, W", "Weight, kg"],
    triathlon: ["Swim, m", "Bike, km", "Run, km", "Pace per 100 m", "Speed, km/h", "Pace per km", "Transition T1", "Transition T2"],
    hint: "Enter times as mm:ss or h:mm:ss.",
    invalid: "Check the values and time format.",
    range: "Running distance up to 500 km.",
    ratio: "W/kg", perKm: "min/km", speed: "km/h",
    legs: ["Swim", "Bike", "Run", "Finish"],
    table: ["Kilometres", "Elapsed"],
    local: "Calculated locally", link: "Open on website ↗",
  },
};
const values = {
  pace: ["10", "50:00", "1"],
  "watts-per-kg": ["240", "75"],
  triathlon: ["1500", "40", "10", "2:00", "30", "5:00", "3:00", "2:00"],
};
const tools = [...Object.keys(values), "track"];
let track = null;
let reading = 0;
let tool = tools[0];
let language = navigator.language.startsWith("ru") ? "ru" : "en";
const get = selector => document.querySelector(selector);

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function update() {

  const output = get("#result");
  const splits = get("#splits");
  output.replaceChildren();
  splits.replaceChildren();
  const t = copy[language];
  const format = n => n.toLocaleString(language, { maximumFractionDigits: 3 });
  function metric(label, value) {
    const row = element("span", label);
    row.append(element("strong", value));
    output.append(row);
  }
  if (tool === "track") {
    if (!track) output.textContent = t.private;
    else if (track.loading) output.textContent = t.loading;
    else if (track.error) output.textContent = track.error === "size" ? t.size : t.invalidFile;
    else {
      metric(t.usable, track.count.toLocaleString(language));
      metric(t.skipped, track.skipped.toLocaleString(language));
      metric(t.elapsed, track.seconds === null ? "—" : formatTime(track.seconds));
    }
    return;
  }
  const result = calculate(tool, values[tool]);
  if (!result) {
    output.textContent = t.invalid;
  } else if (tool === "pace") {
    metric(t.perKm, formatTime(result.pace));
    metric(t.speed, format(result.speed));
    const table = document.createElement("table");
    const header = table.createTHead().insertRow();
    for (const label of t.table) header.append(element("th", label));
    const body = table.createTBody();
    for (const [km, time] of result.splits) {
      const row = body.insertRow();
      row.insertCell().textContent = format(km);
      row.insertCell().textContent = formatTime(time);
    }
    splits.append(table);
  } else if (tool === "watts-per-kg") {
    metric(t.ratio, result.ratio.toLocaleString(language, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  } else {
    [result.swim, result.bike, result.run, result.total].forEach((time, i) => metric(t.legs[i], formatTime(time)));
  }
}

function show() {
  const t = copy[language];
  document.documentElement.lang = language;
  get("#language").textContent = language === "ru" ? "EN" : "RU";
  get("nav").replaceChildren(...tools.map((name, index) => {
    const button = element("button", t.tabs[index]);
    button.setAttribute("aria-pressed", String(name === tool));
    button.onclick = () => {
      tool = name;
      show();
      get("nav button[aria-pressed=true]").focus();
    };
    return button;
  }));
  get("#local").textContent = t.local;
  get("a").hidden = tool === "track";
  if (tool === "track") {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".gpx,.tcx";
    input.hidden = true;
    const choose = element("button", t.choose);
    choose.onclick = () => input.click();
    input.onchange = async () => {
      const file = input.files[0];
      if (!file) return;
      input.value = "";
      const current = ++reading;
      track = { loading: true };
      update();
      const result = await inspectFile(file);
      if (current !== reading) return;
      track = result;
      if (tool === "track") update();
    };
    get("#inputs").replaceChildren(choose, input);
    get("#hint").textContent = t.fileHint;
    update();
    return;
  }
  get("#inputs").replaceChildren(...t[tool].map((name, index) => {
    const label = element("label", name);
    const select = tool === "pace" && index === 2;
    const input = document.createElement(select ? "select" : "input");
    if (select) {
      for (const step of [1, 2, 5, 10]) input.add(new Option(String(step)));
    } else {
      input.maxLength = 10;
      const time = tool === "pace" ? index === 1 : tool === "triathlon" && [3, 5, 6, 7].includes(index);
      input.inputMode = time ? "text" : "decimal";
    }
    input.value = values[tool][index];
    input.oninput = () => {
      values[tool][index] = input.value;
      update();
    };
    label.append(input);
    return label;
  }));
  get("#hint").textContent = tool === "watts-per-kg" ? "" : t.hint + (tool === "pace" ? " " + t.range : "");
  get("a").textContent = t.link;
  get("a").href = "https://endurance-hunters.ru/" + (language === "en" ? "en/" : "") + "tools/" + tool;
  update();
}

get("#language").onclick = () => {
  language = language === "en" ? "ru" : "en";
  show();
};
show();
