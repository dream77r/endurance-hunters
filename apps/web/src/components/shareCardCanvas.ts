/**
 * Pure Canvas2D renderer for Endurance Hunters social share cards.
 *
 * All rendering stays local in the browser: user photos are never uploaded.
 * Missing metrics are omitted instead of being replaced with zeros.
 */

import type { Activity, PeriodRecoverySummary } from "../api";
import { iconPathsForSport } from "./StatsIcons";
import type { SportGroup } from "../analyticsCards";
import {
  formatDeltaPct,
  formatPeriodShortDuration,
  type PeriodSummaryModel,
  type SharePeriodKind,
} from "../periodStats";

export type ShareCardFormat = "story" | "post";
export const PROJECT_URL = "https://endurance-hunters.org/";
export type ShareCardTheme = "clean" | "journal" | "dark" | "photo";
export const performanceKeys = ["averagePower", "normalizedPower", "ftpPercent", "stress", "trainingLoad"] as const;
export const morningKeys = ["sleepTime", "hrv", "restingPulse", "battery", "sleepScore"] as const;
export type ExtraMetric = typeof performanceKeys[number];
type MorningMetric = typeof morningKeys[number];
export type CardMetrics = Partial<Record<ExtraMetric | MorningMetric, {
  label: string; value: string; unit: string;
}>>;
export type ShareCardHero = ExtraMetric | "distance" | "duration" | "rate" | "rpe";

export type ShareCardLabels = {
  brand: string;
  sportLabel: string;
  duration: string;
  pace: string;
  speed: string;
  rpe: string;
  unitKm: string;
  unitKmh: string;
  unitMinKm: string;
  unitMin100m: string;
};

export type ShareCardFields = Record<ExtraMetric | MorningMetric, boolean> & {
  distance: boolean;
  duration: boolean;
  rate: boolean;
  rpe: boolean;
  date: boolean;
  title: boolean;
};

export const DEFAULT_SHARE_FIELDS: ShareCardFields = {
  averagePower: true,
  normalizedPower: true,
  ftpPercent: false,
  stress: true,
  trainingLoad: false,
  sleepTime: false,
  hrv: false,
  restingPulse: false,
  battery: false,
  sleepScore: false,
  distance: true,
  duration: true,
  rate: true,
  rpe: true,
  date: true,
  title: true,
};

export type ShareCardOptions = {
  activity: Activity;
  format: ShareCardFormat;
  theme: ShareCardTheme;
  title: string;
  dateLabel: string;
  photo: HTMLImageElement | null;
  labels: ShareCardLabels;
  fields: ShareCardFields;
  hero?: ShareCardHero;
  columns?: "auto" | 2 | 3;
  numberScale?: number;
  includeLink?: boolean;
  metrics?: CardMetrics;
};

export const SHARE_CARD_SIZES: Record<ShareCardFormat, { width: number; height: number }> = {
  story: { width: 1080, height: 1920 },
  post: { width: 1080, height: 1350 },
};

const FONT_STACK = '"JetBrains Mono", monospace';

// Canvas maxWidth condenses glyphs horizontally. Fit the actual font instead.
function drawFitted(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, width: number) {
  const measured = ctx.measureText(text).width;
  if (measured > width) {
    ctx.font = ctx.font.replace(/[\d.]+px/, px =>
      Math.floor(parseFloat(px) * width / measured) + "px");
  }
  ctx.fillText(text, x, y);
}

export function formatShareDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function formatShareDistanceKm(distanceM: number): string {
  const km = distanceM / 1000;
  if (km >= 100) return km.toFixed(0);
  if (km >= 10) return km.toFixed(1);
  return km.toFixed(2);
}

export function computeSecondaryRate(
  sport: string,
  distanceM: number | null,
  durationSec: number | null,
  labels: ShareCardLabels,
): { label: string; value: string } | null {
  if (distanceM == null || durationSec == null || distanceM <= 0 || durationSec <= 0) {
    return null;
  }
  const normalized = sport.toLowerCase();
  if (normalized.includes("swim")) {
    const secPer100 = durationSec / (distanceM / 100);
    const m = Math.floor(secPer100 / 60);
    const s = Math.round(secPer100 % 60);
    const mm = s === 60 ? m + 1 : m;
    const ss = s === 60 ? 0 : s;
    return { label: labels.pace, value: `${mm}:${String(ss).padStart(2, "0")} ${labels.unitMin100m}` };
  }
  if (normalized.includes("ride") || normalized.includes("bike") || normalized.includes("cycl")) {
    const kmh = (distanceM / 1000) / (durationSec / 3600);
    return { label: labels.speed, value: `${kmh.toFixed(1)} ${labels.unitKmh}` };
  }
  if (normalized.includes("ski") || normalized.includes("row")) {
    const kmh = (distanceM / 1000) / (durationSec / 3600);
    return { label: labels.speed, value: `${kmh.toFixed(1)} ${labels.unitKmh}` };
  }
  if (normalized.includes("run") || normalized.includes("walk") || normalized.includes("hike")) {
    const secPerKm = durationSec / (distanceM / 1000);
    const m = Math.floor(secPerKm / 60);
    const s = Math.round(secPerKm % 60);
    const mm = s === 60 ? m + 1 : m;
    const ss = s === 60 ? 0 : s;
    return { label: labels.pace, value: `${mm}:${String(ss).padStart(2, "0")} ${labels.unitMinKm}` };
  }
  return null;
}

function roundRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const imgRatio = image.naturalWidth / Math.max(1, image.naturalHeight);
  const boxRatio = w / Math.max(1, h);
  let sx = 0;
  let sy = 0;
  let sw = image.naturalWidth;
  let sh = image.naturalHeight;
  if (imgRatio > boxRatio) {
    sw = sh * boxRatio;
    sx = (image.naturalWidth - sw) / 2;
  } else {
    sh = sw / boxRatio;
    sy = (image.naturalHeight - sh) / 2;
  }
  ctx.drawImage(image, sx, sy, sw, sh, x, y, w, h);
}

function drawMountainMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  color: string,
): void {
  const scale = size / 32;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.beginPath();
  ctx.moveTo(2, 21);
  ctx.lineTo(13, 4);
  ctx.lineTo(18, 12);
  ctx.moveTo(10, 21);
  ctx.lineTo(21, 4);
  ctx.lineTo(30, 21);
  ctx.lineTo(17, 21);
  ctx.lineTo(21, 15);
  ctx.strokeStyle = color;
  ctx.lineWidth = 3.2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.restore();
}

function drawTopoRings(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  colorCoral: string,
  colorInk: string,
): void {
  ctx.save();
  const rings = [
    { rx: 190, ry: 120, color: colorCoral, alpha: 0.24 },
    { rx: 280, ry: 185, color: colorCoral, alpha: 0.16 },
    { rx: 380, ry: 255, color: colorInk, alpha: 0.11 },
    { rx: 490, ry: 335, color: colorInk, alpha: 0.08 },
  ];
  for (const ring of rings) {
    ctx.beginPath();
    ctx.ellipse(cx, cy, ring.rx, ring.ry, -0.22, 0, Math.PI * 2);
    ctx.strokeStyle = ring.color;
    ctx.globalAlpha = ring.alpha;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  ctx.restore();
}

function buildMetricItems(
  activity: Activity,
  labels: ShareCardLabels,
  fields: ShareCardFields,
  heroKey: ShareCardHero | null,
): Array<{ label: string; value: string }> {
  const items: Array<{ label: string; value: string }> = [];
  if (fields.distance && heroKey !== "distance" && activity.distance_m != null && activity.distance_m > 0) {
    items.push({
      label: labels.unitKm.toUpperCase(),
      value: `${formatShareDistanceKm(activity.distance_m)} ${labels.unitKm}`,
    });
  }
  if (fields.duration && heroKey !== "duration" && activity.duration_sec != null && activity.duration_sec > 0) {
    items.push({ label: labels.duration, value: formatShareDuration(activity.duration_sec) });
  }
  if (fields.rate && heroKey !== "rate") {
    const rate = computeSecondaryRate(activity.sport, activity.distance_m, activity.duration_sec, labels);
    if (rate) items.push(rate);
  }
  if (fields.rpe && heroKey !== "rpe" && activity.rpe != null) {
    items.push({ label: labels.rpe, value: `${activity.rpe}/10` });
  }
  return items;
}

function heroMetricForKey(
  key: ShareCardHero,
  activity: Activity,
  labels: ShareCardLabels,
  fields: ShareCardFields,
): { key: ShareCardHero; value: string; unit: string } | null {
  if (key === "distance" && fields.distance && activity.distance_m != null && activity.distance_m > 0) {
    return { key, value: formatShareDistanceKm(activity.distance_m), unit: labels.unitKm };
  }
  if (key === "duration" && fields.duration && activity.duration_sec != null && activity.duration_sec > 0) {
    return { key, value: formatShareDuration(activity.duration_sec), unit: "" };
  }
  if (key === "rate" && fields.rate) {
    const rate = computeSecondaryRate(activity.sport, activity.distance_m, activity.duration_sec, labels);
    if (rate) {
      const [val, ...rest] = rate.value.split(" ");
      return { key, value: val, unit: rest.join(" ") };
    }
  }
  if (key === "rpe" && fields.rpe && activity.rpe != null) {
    return { key, value: `${activity.rpe}`, unit: "/10" };
  }
  return null;
}

function layoutMetrics(options: ShareCardOptions) {
  const { activity, labels, fields, hero: preferred, metrics = {}, numberScale = 1 } = options;
  const order: ShareCardHero[] = ["distance", "duration", "rate", "rpe",
    ...performanceKeys];
  if (preferred) order.unshift(preferred);
  let hero = null;
  for (const key of order) {
    if (!fields[key]) continue;
    if (key !== "distance" && key !== "duration" && key !== "rate" && key !== "rpe") {
      const metric = metrics[key];
      if (metric) hero = { key, value: metric.value, unit: metric.unit, label: metric.label };
    } else {
      hero = heroMetricForKey(key, activity, labels, fields);
    }
    if (hero) break;
  }
  const items = buildMetricItems(activity, labels, fields, hero?.key ?? null);
  for (const key of Object.keys(metrics) as (keyof CardMetrics)[]) {
    const metric = metrics[key];
    if (metric && fields[key] && key !== hero?.key) {
      items.push({ label: key === "normalizedPower" ? "NP" : metric.label, value: (metric.value + " " + metric.unit).trim() });
    }
  }
  const preferredColumns = !options.columns || options.columns === "auto"
    ? (numberScale > 1 || items.length <= 4 ? 2 : 3) : options.columns;
  const columns = Math.min(preferredColumns, Math.max(1, items.length));
  const rows = Math.max(1, Math.ceil(items.length / columns));
  const height = SHARE_CARD_SIZES[options.format].height;
  // Reserve the headline above the metrics and the URL below the last row.
  const step = Math.min(116 + Math.max(0, numberScale - 1) * 40, (height - 690) / rows);
  const ruleY = height - 140 - rows * step;
  return { hero, items, columns, step, ruleY };
}

function drawNumber(
  ctx: CanvasRenderingContext2D, hero: { value: string; unit: string },
  x: number, y: number, width: number, size: number, scale: number,
  colors: { value: string; unit: string; unitWeight?: string },
) {
  const unit = hero.unit;
  const unitFont = (colors.unitWeight ?? "800 ") + Math.round(50 * scale) + "px " + FONT_STACK;
  ctx.font = unitFont;
  const available = width - (unit ? ctx.measureText(unit).width + 18 : 0);
  ctx.font = `800 ${Math.round(size * scale)}px ${FONT_STACK}`;
  ctx.fillStyle = colors.value;
  drawFitted(ctx, hero.value, x, y, available);
  if (unit) {
    const valueWidth = Math.min(ctx.measureText(hero.value).width, available);
    ctx.font = unitFont;
    ctx.fillStyle = colors.unit;
    ctx.fillText(unit, x + valueWidth + 18, y);
  }
}

type SurfacePalette = {
  bg: string;
  card: string;
  track: string;
  border: string;
  ink: string;
  inkMuted: string;
  accent: string;
  accentSoft: string;
  link: string;
  isDark: boolean;
};

function paletteForTheme(theme: ShareCardTheme): SurfacePalette {
  if (theme === "clean") {
    return {
      bg: "#ffffff",
      card: "#f4f4f7",
      track: "#eaeaf0",
      border: "#eaeaef",
      ink: "#22232b",
      inkMuted: "#585a66",
      accent: "#f06e50",
      accentSoft: "#fdedec",
      link: "#d85639",
      isDark: false,
    };
  }
  if (theme === "dark") {
    return {
      bg: "#17181d",
      card: "#22232b",
      track: "#2c2e39",
      border: "rgba(255,255,255,0.12)",
      ink: "#f6f6f9",
      inkMuted: "#9c9eae",
      accent: "#f06e50",
      accentSoft: "rgba(240,110,80,0.18)",
      link: "#ff8a6b",
      isDark: true,
    };
  }
  if (theme === "photo") {
    return {
      bg: "#14181e",
      card: "rgba(18,20,26,0.58)",
      track: "rgba(255,255,255,0.18)",
      border: "rgba(255,255,255,0.22)",
      ink: "#ffffff",
      inkMuted: "rgba(255,255,255,0.74)",
      accent: "#f06e50",
      accentSoft: "rgba(240,110,80,0.26)",
      link: "#ffffff",
      isDark: true,
    };
  }
  return {
    bg: "#f3ede2",
    card: "#faf6ee",
    track: "#e4dccf",
    border: "rgba(27,25,22,0.12)",
    ink: "#1b1916",
    inkMuted: "#736b5f",
    accent: "#c05436",
    accentSoft: "rgba(192,84,54,0.12)",
    link: "#a64127",
    isDark: false,
  };
}

function drawJournalTheme(ctx: CanvasRenderingContext2D, options: ShareCardOptions, width: number, height: number): void {
  const { title, dateLabel, photo, labels, fields } = options;
  const pal = paletteForTheme(options.theme);
  const scale = options.numberScale ?? 1;
  const isStory = options.format === "story";
  const pad = 76;

  // Archival paper or dark editorial background
  ctx.fillStyle = pal.bg;
  ctx.fillRect(0, 0, width, height);

  // Subtle topographic accent rings in upper-right
  drawTopoRings(ctx, width - 90, isStory ? 280 : 210, pal.accent, pal.ink);

  // Header: EH crest + stamp date badge
  drawMountainMark(ctx, pad, pad - 6, 48, pal.accent);
  ctx.fillStyle = pal.ink;
  ctx.font = `700 32px ${FONT_STACK}`;
  ctx.textBaseline = "middle";
  ctx.fillText(labels.brand, pad + 64, pad + 18);

  if (fields.date && dateLabel) {
    ctx.font = `700 26px ${FONT_STACK}`;
    const stampText = dateLabel.toUpperCase();
    const tw = ctx.measureText(stampText).width;
    const sw = tw + 36;
    const sh = 50;
    const sx = width - pad - sw;
    const sy = pad - 7;
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 3.5;
    roundRectPath(ctx, sx, sy, sw, sh, 10);
    ctx.stroke();
    ctx.fillStyle = pal.accent;
    ctx.fillText(stampText, sx + 18, sy + sh / 2 + 1);
  }

  // Title + sport kicker
  const titleY = pad + 128;
  ctx.fillStyle = pal.accent;
  ctx.font = `700 28px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  ctx.fillText(labels.sportLabel.toUpperCase(), pad, titleY - 40);

  if (fields.title && title) {
    ctx.fillStyle = pal.ink;
    ctx.font = `800 ${isStory ? 66 : 58}px ${FONT_STACK}`;
    drawFitted(ctx, title.slice(0, 32), pad, titleY, width - 2 * pad);
  }

  // Optional rounded photo block (warm editorial frame)
  const { hero, items, columns, step, ruleY } = layoutMetrics(options);
  const photoTop = titleY + (fields.title && title ? (isStory ? 112 : 96) : 24);
  const photoBottom = ruleY - (hero ? 110 + 136 * scale : 32);
  const photoH = photoBottom - photoTop;

  if (photo && photoH > 220) {
    ctx.save();
    roundRectPath(ctx, pad, photoTop, width - pad * 2, photoH, 34);
    ctx.clip();
    drawImageCover(ctx, photo, pad, photoTop, width - pad * 2, photoH);
    // Subtle bottom shadow for clean polish
    const scrim = ctx.createLinearGradient(0, photoBottom - 160, 0, photoBottom);
    scrim.addColorStop(0, "rgba(27,25,22,0)");
    scrim.addColorStop(1, "rgba(27,25,22,0.22)");
    ctx.fillStyle = scrim;
    ctx.fillRect(pad, photoBottom - 160, width - pad * 2, 160);
    ctx.restore();

    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 2;
    roundRectPath(ctx, pad, photoTop, width - pad * 2, photoH, 34);
    ctx.stroke();
  } else {
    // Editorial calm centerpiece without photo
    const midY = photoTop + photoH * 0.45;
    drawTopoRings(ctx, width / 2, midY, pal.accent, pal.ink);
  }

  // Hero metric above hairline rule
  if (hero) {
    if ("label" in hero) {
      ctx.fillStyle = pal.accent;
      ctx.font = `700 30px ${FONT_STACK}`;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(String(hero.label), pad, ruleY - 54 - 136 * scale);
    }
    ctx.textBaseline = "alphabetic";
    drawNumber(ctx, hero, pad, ruleY - 34, width - 2 * pad, isStory ? 164 : 148, scale, {
      value: pal.ink,
      unit: pal.accent,
    });
  }

  if (hero || items.length > 0) {
    // Bold editorial rule
    ctx.fillStyle = pal.isDark ? "rgba(255,255,255,0.24)" : pal.ink;
    ctx.fillRect(pad, ruleY, width - pad * 2, pal.isDark ? 3 : 5);
  }

  // Metrics strip
  if (items.length > 0) {
    const colW = (width - pad * 2) / columns;
    items.forEach((item, index) => {
      const ix = pad + (index % columns) * colW;
      const rowY = ruleY + Math.floor(index / columns) * step;
      ctx.fillStyle = pal.inkMuted;
      ctx.font = `600 26px ${FONT_STACK}`;
      ctx.textBaseline = "top";
      drawFitted(ctx, item.label, ix, rowY + step * 0.16, colW - 14);

      ctx.fillStyle = pal.ink;
      ctx.font = `800 ${Math.round(Math.min(42 * scale, step * 0.48))}px ${FONT_STACK}`;
      drawFitted(ctx, item.value, ix, rowY + step * 0.45, colW - 14);
    });
  }
}

function drawPhotoTheme(ctx: CanvasRenderingContext2D, options: ShareCardOptions, width: number, height: number): void {
  const { title, dateLabel, photo, labels, fields } = options;
  const scale = options.numberScale ?? 1;
  const isStory = options.format === "story";
  const pad = 76;

  if (photo) {
    drawImageCover(ctx, photo, 0, 0, width, height);
  } else {
    const bg = ctx.createLinearGradient(0, 0, width, height);
    bg.addColorStop(0, "#1d242c");
    bg.addColorStop(0.55, "#14181e");
    bg.addColorStop(1, "#0d0f14");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);
    drawTopoRings(ctx, width * 0.78, height * 0.24, "#f06e50", "#ffffff");
  }

  // Soft editorial top/bottom scrim for razor-sharp contrast over any photo
  const topScrim = ctx.createLinearGradient(0, 0, 0, 320);
  topScrim.addColorStop(0, "rgba(12,14,18,0.62)");
  topScrim.addColorStop(1, "rgba(12,14,18,0)");
  ctx.fillStyle = topScrim;
  ctx.fillRect(0, 0, width, 320);

  const bottomScrim = ctx.createLinearGradient(0, height * 0.48, 0, height);
  bottomScrim.addColorStop(0, "rgba(12,14,18,0)");
  bottomScrim.addColorStop(0.65, "rgba(12,14,18,0.62)");
  bottomScrim.addColorStop(1, "rgba(12,14,18,0.88)");
  ctx.fillStyle = bottomScrim;
  ctx.fillRect(0, height * 0.48, width, height * 0.52);

  // Header
  drawMountainMark(ctx, pad, pad - 6, 48, "#f06e50");
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.font = `700 26px ${FONT_STACK}`;
  ctx.textBaseline = "middle";
  ctx.fillText(labels.brand, pad + 64, pad + 18);

  if (fields.date && dateLabel) {
    ctx.fillStyle = "rgba(255,255,255,0.82)";
    ctx.font = `600 26px ${FONT_STACK}`;
    const dw = ctx.measureText(dateLabel.toUpperCase()).width;
    ctx.fillText(dateLabel.toUpperCase(), width - pad - dw, pad + 18);
  }

  // Bottom typography (pure Swiss overlay, no boxy card)
  const { hero, items, columns, step, ruleY } = layoutMetrics(options);

  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#f06e50";
  ctx.font = `700 28px ${FONT_STACK}`;
  const kicker = fields.title && title
    ? `${labels.sportLabel.toUpperCase()} · ${title.slice(0, 26)}`
    : labels.sportLabel.toUpperCase();
  const caption = hero && "label" in hero ? kicker + " · " + hero.label : kicker;
  drawFitted(ctx, caption, pad, hero ? ruleY - 58 - 152 * scale : ruleY - 40, width - 2 * pad);

  if (hero) {
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.35)";
    ctx.shadowBlur = 28;
    drawNumber(ctx, hero, pad, ruleY - 38, width - 2 * pad, isStory ? 184 : 164, scale, {
      value: "#ffffff",
      unit: "rgba(255,255,255,0.86)",
      unitWeight: "700 ",
    });
    ctx.restore();
  }

  if (hero || items.length > 0) {
    // Hairline rule
    ctx.fillStyle = "rgba(255,255,255,0.32)";
    ctx.fillRect(pad, ruleY, width - pad * 2, 2);
  }

  // Clean metrics row
  if (items.length > 0) {
    const colW = (width - pad * 2) / columns;
    items.forEach((item, index) => {
      const ix = pad + (index % columns) * colW;
      const rowY = ruleY + Math.floor(index / columns) * step;
      ctx.fillStyle = "rgba(255,255,255,0.68)";
      ctx.font = `600 26px ${FONT_STACK}`;
      ctx.textBaseline = "top";
      drawFitted(ctx, item.label, ix, rowY + step * 0.16, colW - 14);

      ctx.fillStyle = "#ffffff";
      ctx.font = `700 ${Math.round(Math.min(40 * scale, step * 0.48))}px ${FONT_STACK}`;
      drawFitted(ctx, item.value, ix, rowY + step * 0.45, colW - 14);
    });
  }
}

export function drawShareCard(canvas: HTMLCanvasElement, options: ShareCardOptions): void {
  const { width, height } = SHARE_CARD_SIZES[options.format];
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  ctx.clearRect(0, 0, width, height);
  ctx.letterSpacing = "0px";
  ctx.wordSpacing = "2px";
  ctx.fontKerning = "none";
  if (options.theme === "photo") {
    drawPhotoTheme(ctx, options, width, height);
  } else {
    drawJournalTheme(ctx, options, width, height);
  }
  if (options.includeLink) {
    const pal = paletteForTheme(options.theme);
    ctx.textBaseline = "alphabetic";
    ctx.font = `700 32px ${FONT_STACK}`;
    ctx.fillStyle = pal.link;
    ctx.fillText(new URL(PROJECT_URL).hostname, 76, height - 82);
  }
}

export type PeriodShareHero = "duration" | "distance" | "workouts" | "activeDays";
export type PeriodRhythmStyle = "bars" | "calendar";

export type PeriodShareFields = {
  duration: boolean;
  distance: boolean;
  workouts: boolean;
  activeDays: boolean;
  rhythm: boolean;
  sports: boolean;
  comparison: boolean;
  planFact: boolean;
  streak: boolean;
  sleepAvg: boolean;
  hrvAvg: boolean;
  restingHrAvg: boolean;
  stressAvg: boolean;
  date: boolean;
  title: boolean;
};

export const DEFAULT_PERIOD_SHARE_FIELDS: PeriodShareFields = {
  duration: true,
  distance: true,
  workouts: true,
  activeDays: true,
  rhythm: true,
  sports: true,
  comparison: true,
  planFact: true,
  streak: true,
  sleepAvg: true,
  hrvAvg: true,
  restingHrAvg: true,
  stressAvg: true,
  date: true,
  title: true,
};

export type PeriodShareLabels = {
  brand: string;
  kicker: string;
  duration: string;
  distance: string;
  workouts: string;
  activeDays: string;
  streak: string;
  comparisonPrev: string;
  planFact: string;
  sportsHeading: string;
  rhythmHeading: string;
  healthHeading: string;
  sleepAvg: string;
  hrvAvg: string;
  restingHrAvg: string;
  stressAvg: string;
  unitKm: string;
  unitHour: string;
  unitMin: string;
  unitDays: string;
  unitMs: string;
  unitBpm: string;
  sportNames: Record<SportGroup, string>;
  weekdaysShort: string[]; // 7 items Mon..Sun
};

export type PeriodShareCardOptions = {
  period: SharePeriodKind;
  summary: PeriodSummaryModel;
  recovery?: PeriodRecoverySummary | null;
  format: ShareCardFormat;
  theme: ShareCardTheme;
  title: string;
  photo: HTMLImageElement | null;
  labels: PeriodShareLabels;
  fields: PeriodShareFields;
  hero?: PeriodShareHero;
  rhythmStyle?: PeriodRhythmStyle;
  columns?: "auto" | 2 | 3;
  numberScale?: number;
  includeLink?: boolean;
};

function monoTone(pal: SurfacePalette, rank: number): string {
  if (rank === 0) return pal.accent;
  if (rank === 1) return pal.ink;
  if (rank === 2) return pal.inkMuted;
  return pal.isDark ? "rgba(255,255,255,0.36)" : "rgba(34,35,43,0.34)";
}

function barTone(pal: SurfacePalette, sessionIndex: number, isAccent: boolean): string {
  if (isAccent) {
    return sessionIndex === 0
      ? pal.accent
      : pal.isDark
        ? "rgba(240,110,80,0.52)"
        : "rgba(240,110,80,0.48)";
  }
  if (sessionIndex === 0) return pal.ink;
  if (sessionIndex === 1) return pal.inkMuted;
  return pal.isDark ? "rgba(255,255,255,0.36)" : "rgba(34,35,43,0.34)";
}

function formatHoursCompact(seconds: number): { value: string; unit: string } {
  const totalMin = Math.round(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return { value: `${m}`, unit: "m" };
  return { value: `${h}:${String(m).padStart(2, "0")}`, unit: "h" };
}

function periodHeroForKey(
  key: PeriodShareHero,
  summary: PeriodSummaryModel,
  labels: PeriodShareLabels,
  fields: PeriodShareFields,
): { key: PeriodShareHero; label: string; value: string; unit: string } | null {
  const { totals, bounds } = summary;
  if (key === "duration" && fields.duration && totals.totalDurationSec != null && totals.totalDurationSec > 0) {
    const compact = formatHoursCompact(totals.totalDurationSec);
    return {
      key,
      label: labels.duration,
      value: compact.value,
      unit: compact.unit === "h" ? labels.unitHour : labels.unitMin,
    };
  }
  if (key === "distance" && fields.distance && totals.totalDistanceM != null && totals.totalDistanceM > 0) {
    return {
      key,
      label: labels.distance,
      value: formatShareDistanceKm(totals.totalDistanceM),
      unit: labels.unitKm,
    };
  }
  if (key === "workouts" && fields.workouts && totals.activityCount > 0) {
    return {
      key,
      label: labels.workouts,
      value: String(totals.activityCount),
      unit: "",
    };
  }
  if (key === "activeDays" && fields.activeDays && totals.activeDays > 0) {
    return {
      key,
      label: labels.activeDays,
      value: `${totals.activeDays}/${bounds.days}`,
      unit: labels.unitDays,
    };
  }
  return null;
}

function buildPeriodMetrics(options: PeriodShareCardOptions) {
  const { summary, recovery, labels, fields, hero: preferred, numberScale = 1 } = options;
  const order: PeriodShareHero[] = ["duration", "distance", "workouts", "activeDays"];
  if (preferred) order.unshift(preferred);
  let hero: ReturnType<typeof periodHeroForKey> = null;
  for (const key of order) {
    hero = periodHeroForKey(key, summary, labels, fields);
    if (hero) break;
  }

  const items: Array<{ label: string; value: string }> = [];
  const { totals, bounds } = summary;
  if (fields.duration && hero?.key !== "duration" && totals.totalDurationSec != null && totals.totalDurationSec > 0) {
    items.push({
      label: labels.duration,
      value: formatPeriodShortDuration(totals.totalDurationSec, {
        hour: labels.unitHour,
        minute: labels.unitMin,
      }),
    });
  }
  if (fields.distance && hero?.key !== "distance" && totals.totalDistanceM != null && totals.totalDistanceM > 0) {
    items.push({
      label: labels.distance,
      value: `${formatShareDistanceKm(totals.totalDistanceM)} ${labels.unitKm}`,
    });
  }
  if (fields.workouts && hero?.key !== "workouts" && totals.activityCount > 0) {
    items.push({ label: labels.workouts, value: String(totals.activityCount) });
  }
  if (fields.activeDays && hero?.key !== "activeDays" && totals.activeDays > 0) {
    items.push({ label: labels.activeDays, value: `${totals.activeDays}/${bounds.days}` });
  }
  if (fields.streak && summary.bestStreakDays > 1) {
    items.push({ label: labels.streak, value: `${summary.bestStreakDays} ${labels.unitDays}` });
  }
  if (fields.planFact && recovery) {
    const plannedSec = recovery.planned_duration_sec ?? null;
    const plannedCount = recovery.planned_sessions ?? 0;
    const completedCount = recovery.completed_planned_sessions ?? 0;
    if (plannedSec != null && plannedSec > 0 && totals.totalDurationSec != null) {
      const pct = Math.round((totals.totalDurationSec / plannedSec) * 100);
      const planStr = formatPeriodShortDuration(plannedSec, {
        hour: labels.unitHour,
        minute: labels.unitMin,
      });
      items.push({ label: labels.planFact, value: `${pct}% (${planStr})` });
    } else if (plannedCount > 0) {
      items.push({ label: labels.planFact, value: `${completedCount}/${plannedCount}` });
    }
  }
  const preferredColumns = !options.columns || options.columns === "auto"
    ? (numberScale > 1.05 || items.length <= 4 ? 2 : 3)
    : options.columns;
  const columns = Math.min(preferredColumns, Math.max(1, items.length));
  const rows = items.length > 0 ? Math.ceil(items.length / columns) : 0;
  const height = SHARE_CARD_SIZES[options.format].height;
  const step = rows > 0 ? Math.min(108 + Math.max(0, numberScale - 1) * 30, 148) : 0;
  const ruleY = height - 135 - rows * step;
  return { hero, items, columns, step, ruleY };
}

type PeriodHealthItem = { label: string; value: string; range?: string };

function buildPeriodHealthItems(
  recovery: PeriodRecoverySummary | null | undefined,
  fields: PeriodShareFields,
  labels: PeriodShareLabels,
): PeriodHealthItem[] {
  if (!recovery) return [];
  const list: PeriodHealthItem[] = [];
  const sleepVal = recovery.sleep_minutes_median ?? recovery.sleep_minutes_avg;
  if (fields.sleepAvg && sleepVal != null && sleepVal > 0) {
    const total = Math.round(sleepVal);
    const range =
      recovery.sleep_minutes_min != null && recovery.sleep_minutes_max != null
        ? `${Math.floor(Math.round(recovery.sleep_minutes_min) / 60)}:${String(Math.round(recovery.sleep_minutes_min) % 60).padStart(2, "0")}–${Math.floor(Math.round(recovery.sleep_minutes_max) / 60)}:${String(Math.round(recovery.sleep_minutes_max) % 60).padStart(2, "0")}`
        : undefined;
    list.push({
      label: labels.sleepAvg,
      value: `${Math.floor(total / 60)}${labels.unitHour} ${total % 60}${labels.unitMin}`,
      range,
    });
  }
  const hrvVal = recovery.hrv_ms_median ?? recovery.hrv_ms_avg;
  if (fields.hrvAvg && hrvVal != null) {
    const range =
      recovery.hrv_ms_min != null && recovery.hrv_ms_max != null
        ? `${Math.round(recovery.hrv_ms_min)}–${Math.round(recovery.hrv_ms_max)}`
        : undefined;
    list.push({ label: labels.hrvAvg, value: `${Math.round(hrvVal)} ${labels.unitMs}`, range });
  }
  const rhrVal = recovery.resting_hr_median ?? recovery.resting_hr_avg;
  if (fields.restingHrAvg && rhrVal != null) {
    const range =
      recovery.resting_hr_min != null && recovery.resting_hr_max != null
        ? `${Math.round(recovery.resting_hr_min)}–${Math.round(recovery.resting_hr_max)}`
        : undefined;
    list.push({
      label: labels.restingHrAvg,
      value: `${Math.round(rhrVal)} ${labels.unitBpm}`,
      range,
    });
  }
  const stressVal = recovery.stress_median ?? recovery.stress_avg;
  if (fields.stressAvg && stressVal != null) {
    const range =
      recovery.stress_min != null && recovery.stress_max != null
        ? `${Math.round(recovery.stress_min)}–${Math.round(recovery.stress_max)}`
        : undefined;
    list.push({ label: labels.stressAvg, value: String(Math.round(stressVal)), range });
  }
  return list;
}

function drawHealthBlock(
  ctx: CanvasRenderingContext2D,
  healthItems: PeriodHealthItem[],
  x: number,
  y: number,
  w: number,
  h: number,
  pal: SurfacePalette,
  heading: string,
): void {
  if (healthItems.length === 0) return;
  ctx.save();
  roundRectPath(ctx, x, y, w, h, 24);
  ctx.fillStyle = pal.card;
  ctx.fill();
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 2;
  ctx.stroke();

  const innerPad = 26;
  const compact = h < 130;
  ctx.fillStyle = pal.inkMuted;
  ctx.font = `700 ${compact ? 19 : 21}px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  ctx.fillText(heading.toUpperCase(), x + innerPad, y + (compact ? 12 : 18));

  const cols = healthItems.length <= 2 ? healthItems.length : Math.min(4, healthItems.length);
  const gap = 14;
  const colW = (w - innerPad * 2 - gap * (cols - 1)) / cols;
  const rowY = y + (compact ? 38 : 52);

  healthItems.forEach((item, idx) => {
    const ix = x + innerPad + idx * (colW + gap);
    ctx.fillStyle = pal.inkMuted;
    ctx.font = `600 ${compact ? 17 : 19}px ${FONT_STACK}`;
    ctx.textBaseline = "top";
    drawFitted(ctx, item.label, ix, rowY, colW);

    ctx.fillStyle = pal.ink;
    ctx.font = `800 ${compact ? 26 : 30}px ${FONT_STACK}`;
    drawFitted(ctx, item.value, ix, rowY + (compact ? 21 : 26), colW);

    if (item.range) {
      ctx.fillStyle = pal.inkMuted;
      ctx.font = `600 ${compact ? 15 : 17}px ${FONT_STACK}`;
      drawFitted(ctx, item.range, ix, rowY + (compact ? 50 : 62), colW);
    }
  });
  ctx.restore();
}

function drawSportIcon(
  ctx: CanvasRenderingContext2D,
  sport: SportGroup,
  centerX: number,
  centerY: number,
  size: number,
  color: string,
) {
  if (size < 18) return;
  ctx.save();
  ctx.translate(centerX - size / 2, centerY - size / 2);
  ctx.scale(size / 24, size / 24);
  ctx.lineWidth = 1.85;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = color;
  ctx.stroke(new Path2D(iconPathsForSport(sport)));
  ctx.restore();
}

function drawWeekBarsBlock(
  ctx: CanvasRenderingContext2D,
  summary: PeriodSummaryModel,
  x: number,
  y: number,
  w: number,
  h: number,
  pal: SurfacePalette,
  heading: string,
  unitMin: string,
): void {
  // Card frame
  ctx.save();
  roundRectPath(ctx, x, y, w, h, 26);
  ctx.fillStyle = pal.card;
  ctx.fill();
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 2;
  ctx.stroke();

  const innerPad = 32;
  ctx.fillStyle = pal.inkMuted;
  ctx.font = `700 22px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  ctx.fillText(heading.toUpperCase(), x + innerPad, y + 24);

  const chartTop = y + 92;
  const chartBottom = y + h - 56;
  const chartH = Math.max(80, chartBottom - chartTop);
  const maxMin = Math.max(30, ...summary.days.map((d) => d.minutes));
  const count = summary.days.length;
  const gap = 18;
  const colW = (w - innerPad * 2 - gap * (count - 1)) / Math.max(1, count);

  summary.days.forEach((day, idx) => {
    const bx = x + innerPad + idx * (colW + gap);
    // Subtle track
    roundRectPath(ctx, bx, chartTop, colW, chartH, 14);
    ctx.fillStyle = pal.track;
    ctx.fill();

    if (day.minutes > 0) {
      const fillH = Math.max(24, Math.round((day.minutes / maxMin) * chartH));
      const fy = chartBottom - fillH;
      const sessions = day.sessions.length > 0
        ? day.sessions
        : [{ sport: day.dominantSport ?? "other", minutes: day.minutes, distanceM: day.distanceM, name: null }];

      const drawSegment = (index: number, top: number, height: number) => {
        roundRectPath(ctx, bx, top, colW, height, sessions.length === 1 ? 14 : 10);
        ctx.fillStyle = barTone(pal, index, day.isToday);
        ctx.fill();
        const color = day.isToday
          ? (index === 0 ? "#22232b" : pal.ink)
          : (index < 2 ? pal.bg : pal.ink);
        drawSportIcon(ctx, sessions[index].sport, bx + colW / 2, top + height / 2,
          Math.min(46, colW - 8, height - 6), color);
      };

      if (sessions.length === 1) {
        drawSegment(0, fy, fillH);
      } else {
        // Stacked monochrome/salmon segments separated by clean gaps
        const segGap = 5;
        const totalGap = segGap * (sessions.length - 1);
        const usableH = Math.max(sessions.length * 14, fillH - totalGap);
        const totalMin = Math.max(1, sessions.reduce((acc, s) => acc + s.minutes, 0));
        let curBottom = chartBottom;
        sessions.forEach((session, sIdx) => {
          const isLast = sIdx === sessions.length - 1;
          const segH = isLast
            ? Math.max(14, curBottom - fy)
            : Math.max(14, Math.round((session.minutes / totalMin) * usableH));
          const sy = curBottom - segH;
          drawSegment(sIdx, sy, segH);
          curBottom = sy - segGap;
        });
      }

      // Minutes label (+ ×2 badge when multiple sessions) above bar
      const valText = day.minutes >= 60
        ? `${Math.floor(day.minutes / 60)}:${String(day.minutes % 60).padStart(2, "0")}`
        : `${day.minutes}${unitMin}`;
      ctx.fillStyle = pal.ink;
      ctx.font = `700 20px ${FONT_STACK}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      ctx.fillText(valText, bx + colW / 2, Math.max(chartTop - 4, fy - 6));

      if (day.count > 1) {
        const badge = `×${day.count}`;
        ctx.font = `800 18px ${FONT_STACK}`;
        const bw = ctx.measureText(badge).width + 16;
        const bh = 26;
        const badgeX = bx + (colW - bw) / 2;
        const badgeY = Math.max(y + 52, fy - 56);
        roundRectPath(ctx, badgeX, badgeY, bw, bh, 13);
        ctx.fillStyle = pal.accentSoft;
        ctx.fill();
        ctx.fillStyle = pal.accent;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(badge, bx + colW / 2, badgeY + bh / 2 + 1);
      }
    }

    ctx.fillStyle = day.minutes > 0 ? pal.ink : pal.inkMuted;
    ctx.font = `700 22px ${FONT_STACK}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.fillText(day.weekdayShort.toUpperCase(), bx + colW / 2, chartBottom + 14);
  });
  ctx.textAlign = "left";
  ctx.restore();
}

function drawMonthCalendarBlock(
  ctx: CanvasRenderingContext2D,
  summary: PeriodSummaryModel,
  x: number,
  y: number,
  w: number,
  h: number,
  pal: SurfacePalette,
  heading: string,
  weekdaysShort: string[],
): void {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, 26);
  ctx.fillStyle = pal.card;
  ctx.fill();
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 2;
  ctx.stroke();

  const innerPad = 26;
  const compact = h < 260;
  ctx.fillStyle = pal.inkMuted;
  ctx.font = `700 ${compact ? 19 : 22}px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  ctx.fillText(heading.toUpperCase(), x + innerPad, y + (compact ? 14 : 22));

  const firstOffset = summary.days[0]?.weekdayIndex ?? 0;
  const totalSlots = firstOffset + summary.days.length;
  const rows = Math.max(4, Math.ceil(totalSlots / 7));
  const gap = compact ? 7 : 11;
  const gridTop = y + (compact ? 66 : 96);
  const gridW = w - innerPad * 2;
  const gridH = Math.max(96, h - (compact ? 80 : 122));
  const cellW = (gridW - gap * 6) / 7;
  const cellH = (gridH - gap * (rows - 1)) / rows;

  // Weekday headers
  ctx.font = `700 ${compact ? 17 : 20}px ${FONT_STACK}`;
  ctx.fillStyle = pal.inkMuted;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (let col = 0; col < 7; col += 1) {
    const label = (weekdaysShort[col] ?? "").toUpperCase();
    ctx.fillText(label, x + innerPad + col * (cellW + gap) + cellW / 2, y + (compact ? 40 : 60));
  }

  summary.days.forEach((day, index) => {
    const slot = firstOffset + index;
    const col = slot % 7;
    const row = Math.floor(slot / 7);
    const cx = x + innerPad + col * (cellW + gap);
    const cy = gridTop + row * (cellH + gap);

    const active = day.minutes > 0 || day.count > 0;
    const sessions =
      day.sessions.length > 0
        ? day.sessions
        : active
          ? [{ sport: day.dominantSport ?? "other", minutes: day.minutes, distanceM: day.distanceM, name: null }]
          : [];

    // Calm editorial tile: clean background, crisp day number, sport pills below (never overlaps text)
    roundRectPath(ctx, cx, cy, cellW, cellH, 12);
    ctx.fillStyle = active ? (pal.isDark ? "rgba(255,255,255,0.06)" : "#ffffff") : pal.track;
    ctx.fill();
    if (active) {
      ctx.strokeStyle = day.isToday ? pal.accent : pal.border;
      ctx.lineWidth = day.isToday ? 2.5 : 1.5;
      ctx.stroke();
    }

    // Day number top-left (or centered when rest day)
    const numSize = Math.min(22, Math.max(14, Math.floor(cellH * 0.32)));
    ctx.fillStyle = active ? pal.ink : pal.inkMuted;
    ctx.font = `${active ? "800" : "600"} ${numSize}px ${FONT_STACK}`;
    if (active) {
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      ctx.fillText(String(day.dayOfMonth), cx + 10, cy + (compact ? 6 : 8));
    } else {
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(day.dayOfMonth), cx + cellW / 2, cy + cellH / 2 + 1);
    }

    // ×2 pill top-right for multi-session days
    if (day.count > 1) {
      const badge = `×${day.count}`;
      ctx.font = `800 ${Math.min(16, Math.max(11, Math.floor(cellH * 0.22)))}px ${FONT_STACK}`;
      const bw = ctx.measureText(badge).width + 10;
      const bh = Math.min(22, Math.max(15, Math.floor(cellH * 0.28)));
      const bx = cx + cellW - bw - 6;
      const by = cy + (compact ? 5 : 7);
      roundRectPath(ctx, bx, by, bw, bh, 7);
      ctx.fillStyle = pal.accentSoft;
      ctx.fill();
      ctx.fillStyle = pal.accent;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(badge, bx + bw / 2, by + bh / 2 + 1);
    }

    // Distinct colored sport capsules/dots along the bottom of the tile (1 per session)
    if (sessions.length > 0) {
      const shown = sessions.slice(0, 3);
      const pillGap = 6;
      const padX = 10;
      const pillH = Math.min(14, Math.max(8, Math.floor(cellH * 0.2)));
      const pillY = cy + cellH - pillH - (compact ? 7 : 10);
      const totalW = cellW - padX * 2;
      const pillW = (totalW - pillGap * (shown.length - 1)) / shown.length;
      shown.forEach((_session, sIdx) => {
        const px = cx + padX + sIdx * (pillW + pillGap);
        roundRectPath(ctx, px, pillY, pillW, pillH, pillH / 2);
        ctx.fillStyle = day.isToday
          ? pal.accent
          : sIdx === 0
            ? pal.ink
            : pal.accent;
        ctx.fill();
      });
    }
  });

  ctx.textAlign = "left";
  ctx.restore();
}

function drawMonthBarsBlock(
  ctx: CanvasRenderingContext2D,
  summary: PeriodSummaryModel,
  x: number,
  y: number,
  w: number,
  h: number,
  pal: SurfacePalette,
  heading: string,
  unitHour: string,
  unitMin: string,
): void {
  ctx.save();
  roundRectPath(ctx, x, y, w, h, 26);
  ctx.fillStyle = pal.card;
  ctx.fill();
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 2;
  ctx.stroke();

  const innerPad = 32;
  ctx.fillStyle = pal.inkMuted;
  ctx.font = `700 22px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  ctx.fillText(heading.toUpperCase(), x + innerPad, y + 24);

  const buckets = summary.weeks;
  const chartTop = y + 78;
  const chartBottom = y + h - 54;
  const chartH = Math.max(60, chartBottom - chartTop);
  const maxMin = Math.max(60, ...buckets.map((b) => b.minutes));
  const gap = 20;
  const colW = (w - innerPad * 2 - gap * Math.max(0, buckets.length - 1)) / Math.max(1, buckets.length);

  buckets.forEach((bucket, idx) => {
    const bx = x + innerPad + idx * (colW + gap);
    roundRectPath(ctx, bx, chartTop, colW, chartH, 14);
    ctx.fillStyle = pal.track;
    ctx.fill();

    if (bucket.minutes > 0) {
      const fillH = Math.max(22, Math.round((bucket.minutes / maxMin) * chartH));
      const fy = chartBottom - fillH;
      roundRectPath(ctx, bx, fy, colW, fillH, 14);
      ctx.fillStyle = idx === buckets.length - 1 ? pal.accent : pal.ink;
      ctx.fill();

      ctx.fillStyle = pal.ink;
      ctx.font = `700 21px ${FONT_STACK}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "bottom";
      const valText = bucket.minutes >= 60
        ? `${(bucket.minutes / 60).toFixed(1)}${unitHour}`
        : `${bucket.minutes}${unitMin}`;
      ctx.fillText(valText, bx + colW / 2, Math.max(chartTop - 4, fy - 6));
    }

    ctx.fillStyle = bucket.minutes > 0 ? pal.ink : pal.inkMuted;
    ctx.font = `700 20px ${FONT_STACK}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    drawFitted(ctx, bucket.label, bx + colW / 2, chartBottom + 14, colW + 8);
  });

  ctx.textAlign = "left";
  ctx.restore();
}

function drawSportsBreakdownBlock(
  ctx: CanvasRenderingContext2D,
  summary: PeriodSummaryModel,
  x: number,
  y: number,
  w: number,
  h: number,
  pal: SurfacePalette,
  labels: PeriodShareLabels,
): void {
  if (summary.bySport.length === 0) return;
  ctx.save();
  roundRectPath(ctx, x, y, w, h, 24);
  ctx.fillStyle = pal.card;
  ctx.fill();
  ctx.strokeStyle = pal.border;
  ctx.lineWidth = 2;
  ctx.stroke();

  const innerPad = 26;
  const compact = h < 170;
  ctx.fillStyle = pal.inkMuted;
  ctx.font = `700 ${compact ? 19 : 21}px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  ctx.fillText(labels.sportsHeading.toUpperCase(), x + innerPad, y + (compact ? 14 : 20));

  // Stacked proportional horizontal bar
  const barX = x + innerPad;
  const barY = y + (compact ? 42 : 54);
  const barW = w - innerPad * 2;
  const barH = compact ? 16 : 20;
  ctx.save();
  roundRectPath(ctx, barX, barY, barW, barH, 10);
  ctx.clip();
  ctx.fillStyle = pal.track;
  ctx.fillRect(barX, barY, barW, barH);
  let offset = 0;
  summary.bySport.forEach((row, index) => {
    const segW = index === summary.bySport.length - 1
      ? Math.max(0, barW - offset)
      : Math.max(6, Math.round((row.sharePct / 100) * barW));
    ctx.fillStyle = monoTone(pal, index);
    ctx.fillRect(barX + offset, barY, segW, barH);
    offset += segW + 3;
  });
  ctx.restore();

  // Top sports rows (up to 4 in 2x2 grid or 3 in 1 row)
  const topSports = summary.bySport.slice(0, 4);
  const cols = topSports.length <= 2 ? topSports.length : 2;
  const colW = (barW - 18 * (cols - 1)) / cols;
  const listTop = barY + barH + 18;
  const rowStep = Math.max(36, Math.floor((y + h - listTop - 16) / Math.ceil(topSports.length / cols)));

  topSports.forEach((row, idx) => {
    const col = idx % cols;
    const r = Math.floor(idx / cols);
    const rx = barX + col * (colW + 18);
    const ry = listTop + r * rowStep;

    drawSportIcon(ctx, row.sport, rx + 16, ry + 13, 32, monoTone(pal, idx));

    const name = labels.sportNames[row.sport] ?? row.sport;
    const dur = formatPeriodShortDuration(row.durationSec, {
      hour: labels.unitHour,
      minute: labels.unitMin,
    });
    const dist = row.distanceM > 0 ? ` · ${formatShareDistanceKm(row.distanceM)} ${labels.unitKm}` : "";
    const text = `${name} · ${dur}${dist}`;

    ctx.fillStyle = pal.ink;
    ctx.font = `700 22px ${FONT_STACK}`;
    ctx.textBaseline = "top";
    drawFitted(ctx, text, rx + 40, ry + 1, colW - 42);
  });

  ctx.restore();
}

export function drawPeriodShareCard(
  canvas: HTMLCanvasElement,
  options: PeriodShareCardOptions,
): void {
  const { width, height } = SHARE_CARD_SIZES[options.format];
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const { summary, theme, format, title, photo, labels, fields } = options;
  const pal = paletteForTheme(theme);
  const scale = options.numberScale ?? 1;
  const isStory = format === "story";
  const pad = isStory ? 76 : 64;

  ctx.clearRect(0, 0, width, height);
  ctx.letterSpacing = "0px";
  ctx.wordSpacing = "2px";
  ctx.fontKerning = "none";

  // Background
  if (theme === "photo") {
    if (photo) {
      drawImageCover(ctx, photo, 0, 0, width, height);
    } else {
      const bg = ctx.createLinearGradient(0, 0, width, height);
      bg.addColorStop(0, "#1d242c");
      bg.addColorStop(0.55, "#14181e");
      bg.addColorStop(1, "#0d0f14");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, width, height);
      drawTopoRings(ctx, width * 0.78, height * 0.24, pal.accent, "#ffffff");
    }
    const topScrim = ctx.createLinearGradient(0, 0, 0, 380);
    topScrim.addColorStop(0, "rgba(12,14,18,0.72)");
    topScrim.addColorStop(1, "rgba(12,14,18,0.12)");
    ctx.fillStyle = topScrim;
    ctx.fillRect(0, 0, width, 380);

    const bottomScrim = ctx.createLinearGradient(0, height * 0.34, 0, height);
    bottomScrim.addColorStop(0, "rgba(12,14,18,0.12)");
    bottomScrim.addColorStop(0.58, "rgba(12,14,18,0.68)");
    bottomScrim.addColorStop(1, "rgba(12,14,18,0.92)");
    ctx.fillStyle = bottomScrim;
    ctx.fillRect(0, height * 0.34, width, height * 0.66);
  } else {
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, width, height);
    drawTopoRings(ctx, width - 90, isStory ? 260 : 190, pal.accent, pal.ink);
  }

  // Header: Crest + Brand + Date stamp
  drawMountainMark(ctx, pad, pad - 6, 48, pal.accent);
  ctx.fillStyle = pal.ink;
  ctx.font = `700 30px ${FONT_STACK}`;
  ctx.textBaseline = "middle";
  ctx.fillText(labels.brand, pad + 64, pad + 18);

  if (fields.date && summary.shortBadgeLabel) {
    ctx.font = `700 24px ${FONT_STACK}`;
    const stampText = summary.shortBadgeLabel;
    const tw = ctx.measureText(stampText).width;
    const sw = Math.min(tw + 34, 420);
    const sh = 48;
    const sx = width - pad - sw;
    const sy = pad - 6;
    ctx.strokeStyle = pal.accent;
    ctx.lineWidth = 3;
    roundRectPath(ctx, sx, sy, sw, sh, 10);
    ctx.stroke();
    ctx.fillStyle = theme === "photo" ? "#ffffff" : pal.accent;
    drawFitted(ctx, stampText, sx + 17, sy + sh / 2 + 1, sw - 34);
  }

  // Kicker + optional delta pill + Editable Title
  const titleY = pad + (isStory ? 122 : 98);
  ctx.fillStyle = pal.accent;
  ctx.font = `700 26px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  const kickerText = labels.kicker.toUpperCase();
  ctx.fillText(kickerText, pad, titleY - 38);

  const deltaLabel = fields.comparison ? formatDeltaPct(summary.deltaDurationPct) : null;
  if (deltaLabel) {
    const kickerW = ctx.measureText(kickerText).width;
    const pillText = `${deltaLabel} ${labels.comparisonPrev}`;
    ctx.font = `700 21px ${FONT_STACK}`;
    const pillW = Math.min(ctx.measureText(pillText).width + 26, width - pad * 2 - kickerW - 24);
    const px = pad + kickerW + 18;
    const py = titleY - 41;
    roundRectPath(ctx, px, py, pillW, 34, 17);
    ctx.fillStyle = pal.accentSoft;
    ctx.fill();
    ctx.fillStyle = theme === "photo" ? "#ffffff" : pal.accent;
    drawFitted(ctx, pillText, px + 13, py + 7, pillW - 26);
  }

  if (fields.title && title) {
    ctx.fillStyle = pal.ink;
    ctx.font = `800 ${isStory ? 60 : 48}px ${FONT_STACK}`;
    drawFitted(ctx, title.slice(0, 34), pad, titleY, width - 2 * pad);
  }

  // Layout bottom hero + metrics first so middle zone gets exact vertical space
  const { hero, items, columns, step, ruleY } = buildPeriodMetrics(options);
  const heroHeight = hero
    ? (isStory ? 84 + Math.round(132 * scale) : 62 + Math.round(104 * scale))
    : 20;
  const contentTop = titleY + (fields.title && title ? (isStory ? 94 : 66) : 18);
  const contentBottom = ruleY - heroHeight - (isStory ? 22 : 14);
  const availH = Math.max(0, contentBottom - contentTop);
  const contentW = width - pad * 2;

  const showSports = fields.sports && summary.bySport.length > 0;
  const showRhythm = fields.rhythm && summary.days.length > 0;
  const showInlinePhoto = Boolean(photo) && theme !== "photo";
  const healthItems = buildPeriodHealthItems(options.recovery, fields, labels);
  const showHealth = healthItems.length > 0;

  const sportsH = showSports
    ? isStory
      ? (summary.bySport.length > 2 ? 204 : 158)
      : (summary.bySport.length > 2 ? 150 : 120)
    : 0;
  const healthH = showHealth ? (isStory ? 156 : 118) : 0;
  const blockGap = isStory ? 24 : 14;

  let cursorY = contentTop;
  let remainingH = availH;

  if (showSports) remainingH -= sportsH + blockGap;
  if (showHealth) remainingH -= healthH + blockGap;

  if (showInlinePhoto && photo) {
    const photoH = showRhythm
      ? Math.min(Math.round(remainingH * 0.44), isStory ? 340 : 160)
      : Math.min(remainingH, isStory ? 520 : 280);
    if (photoH >= 120) {
      ctx.save();
      roundRectPath(ctx, pad, cursorY, contentW, photoH, 28);
      ctx.clip();
      drawImageCover(ctx, photo, pad, cursorY, contentW, photoH);
      ctx.restore();
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 2;
      roundRectPath(ctx, pad, cursorY, contentW, photoH, 28);
      ctx.stroke();
      cursorY += photoH + blockGap;
      remainingH -= photoH + blockGap;
    }
  }

  if (showRhythm && remainingH >= 150) {
    const maxRhythmH = options.period === "month"
      ? (isStory ? 600 : 320)
      : (isStory ? 480 : 260);
    const rhythmH = Math.min(remainingH, maxRhythmH);
    if (options.period === "week") {
      drawWeekBarsBlock(ctx, summary, pad, cursorY, contentW, rhythmH, pal, labels.rhythmHeading, labels.unitMin);
    } else if (options.rhythmStyle === "bars") {
      drawMonthBarsBlock(
        ctx,
        summary,
        pad,
        cursorY,
        contentW,
        rhythmH,
        pal,
        labels.rhythmHeading,
        labels.unitHour,
        labels.unitMin,
      );
    } else {
      drawMonthCalendarBlock(
        ctx,
        summary,
        pad,
        cursorY,
        contentW,
        rhythmH,
        pal,
        labels.rhythmHeading,
        labels.weekdaysShort,
      );
    }
    cursorY += rhythmH + blockGap;
  } else if (!showInlinePhoto && !showSports && !showHealth && theme !== "photo" && availH > 140) {
    drawTopoRings(ctx, width / 2, contentTop + availH * 0.5, pal.accent, pal.ink);
  }

  if (showSports && cursorY + sportsH <= contentBottom + 12) {
    drawSportsBreakdownBlock(ctx, summary, pad, cursorY, contentW, sportsH, pal, labels);
    cursorY += sportsH + blockGap;
  }

  if (showHealth && cursorY + healthH <= contentBottom + 16) {
    drawHealthBlock(ctx, healthItems, pad, cursorY, contentW, healthH, pal, labels.healthHeading);
  }

  // Hero metric above hairline rule
  if (hero) {
    ctx.fillStyle = pal.accent;
    ctx.font = `700 ${isStory ? 28 : 24}px ${FONT_STACK}`;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(hero.label.toUpperCase(), pad, ruleY - (isStory ? 46 : 36) - Math.round((isStory ? 126 : 98) * scale));

    ctx.save();
    if (theme === "photo") {
      ctx.shadowColor = "rgba(0,0,0,0.35)";
      ctx.shadowBlur = 24;
    }
    ctx.textBaseline = "alphabetic";
    drawNumber(ctx, hero, pad, ruleY - (isStory ? 28 : 20), contentW, isStory ? 150 : 116, scale, {
      value: pal.ink,
      unit: theme === "photo" ? "rgba(255,255,255,0.86)" : pal.accent,
      unitWeight: theme === "photo" ? "700 " : "800 ",
    });
    ctx.restore();
  }

  if (hero || items.length > 0) {
    ctx.fillStyle = pal.isDark ? "rgba(255,255,255,0.26)" : pal.ink;
    ctx.fillRect(pad, ruleY, contentW, pal.isDark ? 3 : 4);
  }

  // Bottom metrics grid
  if (items.length > 0) {
    const colW = contentW / columns;
    items.forEach((item, index) => {
      const ix = pad + (index % columns) * colW;
      const rowY = ruleY + Math.floor(index / columns) * step;
      ctx.fillStyle = pal.inkMuted;
      ctx.font = `600 24px ${FONT_STACK}`;
      ctx.textBaseline = "top";
      drawFitted(ctx, item.label, ix, rowY + step * 0.16, colW - 14);

      ctx.fillStyle = pal.ink;
      ctx.font = `800 ${Math.round(Math.min(38 * scale, step * 0.46))}px ${FONT_STACK}`;
      drawFitted(ctx, item.value, ix, rowY + step * 0.46, colW - 14);
    });
  }

  if (options.includeLink) {
    ctx.textBaseline = "alphabetic";
    ctx.font = `700 30px ${FONT_STACK}`;
    ctx.fillStyle = pal.link;
    ctx.fillText(new URL(PROJECT_URL).hostname, pad, height - 76);
  }
}
