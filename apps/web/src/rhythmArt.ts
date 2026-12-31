/** Original mobile-friendly vertical poster for the active-days challenge. */

import { rhythmBadgeUrl } from "./rhythm";

export type RhythmPosterLevel = {
  days: number;
  name: string;
  threshold: string;
  reward: string;
};

export type RhythmPosterData = {
  locale: string;
  kicker: string;
  title: string;
  dates: string;
  headline: string;
  rule: string;
  levels: RhythmPosterLevel[];
  cta: string;
  url: string;
  localLabel: string;
  privacy: string;
  footer: string;
};

function fitFont(ctx: CanvasRenderingContext2D, text: string, maxWidth: number, start: number) {
  let size = start;
  do {
    ctx.font = `800 ${size}px "JetBrains Mono", ui-monospace, monospace`;
    if (ctx.measureText(text).width <= maxWidth) return size;
    size -= 2;
  } while (size > 20);
  return size;
}

function wrapLines(
  ctx: CanvasRenderingContext2D, text: string, maxWidth: number, startSize: number,
) {
  let size = startSize;
  let words = text.split(/\s+/).filter(Boolean);
  for (let attempt = 0; attempt < 8; attempt++) {
    ctx.font = `400 ${size}px "JetBrains Mono", ui-monospace, monospace`;
    const lines: string[] = [];
    let line = "";
    for (const word of words) {
      const next = line ? line + " " + word : word;
      if (line && ctx.measureText(next).width > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = next;
      }
    }
    if (line) lines.push(line);
    if (lines.length <= 2 || size <= 18) return { lines, size };
    size -= 2;
    words = text.split(/\s+/).filter(Boolean);
  }
  return { lines: [text], size };
}

function rounded(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

async function loadImage(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

export async function drawRhythmPoster(
  canvas: HTMLCanvasElement, data: RhythmPosterData,
): Promise<void> {
  canvas.width = 1080;
  canvas.height = 1920;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  const width = canvas.width;
  const height = canvas.height;
  const mono = '"JetBrains Mono", ui-monospace, monospace';

  const background = ctx.createLinearGradient(0, 0, 0, height);
  background.addColorStop(0, "#17181D");
  background.addColorStop(0.56, "#22232B");
  background.addColorStop(1, "#1B1C23");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, width, height);

  const glow = ctx.createRadialGradient(930, 120, 10, 930, 120, 460);
  glow.addColorStop(0, "rgba(240,110,80,.34)");
  glow.addColorStop(1, "rgba(240,110,80,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, 760);

  // Quiet rhythm contour lines; our own geometry, no external artwork.
  ctx.strokeStyle = "rgba(240,110,80,.16)";
  ctx.lineWidth = 2;
  for (let row = 0; row < 7; row++) {
    ctx.beginPath();
    for (let x = 0; x <= width; x += 20) {
      const y = 1010 + row * 34 + Math.sin(x / 76 + row * 0.7) * 24;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  ctx.fillStyle = "#F06E50";
  rounded(ctx, 80, 78, 58, 8, 4);
  ctx.fill();

  ctx.textAlign = "left";
  ctx.fillStyle = "#8A8C99";
  ctx.font = `600 24px ${mono}`;
  ctx.fillText(data.kicker.toUpperCase(), 80, 144);

  ctx.fillStyle = "#F6F6F9";
  const titleSize = fitFont(ctx, data.title, 920, 104);
  ctx.font = `800 ${titleSize}px ${mono}`;
  ctx.fillText(data.title, 76, 276);

  ctx.fillStyle = "#F06E50";
  ctx.font = `700 36px ${mono}`;
  ctx.fillText(data.dates, 80, 352);

  ctx.fillStyle = "#F6F6F9";
  ctx.font = `800 40px ${mono}`;
  ctx.fillText(data.headline, 80, 448);

  const rule = wrapLines(ctx, data.rule, 900, 26);
  ctx.fillStyle = "#B7B9C5";
  ctx.font = `400 ${rule.size}px ${mono}`;
  rule.lines.forEach((line, index) => ctx.fillText(line, 80, 506 + index * 36));

  const badges = await Promise.all(data.levels.map(level => loadImage(rhythmBadgeUrl(level.days))));
  const cardY = 646;
  const cardHeight = 204;
  const gap = 24;
  data.levels.forEach((level, index) => {
    const y = cardY + index * (cardHeight + gap);
    ctx.fillStyle = "rgba(255,255,255,.055)";
    rounded(ctx, 80, y, 920, cardHeight, 30);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.10)";
    ctx.lineWidth = 2;
    rounded(ctx, 80, y, 920, cardHeight, 30);
    ctx.stroke();
    ctx.drawImage(badges[index], 106, y + 24, 156, 156);
    ctx.textAlign = "left";
    ctx.fillStyle = "#F6F6F9";
    ctx.font = `700 40px ${mono}`;
    ctx.fillText(level.name, 304, y + 78);
    ctx.fillStyle = "#F06E50";
    ctx.font = `700 28px ${mono}`;
    ctx.fillText(level.threshold, 304, y + 124);
    ctx.fillStyle = "#B7B9C5";
    ctx.font = `400 22px ${mono}`;
    ctx.fillText(level.reward, 304, y + 164);
  });

  const ctaY = cardY + 3 * cardHeight + 2 * gap + 46;
  ctx.fillStyle = "#F06E50";
  rounded(ctx, 80, ctaY, 920, 106, 28);
  ctx.fill();
  ctx.textAlign = "center";
  ctx.fillStyle = "#FFFFFF";
  ctx.font = `700 40px ${mono}`;
  ctx.fillText(data.cta + " →", width / 2, ctaY + 67);

  ctx.fillStyle = "#B7B9C5";
  const urlText = data.localLabel ? data.url + "  ·  " + data.localLabel : data.url;
  const urlSize = fitFont(ctx, urlText, 880, 25);
  ctx.font = `500 ${urlSize}px ${mono}`;
  ctx.fillText(urlText, width / 2, ctaY + 166);

  ctx.textAlign = "left";
  const privacy = wrapLines(ctx, data.privacy, 920, 23);
  ctx.fillStyle = "#8A8C99";
  ctx.font = `400 ${privacy.size}px ${mono}`;
  const privacyY = ctaY + 224;
  privacy.lines.slice(0, 2).forEach((line, index) => ctx.fillText(line, 80, privacyY + index * 32));

  ctx.fillStyle = "#585A66";
  ctx.font = `500 22px ${mono}`;
  ctx.fillText(data.footer, 80, 1864);
}

export async function renderRhythmPoster(data: RhythmPosterData): Promise<Blob> {
  const canvas = document.createElement("canvas");
  await document.fonts?.ready;
  await drawRhythmPoster(canvas, data);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Could not render poster")), "image/png");
  });
}
