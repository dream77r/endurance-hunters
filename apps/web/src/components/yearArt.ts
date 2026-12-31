import { patchUrl, type Format, type Scene } from "./awardArt";

export type YearPoster = {
  medals?: { scene: Scene; level: number; name: string; cumulative: boolean }[];
  rays?: number[]; year: number; months: number[]; labels: string[]; metrics: [string, string][];
  title: string; legend: string; note: string; night: boolean;
};

// A ridge with one summit per month. The plotted line and dots encode actual counts.
export async function drawYear(canvas: HTMLCanvasElement, data: YearPoster, format: Format, signature = "") {
  const images = await Promise.all((data.medals ?? []).map(async medal => {
    const img = new Image();
    img.src = patchUrl(medal.scene, medal.level);
    await img.decode();
    return img;
  }));
  canvas.width = 1080;
  canvas.height = format === "4x5" ? 1350 : 1920;
  const c = canvas.getContext("2d")!;
  const { night, months } = data;
  const ink = night ? "#071431" : "#220f2a";
  const accent = night ? "#81ffdf" : "#ffe692";
  const white = "#fffcf1";
  const pad = (canvas.height - 1350) / 2;
  c.translate(0, pad);
  const sky = c.createLinearGradient(0, -pad, 0, 795);
  [ink, night ? "#353790" : "#8b2d61", night ? "#00abc5" : "#ff644c", accent]
    .forEach((color, i) => sky.addColorStop([0, .48, .82, 1][i], color));
  c.fillStyle = data.rays || data.medals ? ink : sky;
  c.fillRect(0, -pad, 1080, canvas.height);
  function label(text: string, x: number, y: number, size: number, color = white, width = 940, mono = false) {
    c.font = mono ? '700 ' + size + 'px "JetBrains Mono", monospace' : '900 ' + size + 'px Arial, sans-serif';
    c.textAlign = "center";
    c.fillStyle = color;
    c.fillText(text, x, y, width);
  }
  for (let i = 1; i <= 210; i++) {
    c.fillStyle = "rgba(255,255,255,.45)";
    c.fillRect(540 + Math.sin(i * 17) * 535, (i * 173 % (570 + pad)) - pad, i % 4, i % 4);
  }
  if (pad && data.rays) {
    c.fillStyle = "rgba(255,255,255,.17)";
    for (let i = 0; i < 110; i++) c.fillRect((i * 71) % 1080, 1380 + i * 19 % 252, 2, 2);
  }
  label("E N D U R A N C E   /   H U N T E R S", 540, 82, 28, white, 935, true);
  if (data.medals) {
    label(String(data.year), 540, 297, 118);
    const cols = Math.max(1, Math.ceil(Math.sqrt(images.length * 1.55)));
    const rows = Math.ceil(images.length / cols);
    const w = Math.min(930 / cols, 590 / rows, 400);
    const size = w * .67;
    const fontSize = Math.min(w * .13, 30);
    images.forEach((img, i) => {
      const row = Math.floor(i / cols);
      const inRow = Math.min(cols, images.length - row * cols);
      const x = 540 + (i % cols - (inRow - 1) / 2) * w;
      const y = 625 + (row - (rows - 1) / 2) * w;
      c.drawImage(img, x - size / 2, y - w * .49, size, size);
      const medal = data.medals![i];
      const text = (medal.cumulative ? "Σ " : "") + medal.name;
      c.font = '900 ' + fontSize + 'px Arial, sans-serif';
      const maxWidth = w * .93;
      const measure = (s: string) => c.measureText(s).width;
      // Split long captions at the most balanced word boundary before scaling.
      let lines = [text];
      let widest = measure(text);
      if (widest > maxWidth) {
        for (const match of text.matchAll(/ /g)) {
          const pair = [text.slice(0, match.index), text.slice(match.index + 1)];
          const width = Math.max(...pair.map(measure));
          if (width < widest) {
            lines = pair;
            widest = width;
          }
        }
      }
      const font = fontSize * Math.min(1, maxWidth / widest);
      lines.forEach((line, index) => label(line, x, y + w * .33 + index * font * 1.08, font, white, maxWidth));
    });
  } else if (data.rays) {
    // Clockwise from January 1. Rest days are short ticks, active days get longer rays.
    const days = data.rays;
    c.save();
    c.translate(540, 581);
    const glow = c.createRadialGradient(0, 0, 125, 0, 0, 423);
    glow.addColorStop(0, ink);
    glow.addColorStop(.25, night ? "#2254a6" : "#af265d");
    glow.addColorStop(1, ink);
    c.fillStyle = glow;
    c.beginPath();
    c.arc(0, 0, 423, 0, Math.PI * 2);
    c.fill();
    const ray = c.createLinearGradient(0, -165, 0, -350);
    ray.addColorStop(0, night ? "#00c1f6" : "#ff4b68");
    ray.addColorStop(1, accent);
    const step = 2 * Math.PI / days.length;
    for (let i = 0; i < days.length; i++) {
      const day = new Date(Date.UTC(data.year, 0, i + 1));
      c.save();
      c.rotate(i * step);
      c.fillStyle = days[i] ? ray : "#ffffff45";
      const length = days[i] ? 105 + Math.min(3, days[i] - 1) * 18 : 17;
      c.fillRect(-1.25, -165, 2.5, -length);
      if (day.getUTCDate() === 1) {
        c.fillStyle = white;
        c.fillRect(-1, -348, 2, -11);
      }
      c.restore();
      if (day.getUTCDate() === 15) {
        label(data.labels[day.getUTCMonth()], 352 * Math.sin(i * step),
          8 - 352 * Math.cos(i * step), 24, accent, 76, true);
      }
    }
    label(String(data.year), 0, 39, 106, white, 275);
    c.restore();
  } else {
    label(String(data.year), 540, 455, 360);
    c.fillStyle = accent;
    c.beginPath();
    c.arc(782, 583, 111, 0, Math.PI * 2);
    c.fill();
    const high = Math.max(1, ...months);
    const points = months.map((v, i) => ({ x: 78 + i * 84, y: 790 - 260 * v / high }));
    function ridge(offset: number, color: string, shade: string) {
      c.fillStyle = color;
      c.beginPath();
      c.moveTo(-10, 810 + offset);
      points.forEach(({ x, y }, i) => {
        const prev = points[i - 1]?.y ?? 730;
        const valley = Math.max(y, prev) + (months[i] ? 42 : 0);
        c.lineTo(x - 47, valley + offset);
        c.lineTo(x, y + offset);
      });
      c.lineTo(1100, 812 + offset);
      c.lineTo(1100, 1700);
      c.lineTo(-10, 1700);
      c.fill();
      points.forEach(({ x, y }, i) => {
        if (!months[i]) return;
        c.fillStyle = shade;
        c.beginPath();
        c.moveTo(x, y + offset);
        c.lineTo(x - 47, Math.max(y, points[i-1]?.y ?? 730) + offset + 42);
        c.lineTo(x - 13, y + offset + 37);
        c.lineTo(x - 20, y + offset + 66);
        c.fill();
      });
    }
    ridge(0, night ? "#365294" : "#a73851", night ? "#94e8ed" : "#ffc878");
    ridge(62, night ? "#193271" : "#611e41", night ? "#4477c1" : "#c3434e");
    ridge(130, ink, night ? "#163561" : "#441839");
    c.lineWidth = 3;
    c.strokeStyle = white;
    c.beginPath();
    points.forEach(({ x, y }) => c.lineTo(x, y));
    c.stroke();
    points.forEach(({ x, y }, i) => {
      c.fillStyle = ink;
      c.beginPath();
      c.arc(x, y, 8, 0, 2 * Math.PI);
      c.fill();
      c.stroke();
      label(String(months[i]), x, 897, 31, white, 79);
      label(data.labels[i], x, 934, 24, white, 76, true);
    });
  }
  label(data.title.toUpperCase(), 540, 177, 47, accent, 940, true);
  label(data.legend, 540, 983, 27, accent, 940, true);
  data.metrics.forEach(([value, name], i) => {
    const x = 180 + i * 360;
    label(value, x, 1110, 76, white, 315);
    label(name.toUpperCase(), x, 1162, 28, accent, 315, true);
  });
  label(data.note, 540, 1217, 24, white, 940, true);
  label([signature, "endurance-hunters.org"].filter(Boolean).join("  /  "), 540, 1290, 32, white, 940, true);
}
