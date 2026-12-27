"use strict";

const { SaxesParser } = require("saxes");
const maxLength = 1024 * 1024;
const maxSteps = 1000;

class WorkoutError extends Error {
  constructor(line, en, ru) {
    super(en);
    this.name = "WorkoutError";
    this.line = line;
    this.ru = ru;
  }
}

function failure(error, lang) {
  if (!(error instanceof WorkoutError)) {
    return lang === "ru" ? "Не удалось открыть тренировку." : "Could not open workout.";
  }
  return lang === "ru" ? `Строка ${error.line} · ${error.ru}` : `Line ${error.line} · ${error.message}`;
}

function analyze(source) {
  const parser = new SaxesParser();
  const path = [];
  const steps = [];
  let seen = false;
  let sport = "";
  const reject = (en, ru) => { throw new WorkoutError(parser.line, en, ru); };
  if (source.length > maxLength) reject("Maximum length is 1 Mi characters.", "Лимит — 1 048 576 символов.");
  parser.on("error", () => reject("Check XML syntax and closing tags.", "Проверьте XML и закрывающие теги."));
  parser.on("doctype", () => reject("Remove the DTD.", "Удалите DTD."));
  parser.on("opentag", ({ name, attributes }) => {
    path.push(name);
    if (path.length > 32) reject("XML nesting exceeds 32 levels.", "В XML больше 32 уровней вложенности.");
    if (path[0] !== "workout_file") reject("Expected workout_file.", "Ожидается workout_file.");
    if (path[1] !== "workout") return;
    if (path.length === 2) {
      if (seen) reject("Keep only one workout.", "Оставьте один блок workout.");
      seen = true;
      return;
    }
    if (name === "textevent" && path.length <= 4) return;
    if (path.length !== 3) reject("Unexpected nested block.", "Лишний вложенный блок.");

    function integer(key, max = 86400) {
      const value = attributes[key];
      if (!/^\d+(?:\.0+)?$/.test(value) || +value < 1 || +value > max) {
        reject(`${key} needs a whole number from 1 to ${max}.`, `${key} — целое число от 1 до ${max}.`);
      }
      return +value;
    }
    function power(key) {
      const value = attributes[key];
      if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(value) || +value > 10) {
        reject(`${key} needs an FTP fraction (0–10).`, `${key} — доля FTP от 0 до 10.`);
      }
      return +value;
    }
    function add(seconds, from, to = from) {
      if (steps.length >= maxSteps) reject("Limit of 1000 steps.", "Лимит — 1000 интервалов.");
      steps.push({ seconds, from, to });
    }
    switch (name) {
      case "FreeRide":
        add(integer("Duration"), null);
        break;
      case "SteadyState":
        add(integer("Duration"), power("Power"));
        break;
      case "Warmup":
      case "Cooldown":
      case "Ramp": {
        const start = power("PowerLow");
        const end = power("PowerHigh");
        const down = name === "Cooldown";
        add(integer("Duration"), down ? Math.max(start, end) : start, down ? Math.min(start, end) : end);
        break;
      }
      case "IntervalsT": {
        const repeats = integer("Repeat", maxSteps / 2);
        const on = [integer("OnDuration"), power("OnPower")];
        const off = [integer("OffDuration"), power("OffPower")];
        for (let i = 0; i < repeats; i++) {
          add(...on);
          add(...off);
        }
        break;
      }
      default:
        reject("Unsupported workout block.", "Этот тип интервала пока не поддерживается.");
    }
  });
  function content(text) {
    if (path[1] === "sportType") sport += text;
    if (path[1] === "workout" && path.at(-1) !== "textevent" && text.trim()) {
      reject("Unexpected text in workout.", "Лишний текст в workout.");
    }
  }
  parser.on("text", content);
  parser.on("cdata", content);
  parser.on("closetag", () => {
    if (path.length === 2 && path[1] === "sportType" && sport.trim().toLowerCase() !== "bike") {
      reject("Only cycling is supported.", "Поддерживаются только велотренировки.");
    }
    path.pop();
  });
  parser.write(source).close();
  if (!steps.length) reject("Add intervals inside workout.", "Добавьте интервалы в workout.");
  return { steps, total: steps.reduce((sum, step) => sum + step.seconds, 0) };
}

function clock(seconds) {
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

// Only computed numbers and fixed labels reach the webview. No source XML is embedded.
function render({ steps, total }, lang) {
  const ru = lang === "ru";
  const title = ru ? "Велотренировка" : "Cycling workout";
  const free = ru ? "Свободно" : "Free ride";
  const max = Math.max(1, ...steps.flatMap(step => [step.from, step.to]));
  const y = power => 100 - 100 * power / max;
  const pct = power => Math.round(power * 1000) / 10 + "%";
  let elapsed = 0;
  const chart = [];
  const rows = steps.map(({ seconds, from, to }, index) => {
    const start = elapsed;
    elapsed += seconds;
    const x = start * 1000 / total;
    const end = elapsed * 1000 / total;
    let power = free;
    if (from === null) {
      chart.push(`<rect x="${x}" y="0" width="${end - x}" height="100" fill="currentColor" opacity=".15"/>`);
    } else {
      chart.push(`<polygon points="${x},100 ${x},${y(from)} ${end},${y(to)} ${end},100"/>`);
      power = from === to ? pct(from) : pct(from) + " → " + pct(to);
    }
    return `<tr><td>${index + 1}</td><td>${clock(start)}</td><td>${clock(seconds)}</td><td>${power}</td></tr>`;
  });
  return `<!doctype html><html lang="${ru ? "ru" : "en"}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>${title}</title>
<style>
body{padding:1.2rem;font-variant-numeric:tabular-nums;max-width:58rem;margin:auto}
h1{font-size:1.2rem}strong{font-size:1.6rem}
svg{display:block;margin:1rem 0;background:var(--vscode-textBlockQuote-background)}
polygon{fill:#f06e50;stroke:var(--vscode-editor-background);vector-effect:non-scaling-stroke}
table{width:100%;text-align:right;border-collapse:collapse}td,th{padding:.55rem .25rem}
tr{border-bottom:1px solid var(--vscode-panel-border)}
</style></head><body><h1>${title}</h1><strong>${clock(total)}</strong>
 · ${ru ? "мин:с · Интервалы" : "min:s · Intervals"} ${steps.length}
<svg width="100%" height="155" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true">${chart.join("")}</svg>
<table><thead><tr><th>#</th><th>${ru ? "Старт" : "Start"}</th><th>${ru ? "Длина" : "Duration"}</th><th>% FTP</th></tr></thead>
<tbody>${rows.join("")}</tbody></table></body></html>`;
}

module.exports = { analyze, render, failure, maxLength };
