import { drawBrandMark } from "../../components/BrandMark";
import type { Summary } from "./model";

function elapsed(time: number) {
  const hours = Math.floor(time / 3600);
  const minutes = String(Math.floor(time / 60) % 60).padStart(2, "0");
  return hours + ":" + minutes + ":" + String(time % 60).padStart(2, "0");
}


type Line = { sport: Summary["items"][number]["sport"]; name: string; distance: string; detail: string };
export type Card = {
  title: string;
  date: string;
  hero: string;
  description: string;
  lines: Line[];
};

export function cardText(summary: Summary, title: string, date: string, language: string, label: (key: string) => string, race = false): Card {
  const km = (value: number) => value.toLocaleString(language, { maximumFractionDigits: 3 }) + " " + label("km");
  const lines = summary.items.map(({ sport, km: actual, target, time }) => ({
    sport, name: label(sport),
    distance: target ? label("goal") + " " + km(target) : km(actual!),
    detail: target
      ? actual === null ? "" : label("done") + " " + km(actual)
      : time ? elapsed(time) : "",
  }));
  const { target, time, km: actual } = summary;
  const hero = km(target ?? actual!);
  const descriptor = race ? label("raceTotal") : target ? label("goal") : label("total");
  const comparison = target && actual !== null ? label("done") + " " + km(actual) : "";
  const description = [descriptor, comparison, time ? elapsed(time) : ""].filter(Boolean).join("  /  ");
  return { title, date, hero, description, lines };
}

// The exported poster keeps the same colours in both interface themes.
export function drawCard(canvas: HTMLCanvasElement, card: Card) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  const ink = "#22232B";
  const paper = "#F4F4F7";
  const salmon = "#F06E50";
  const accent = { run: salmon, bike: "#C87D28", swim: "#3B7499" };
  const text = (value: string, x: number, y: number, size: number, width: number, color = paper, right = false) => {
    ctx.font = '700 ' + size + 'px "JetBrains Mono", monospace';
    const measured = ctx.measureText(value).width;
    if (measured > width) ctx.font = '700 ' + Math.floor(size * width / measured) + 'px "JetBrains Mono", monospace';
    ctx.fillStyle = color;
    ctx.textAlign = right ? "right" : "left";
    ctx.fillText(value, x, y);
  };
  ctx.fillStyle = ink;
  ctx.fillRect(0, 0, 1080, 1080);
  drawBrandMark(ctx, 64, 58, 46, paper, salmon);
  text("Endurance Hunters", 124, 92, 35, 572);
  text(card.date, 1016, 92, 30, 300, paper, true);
  text(card.title, 64, 224, 58, 952, salmon);
  text(card.hero, 56, 398, 160, 950);
  text(card.description, 64, 480, 39, 952);
  // Decorative climbing profile separates the headline from discipline rows.
  ctx.strokeStyle = salmon;
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(0, 584);
  for (const [x, y] of [[350, 584], [486, 554], [570, 569], [698, 520], [783, 549], [905, 493], [1080, 539]]) {
    ctx.lineTo(x, y);
  }
  ctx.stroke();
  const spacing = 306 / card.lines.length;
  card.lines.forEach((line, index) => {
    const y = 618 + (index + 0.5) * spacing;
    ctx.fillStyle = accent[line.sport];
    ctx.fillRect(64, y - 22, 10, 42);
    text(line.name, 94, y + 12, 36, 228);
    text(line.distance, 670, y + 12, 36, 320, paper, true);
    text(line.detail, 1016, y + 12, 36, 315, paper, true);
  });
  ctx.fillStyle = "#585A66";
  ctx.fillRect(64, 950, 952, 2);
  text("endurance-hunters.ru/tools", 64, 1023, 32, 952);
  return true;
}
