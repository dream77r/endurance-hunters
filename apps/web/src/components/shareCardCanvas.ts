/**
 * Pure Canvas2D renderer for Endurance Hunters social share cards.
 *
 * All rendering stays local in the browser: user photos are never uploaded.
 * Missing metrics are omitted instead of being replaced with zeros.
 */

import type { Activity } from "../api";

export type ShareCardFormat = "story" | "post";
export type ShareCardTheme = "journal" | "photo";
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
  metrics?: CardMetrics;
};

export const SHARE_CARD_SIZES: Record<ShareCardFormat, { width: number; height: number }> = {
  story: { width: 1080, height: 1920 },
  post: { width: 1080, height: 1350 },
};

const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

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

function layoutMetrics({ activity, labels, fields, hero: preferred, metrics = {} }: ShareCardOptions) {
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
      items.push({ label: metric.label, value: (metric.value + " " + metric.unit).trim() });
    }
  }
  return { hero, items, extraHeight: Math.max(0, Math.ceil(items.length / 3) - 1) * 110 };
}

function drawJournalTheme(ctx: CanvasRenderingContext2D, options: ShareCardOptions, width: number, height: number): void {
  const { title, dateLabel, photo, labels, fields } = options;
  const isStory = options.format === "story";
  const pad = 76;

  // Archival warm paper background
  ctx.fillStyle = "#f3ede2";
  ctx.fillRect(0, 0, width, height);

  // Subtle topographic accent rings in upper-right
  drawTopoRings(ctx, width - 90, isStory ? 280 : 210, "#c05436", "#1b1916");

  // Header: EH crest + stamp date badge
  drawMountainMark(ctx, pad, pad - 6, 48, "#c05436");
  ctx.fillStyle = "#1b1916";
  ctx.font = `700 28px ${FONT_STACK}`;
  ctx.textBaseline = "middle";
  ctx.fillText(labels.brand.toUpperCase(), pad + 64, pad + 18);

  if (fields.date && dateLabel) {
    ctx.font = `800 24px ${FONT_STACK}`;
    const stampText = dateLabel.toUpperCase();
    const tw = ctx.measureText(stampText).width;
    const sw = tw + 36;
    const sh = 50;
    const sx = width - pad - sw;
    const sy = pad - 7;
    ctx.strokeStyle = "#c05436";
    ctx.lineWidth = 3.5;
    roundRectPath(ctx, sx, sy, sw, sh, 10);
    ctx.stroke();
    ctx.fillStyle = "#c05436";
    ctx.fillText(stampText, sx + 18, sy + sh / 2 + 1);
  }

  // Title + sport kicker
  const titleY = pad + 128;
  ctx.fillStyle = "#c05436";
  ctx.font = `800 26px ${FONT_STACK}`;
  ctx.textBaseline = "top";
  ctx.fillText(labels.sportLabel.toUpperCase(), pad, titleY - 40);

  if (fields.title && title) {
    ctx.fillStyle = "#1b1916";
    ctx.font = `800 ${isStory ? 66 : 58}px ${FONT_STACK}`;
    ctx.fillText(title.slice(0, 32), pad, titleY);
  }

  // Optional rounded photo block (warm editorial frame)
  const { hero, items, extraHeight } = layoutMetrics(options);
  const metricsBlockH = hero || items.length > 0 ? (hero ? 380 : 210) : 96;
  const photoTop = titleY + (fields.title && title ? (isStory ? 112 : 96) : 24);
  const photoBottom = height - pad - metricsBlockH - extraHeight;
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

    ctx.strokeStyle = "rgba(27,25,22,0.08)";
    ctx.lineWidth = 2;
    roundRectPath(ctx, pad, photoTop, width - pad * 2, photoH, 34);
    ctx.stroke();
  } else {
    // Editorial calm centerpiece without photo
    const midY = photoTop + photoH * 0.45;
    drawTopoRings(ctx, width / 2, midY, "#c05436", "#1b1916");
  }

  // Hero metric above hairline rule
  const ruleY = height - pad - 210 - extraHeight;
  if (hero) {
    if ("label" in hero) {
      ctx.fillStyle = "#c05436";
      ctx.font = `800 25px ${FONT_STACK}`;
      ctx.textBaseline = "alphabetic";
      ctx.fillText(String(hero.label).toUpperCase(), pad, ruleY - 170);
    }
    ctx.fillStyle = "#1b1916";
    ctx.textBaseline = "alphabetic";
    ctx.font = `900 ${isStory ? 164 : 148}px ${FONT_STACK}`;
    ctx.fillText(hero.value, pad, ruleY - 34);
    if (hero.unit) {
      const hw = ctx.measureText(hero.value).width;
      ctx.fillStyle = "#c05436";
      ctx.font = `800 50px ${FONT_STACK}`;
      ctx.fillText(hero.unit.toUpperCase(), pad + hw + 18, ruleY - 34);
    }
  }

  if (hero || items.length > 0) {
    // Bold editorial rule
    ctx.fillStyle = "#1b1916";
    ctx.fillRect(pad, ruleY, width - pad * 2, 5);
  }

  // Metrics strip
  if (items.length > 0) {
    const colW = (width - pad * 2) / Math.min(3, items.length);
    items.forEach((item, index) => {
      const ix = pad + (index % 3) * colW;
      const rowY = ruleY + Math.floor(index / 3) * 110;
      ctx.fillStyle = "#736b5f";
      ctx.font = `700 22px ${FONT_STACK}`;
      ctx.textBaseline = "top";
      ctx.fillText(item.label.toUpperCase(), ix, rowY + 26, colW - 14);

      ctx.fillStyle = "#1b1916";
      ctx.font = `800 42px ${FONT_STACK}`;
      ctx.fillText(item.value, ix, rowY + 60, colW - 14);
    });
  }
}

function drawPhotoTheme(ctx: CanvasRenderingContext2D, options: ShareCardOptions, width: number, height: number): void {
  const { title, dateLabel, photo, labels, fields } = options;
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
  ctx.fillText(labels.brand.toUpperCase(), pad + 64, pad + 18);

  if (fields.date && dateLabel) {
    ctx.fillStyle = "rgba(255,255,255,0.82)";
    ctx.font = `600 26px ${FONT_STACK}`;
    const dw = ctx.measureText(dateLabel.toUpperCase()).width;
    ctx.fillText(dateLabel.toUpperCase(), width - pad - dw, pad + 18);
  }

  // Bottom typography (pure Swiss overlay, no boxy card)
  const { hero, items, extraHeight } = layoutMetrics(options);
  const ruleY = height - pad - 188 - extraHeight;

  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#f06e50";
  ctx.font = `800 26px ${FONT_STACK}`;
  const kicker = fields.title && title
    ? `${labels.sportLabel.toUpperCase()} · ${title.slice(0, 26)}`
    : labels.sportLabel.toUpperCase();
  const caption = hero && "label" in hero ? kicker + " · " + hero.label : kicker;
  ctx.fillText(caption, pad, hero ? ruleY - 196 : ruleY - 40, width - 2 * pad);

  if (hero) {
    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,0.35)";
    ctx.shadowBlur = 28;
    ctx.fillStyle = "#ffffff";
    ctx.font = `900 ${isStory ? 184 : 164}px ${FONT_STACK}`;
    ctx.fillText(hero.value, pad, ruleY - 38);
    if (hero.unit) {
      const hw = ctx.measureText(hero.value).width;
      ctx.fillStyle = "rgba(255,255,255,0.86)";
      ctx.font = `700 54px ${FONT_STACK}`;
      ctx.fillText(hero.unit, pad + hw + 18, ruleY - 38);
    }
    ctx.restore();
  }

  if (hero || items.length > 0) {
    // Hairline rule
    ctx.fillStyle = "rgba(255,255,255,0.32)";
    ctx.fillRect(pad, ruleY, width - pad * 2, 2);
  }

  // Clean metrics row
  if (items.length > 0) {
    const colW = (width - pad * 2) / Math.min(3, items.length);
    items.forEach((item, index) => {
      const ix = pad + (index % 3) * colW;
      const rowY = ruleY + Math.floor(index / 3) * 110;
      ctx.fillStyle = "rgba(255,255,255,0.68)";
      ctx.font = `700 21px ${FONT_STACK}`;
      ctx.textBaseline = "top";
      ctx.fillText(item.label.toUpperCase(), ix, rowY + 24, colW - 14);

      ctx.fillStyle = "#ffffff";
      ctx.font = `700 40px ${FONT_STACK}`;
      ctx.fillText(item.value, ix, rowY + 56, colW - 14);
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
  if (options.theme === "photo") {
    drawPhotoTheme(ctx, options, width, height);
  } else {
    drawJournalTheme(ctx, options, width, height);
  }
}
