/**
 * Deterministic Canvas 2D frame renderer for Endurance Hunters animated video recaps.
 *
 * Drives both live 60fps preview and frame-by-frame WebCodecs MP4 export.
 * Every frame prominently renders the Endurance Hunters service address with
 * isolated LTR direction so user signatures can never spoof or reverse it.
 */

import { patchUrl, type Scene } from "./awardArt";
import type {
  MetricToggles,
  PeriodRecapData,
  RecapAchievement,
  RecapComparison,
  VideoFormat,
  VideoTheme,
  VideoTimeline,
} from "../videoRecapModel";

export type VideoCanvasStrings = {
  introBadge: string;
  introHeadline: string;
  introSubtitle: string;
  archetype: string;
  metricsTitle: string;
  metricsSub: string;
  sessionsLabel: string;
  distanceLabel: string;
  hoursLabel: string;
  sportsTitle: string;
  unitKm: string;
  unitHours: string;
  ringTitle: string;
  ringSub: string;
  activeDaysLabel: string;
  peakLine: string;
  regularityLine: string;
  peaksTitle: string;
  peaksSub: string;
  peakBadge: string;
  bucketLabels: string[];
  streakTitle: string;
  streakUnit: string;
  streakSessionsLabel: string;
  streakHoursLabel: string;
  streakEmpty: string;
  medalsTitle: string;
  medalsSub: string;
  medalTitleOf: (item: RecapAchievement) => string;
  medalSubOf: (item: RecapAchievement) => string;
  compareTitle: string;
  compareSub: string;
  compareCardOf: (item: RecapComparison) => { badge: string; big: string; detail: string };
  outroSubtitle: string;
  outroCta: string;
  sportLabel: (code: string) => string;
  partialNote: string;
  emptySceneHint: string;
  serviceDomain: string;
};

export type RenderFrameOptions = {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  time: number;
  format: VideoFormat;
  theme: VideoTheme;
  signature: string;
  photo: HTMLImageElement | null;
  data: PeriodRecapData;
  timeline: VideoTimeline;
  metricToggles: MetricToggles;
  selectedMedals: RecapAchievement[];
  selectedComparisons: RecapComparison[];
  strings: VideoCanvasStrings;
  lang: string;
};

const SANS = 'system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
const MONO = '"JetBrains Mono", ui-monospace, monospace';
const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;

const SCENE_ACCENTS: Record<Scene, string> = {
  run: "#ff6442",
  ride: "#f6a01e",
  swim: "#20bbdc",
  crew: "#a687ff",
  week: "#26cfad",
  finish: "#fe557d",
};

const patchImageCache = new Map<string, HTMLImageElement>();

/** Strip Unicode BiDi override/control characters from free-text signatures. */
export function sanitizeSignature(raw: string): string {
  return raw.replace(BIDI_CONTROL_RE, "").trim();
}

/** Preload and cache SVG patch artwork for achievements so frames never flicker. */
export function getCachedPatch(scene: Scene, level: number): HTMLImageElement {
  const key = `${scene}:${level}`;
  const existing = patchImageCache.get(key);
  if (existing) return existing;
  const img = new Image();
  img.src = patchUrl(scene, level);
  patchImageCache.set(key, img);
  return img;
}

export async function preloadRecapPatches(items: readonly RecapAchievement[]): Promise<void> {
  await Promise.all(
    items.map(async item => {
      const img = getCachedPatch(item.scene, item.level);
      if (img.complete && img.naturalWidth > 0) return;
      try {
        await img.decode();
      } catch {
        // Fallback circle renders cleanly if SVG decode is unavailable (e.g. jsdom).
      }
    }),
  );
}

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const easeOutCubic = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);
const easeOutBack = (t: number) => {
  const x = clamp01(t);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2);
};
const easeInOut = (t: number) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
const segProgress = (t: number, start: number, end: number) =>
  clamp01((t - start) / Math.max(0.001, end - start));

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
): void {
  const ir = img.naturalWidth / Math.max(1, img.naturalHeight);
  const br = w / Math.max(1, h);
  let sx = 0;
  let sy = 0;
  let sw = img.naturalWidth;
  let sh = img.naturalHeight;
  if (ir > br) {
    sw = sh * br;
    sx = (img.naturalWidth - sw) / 2;
  } else {
    sh = sw / br;
    sy = (img.naturalHeight - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

function drawFittedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxW: number,
  weight: number,
  size: number,
  family: string,
  color: string,
  align: CanvasTextAlign = "center",
): void {
  ctx.textAlign = align;
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px ${family}`;
  const w = ctx.measureText(text).width;
  if (w > maxW && w > 0) {
    const scaled = Math.max(12, Math.floor(size * (maxW / w)));
    ctx.font = `${weight} ${scaled}px ${family}`;
  }
  ctx.fillText(text, x, y);
}

function drawBrandMarkPath(ctx: CanvasRenderingContext2D, x: number, y: number, scale: number, stroke: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(scale, scale);
  ctx.translate(-16, -12);
  ctx.lineWidth = 2.6;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = stroke;
  ctx.beginPath();
  ctx.moveTo(2, 21);
  ctx.lineTo(13, 4);
  ctx.lineTo(18, 12);
  ctx.moveTo(10, 21);
  ctx.lineTo(21, 4);
  ctx.lineTo(30, 21);
  ctx.lineTo(17, 21);
  ctx.lineTo(21, 15);
  ctx.stroke();
  ctx.restore();
}

type ThemePalette = {
  ink: string;
  mid: string;
  glow: string;
  accent: string;
  accent2: string;
  white: string;
  sub: string;
  cardBg: string;
  cardBorder: string;
  ridge1: string;
  shade1: string;
  ridge2: string;
  shade2: string;
  ridge3: string;
  shade3: string;
};

function paletteFor(theme: VideoTheme): ThemePalette {
  if (theme === "night") {
    return {
      ink: "#071431",
      mid: "#232e72",
      glow: "#00abc5",
      accent: "#81ffdf",
      accent2: "#4ad8ff",
      white: "#fffcf1",
      sub: "rgba(220,244,255,0.80)",
      cardBg: "rgba(12, 26, 62, 0.74)",
      cardBorder: "rgba(129, 255, 223, 0.28)",
      ridge1: "#365294",
      shade1: "#94e8ed",
      ridge2: "#193271",
      shade2: "#4477c1",
      ridge3: "#071431",
      shade3: "#163561",
    };
  }
  return {
    ink: "#200e28",
    mid: "#7d2958",
    glow: "#ff644c",
    accent: "#ffe692",
    accent2: "#ff9b6a",
    white: "#fffcf1",
    sub: "rgba(255,238,220,0.84)",
    cardBg: "rgba(38, 15, 48, 0.70)",
    cardBorder: "rgba(255, 230, 146, 0.30)",
    ridge1: "#a73851",
    shade1: "#ffc878",
    ridge2: "#611e41",
    shade2: "#c3434e",
    ridge3: "#200e28",
    shade3: "#441839",
  };
}

/** Draw a single deterministic frame at `time` (seconds). Returns active segment index. */
export function renderRecapFrame(opts: RenderFrameOptions): { segIdx: number } {
  const { ctx, width, height, time, format, theme, signature, photo, data, timeline, strings } = opts;
  const { segments, total } = timeline;
  const tLoop = total > 0 ? (time % total + total) % total : 0;

  let segIdx = segments.length - 1;
  for (let i = 0; i < segments.length; i++) {
    if (tLoop >= segments[i].start && tLoop <= segments[i].end) {
      segIdx = i;
      break;
    }
  }
  const activeSeg = segments[segIdx];

  const vW = 1080;
  const vH = format === "9x16" ? 1920 : 1350;
  const padY = (vH - 1350) / 2;
  const C = paletteFor(theme);

  ctx.save();
  ctx.scale(width / vW, height / vH);

  // Base gradient sky
  const bg = ctx.createLinearGradient(0, 0, 0, vH);
  bg.addColorStop(0, C.ink);
  bg.addColorStop(0.52, C.mid);
  bg.addColorStop(1, C.ink);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, vW, vH);

  // Subtle drifting starfield
  const drift = time * 18;
  ctx.fillStyle = "rgba(255,255,255,0.34)";
  for (let i = 1; i <= 110; i++) {
    const sx = 540 + Math.sin(i * 17.3) * 530;
    const sy = (i * 193 + drift * (0.4 + (i % 3) * 0.25)) % vH;
    const sz = (i % 3) + 1.5;
    ctx.fillRect(sx, sy, sz, sz);
  }

  // Ambient moving aura
  const auraX = 540 + Math.sin(time * 0.65) * 160;
  const auraY = padY + 460 + Math.cos(time * 0.5) * 110;
  const aura = ctx.createRadialGradient(auraX, auraY, 40, auraX, auraY, 640);
  aura.addColorStop(0, theme === "night" ? "rgba(0,171,197,0.30)" : "rgba(255,100,76,0.28)");
  aura.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = aura;
  ctx.fillRect(0, 0, vW, vH);

  if (!activeSeg) {
    drawFittedText(ctx, strings.emptySceneHint, 540, vH / 2, 900, 800, 44, SANS, C.white);
    drawMandatoryBrandFooter(ctx, vH, format, signature, strings.serviceDomain, C);
    ctx.restore();
    return { segIdx: -1 };
  }

  const p = clamp01((tLoop - activeSeg.start) / Math.max(0.01, activeSeg.dur));
  // Keep frame 0 visible so video thumbnails in Telegram/Instagram/Gallery look crisp immediately,
  // and hold each scene steady longer before transitioning out so every element is easy to read.
  const enter = segIdx === 0 ? 0.45 + 0.55 * easeOutCubic(segProgress(p, 0, 0.10)) : easeOutCubic(segProgress(p, 0, 0.09));
  const exit = segIdx === segments.length - 1 ? 1 : 1 - easeInOut(segProgress(p, 0.93, 1.0));
  const alpha = Math.min(enter, exit);

  // Optional local cover photo on intro & outro
  if (photo && (activeSeg.scene.id === "intro" || activeSeg.scene.id === "outro")) {
    ctx.save();
    ctx.globalAlpha = 0.36 * alpha;
    const zoom = 1 + p * 0.06;
    ctx.translate(vW / 2, vH / 2);
    ctx.scale(zoom, zoom);
    drawCoverImage(ctx, photo, -vW / 2, -vH / 2, vW, vH);
    ctx.restore();
    const veil = ctx.createLinearGradient(0, 0, 0, vH);
    veil.addColorStop(0, "rgba(10,8,20,0.72)");
    veil.addColorStop(0.5, "rgba(10,8,20,0.46)");
    veil.addColorStop(1, "rgba(10,8,20,0.82)");
    ctx.fillStyle = veil;
    ctx.fillRect(0, 0, vW, vH);
  }

  // Persistent top progress strip + brand line
  const topY = format === "9x16" ? 96 : 52;
  const barW = 920;
  const gap = 10;
  const segW = (barW - gap * (segments.length - 1)) / segments.length;
  for (let i = 0; i < segments.length; i++) {
    const bx = (vW - barW) / 2 + i * (segW + gap);
    ctx.fillStyle = "rgba(255,255,255,0.2)";
    roundRect(ctx, bx, topY, segW, 6, 3);
    ctx.fill();
    const fillRatio = i < segIdx ? 1 : i === segIdx ? p : 0;
    if (fillRatio > 0) {
      ctx.fillStyle = C.accent;
      roundRect(ctx, bx, topY, segW * fillRatio, 6, 3);
      ctx.fill();
    }
  }
  drawFittedText(ctx, "E N D U R A N C E   /   H U N T E R S", 540, topY + 50, 920, 700, 26, MONO, C.sub);

  // Scene body in 1080×1350 safe zone
  ctx.save();
  ctx.translate(0, padY);
  ctx.globalAlpha = alpha;
  switch (activeSeg.scene.id) {
    case "intro":
      drawIntro(ctx, p, C, strings);
      break;
    case "metrics":
      drawMetrics(ctx, p, data, opts.metricToggles, C, strings, opts.lang);
      break;
    case "ring":
      drawRing(ctx, p, data, theme, C, strings);
      break;
    case "peaks":
      drawPeaks(ctx, p, data, C, strings);
      break;
    case "streak":
      drawStreak(ctx, p, data, theme, C, strings, opts.lang);
      break;
    case "medals":
      drawMedals(ctx, p, opts.selectedMedals, C, strings);
      break;
    case "compare":
      drawCompare(ctx, p, opts.selectedComparisons, C, strings);
      break;
    case "outro":
      drawOutro(ctx, p, data, C, strings, opts.lang);
      break;
  }
  ctx.restore();

  // Mandatory, always-visible service address pill on every single frame (isolated from user signature)
  drawMandatoryBrandFooter(ctx, vH, format, signature, strings.serviceDomain, C);

  ctx.restore();
  return { segIdx };
}

function drawMandatoryBrandFooter(
  ctx: CanvasRenderingContext2D,
  vH: number,
  format: VideoFormat,
  signature: string,
  serviceDomain: string,
  C: ThemePalette,
): void {
  const footY = vH - (format === "9x16" ? 112 : 66);
  const sig = sanitizeSignature(signature);
  const pillH = 54;
  const py = footY - pillH / 2;

  ctx.save();
  ctx.font = `700 26px ${MONO}`;
  const domainW = Math.min(440, ctx.measureText(serviceDomain).width);
  const sigW = sig ? Math.min(360, ctx.measureText(sig).width) : 0;
  const sepW = sig ? 44 : 0;
  const contentW = sigW + sepW + domainW;
  const pillW = Math.min(920, Math.max(430, contentW + 72));
  const px = 540 - pillW / 2;

  ctx.fillStyle = "rgba(8, 10, 22, 0.68)";
  ctx.strokeStyle = C.cardBorder;
  ctx.lineWidth = 2;
  roundRect(ctx, px, py, pillW, pillH, 27);
  ctx.fill();
  ctx.stroke();

  const startX = 540 - contentW / 2;
  if (sig) {
    drawFittedText(ctx, sig, startX, footY + 9, sigW, 700, 26, MONO, C.sub, "left");
    drawFittedText(ctx, "·", startX + sigW + sepW / 2, footY + 9, 30, 700, 26, MONO, C.accent, "center");
  }

  // Draw the mandatory service domain separately with explicit LTR direction so BiDi chars cannot tamper with it.
  ctx.save();
  if ("direction" in ctx) {
    ctx.direction = "ltr";
  }
  drawFittedText(
    ctx,
    serviceDomain,
    sig ? startX + sigW + sepW : 540,
    footY + 9,
    domainW + 10,
    700,
    26,
    MONO,
    C.white,
    sig ? "left" : "center",
  );
  ctx.restore();
  ctx.restore();
}

function drawIntro(ctx: CanvasRenderingContext2D, p: number, C: ThemePalette, strings: VideoCanvasStrings): void {
  ctx.save();
  ctx.translate(540, 620);
  ctx.strokeStyle = C.glow;
  ctx.lineWidth = 2;
  ctx.globalAlpha *= 0.25;
  for (let j = 0; j < 14; j++) {
    ctx.beginPath();
    const r = 170 + j * 34 + p * 26;
    for (let a = 0; a <= 360; a += 6) {
      const rad = (a * Math.PI) / 180;
      const n = r * (1 + 0.06 * Math.sin(4 * rad + j * 0.2 + p * 2));
      const x = n * Math.cos(rad);
      const y = n * Math.sin(rad);
      if (a === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }
  ctx.restore();

  const logoS = easeOutBack(segProgress(p, 0.0, 0.28));
  drawBrandMarkPath(ctx, 540, 325, (0.75 + 0.25 * logoS) * 3.1, C.accent);

  const bP = easeOutCubic(segProgress(p, 0.04, 0.30));
  ctx.save();
  ctx.globalAlpha *= 0.4 + 0.6 * bP;
  drawFittedText(ctx, strings.introBadge, 540, 445 + (1 - bP) * 18, 900, 800, 40, MONO, C.accent);
  ctx.restore();

  const yP = easeOutBack(segProgress(p, 0.08, 0.46));
  ctx.save();
  ctx.translate(540, 725);
  ctx.scale(0.84 + 0.16 * yP, 0.84 + 0.16 * yP);
  const titleSize = strings.introHeadline.length > 4 ? 168 : 292;
  drawFittedText(ctx, strings.introHeadline, 0, 0, 940, 900, titleSize, SANS, C.white);
  ctx.restore();

  const sP = easeOutCubic(segProgress(p, 0.28, 0.62));
  ctx.save();
  ctx.globalAlpha *= sP;
  const subY = 840 + (1 - sP) * 28;
  drawFittedText(ctx, strings.introSubtitle, 540, subY, 900, 700, 44, SANS, C.white);

  const pillW = 780;
  const pillH = 74;
  const px = 540 - pillW / 2;
  const py = 905 + (1 - sP) * 28;
  ctx.fillStyle = C.cardBg;
  ctx.strokeStyle = C.cardBorder;
  ctx.lineWidth = 2;
  roundRect(ctx, px, py, pillW, pillH, 37);
  ctx.fill();
  ctx.stroke();
  drawFittedText(ctx, strings.archetype, 540, py + 48, pillW - 50, 700, 29, MONO, C.accent);
  ctx.restore();
}

function drawMetrics(
  ctx: CanvasRenderingContext2D,
  p: number,
  data: PeriodRecapData,
  toggles: MetricToggles,
  C: ThemePalette,
  strings: VideoCanvasStrings,
  lang: string,
): void {
  drawFittedText(ctx, strings.metricsTitle, 540, 220, 920, 800, 44, MONO, C.accent);
  drawFittedText(ctx, strings.metricsSub, 540, 282, 920, 700, 36, SANS, C.sub);

  const cards: { val: number; dec: number; label: string; unit: string; color: string }[] = [];
  if (toggles.sessions) {
    cards.push({ val: data.count, dec: 0, label: strings.sessionsLabel, unit: "", color: C.accent });
  }
  if (toggles.distance && data.meters != null && data.meters > 0) {
    const km = data.meters / 1000;
    cards.push({ val: km, dec: km >= 100 ? 0 : 1, label: strings.distanceLabel, unit: ` ${strings.unitKm}`, color: C.glow });
  }
  if (toggles.hours && data.seconds != null && data.seconds > 0) {
    const hrs = data.seconds / 3600;
    cards.push({ val: hrs, dec: hrs >= 50 ? 0 : 1, label: strings.hoursLabel, unit: ` ${strings.unitHours}`, color: C.accent2 });
  }

  const startY = 345;
  const cardH = cards.length === 3 ? 168 : 210;
  const gap = 22;

  cards.forEach((item, idx) => {
    const sp = easeOutCubic(segProgress(p, 0.04 + idx * 0.09, 0.30 + idx * 0.09));
    const numP = easeOutCubic(segProgress(p, 0.06 + idx * 0.09, 0.50 + idx * 0.06));
    const y = startY + idx * (cardH + gap) + (1 - sp) * 44;

    ctx.save();
    ctx.globalAlpha *= sp;
    ctx.fillStyle = C.cardBg;
    ctx.strokeStyle = C.cardBorder;
    ctx.lineWidth = 2;
    roundRect(ctx, 84, y, 912, cardH, 28);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = item.color;
    roundRect(ctx, 108, y + 30, 10, cardH - 60, 5);
    ctx.fill();

    const cur = item.val * numP;
    const formatted =
      cur.toLocaleString(lang, { minimumFractionDigits: item.dec, maximumFractionDigits: item.dec }) + item.unit;

    drawFittedText(ctx, item.label, 148, y + 62, 760, 700, 26, MONO, C.sub, "left");
    drawFittedText(ctx, formatted, 148, y + cardH - 36, 800, 900, 82, SANS, C.white, "left");
    ctx.restore();
  });

  if (toggles.sports && data.sports.length > 0) {
    const bY = cards.length > 0 ? startY + cards.length * (cardH + gap) + 34 : 520;
    const bp = easeOutCubic(segProgress(p, 0.28, 0.62));
    ctx.save();
    ctx.globalAlpha *= clamp01(bp * 1.4);
    drawFittedText(ctx, strings.sportsTitle, 540, bY, 900, 700, 24, MONO, C.sub);

    const barX = 84;
    const barY = bY + 26;
    const barW = 912;
    const barH = 34;
    ctx.fillStyle = "rgba(255,255,255,0.1)";
    roundRect(ctx, barX, barY, barW, barH, 17);
    ctx.fill();

    ctx.save();
    roundRect(ctx, barX, barY, barW * bp, barH, 17);
    ctx.clip();
    let cx = barX;
    data.sports.forEach(sp => {
      const sw = barW * (sp.pct / 100);
      ctx.fillStyle = sp.color;
      ctx.fillRect(cx, barY, sw + 2, barH);
      cx += sw;
    });
    ctx.restore();

    const cols = Math.min(3, data.sports.length);
    const colW = 900 / cols;
    data.sports.slice(0, cols).forEach((sp, i) => {
      const lx = 90 + i * colW;
      ctx.fillStyle = sp.color;
      ctx.beginPath();
      ctx.arc(lx + 10, barY + 74, 9, 0, Math.PI * 2);
      ctx.fill();
      drawFittedText(ctx, `${strings.sportLabel(sp.sport)} · ${sp.pct}%`, lx + 28, barY + 82, colW - 36, 700, 26, SANS, C.white, "left");
      const subParts: string[] = [];
      if (sp.meters != null && sp.meters > 0) subParts.push(`${Math.round(sp.meters / 1000)} ${strings.unitKm}`);
      if (sp.seconds != null && sp.seconds > 0) subParts.push(`${Math.round((sp.seconds / 3600) * 10) / 10} ${strings.unitHours}`);
      if (!subParts.length) subParts.push(String(sp.count));
      drawFittedText(ctx, subParts.join(" · "), lx + 28, barY + 114, colW - 36, 600, 22, MONO, C.sub, "left");
    });
    ctx.restore();
  }

  if (data.partial) {
    drawFittedText(ctx, strings.partialNote, 540, 1215, 900, 600, 22, MONO, C.sub);
  }
}

function drawRing(
  ctx: CanvasRenderingContext2D,
  p: number,
  data: PeriodRecapData,
  theme: VideoTheme,
  C: ThemePalette,
  strings: VideoCanvasStrings,
): void {
  const isMonth = data.period.kind === "month";
  drawFittedText(ctx, strings.ringTitle, 540, 200, 920, 800, 46, MONO, C.accent);
  drawFittedText(ctx, strings.ringSub, 540, 255, 920, 600, 27, SANS, C.sub);

  const days = data.daily;
  const sweep = easeInOut(segProgress(p, 0.04, 0.78));
  const shownCount = Math.floor(days.length * sweep);
  let activeSoFar = 0;
  for (let i = 0; i < shownCount && i < days.length; i++) {
    if (days[i] > 0) activeSoFar += 1;
  }

  ctx.save();
  ctx.translate(540, 645);

  const glow = ctx.createRadialGradient(0, 0, 120, 0, 0, 445);
  glow.addColorStop(0, C.ink);
  glow.addColorStop(0.28, theme === "night" ? "rgba(34,84,166,0.75)" : "rgba(175,38,93,0.72)");
  glow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, 445, 0, Math.PI * 2);
  ctx.fill();

  const rayGrad = ctx.createLinearGradient(0, -160, 0, -355);
  rayGrad.addColorStop(0, theme === "night" ? "#00c1f6" : "#ff4b68");
  rayGrad.addColorStop(1, C.accent);

  const step = (Math.PI * 2) / Math.max(1, days.length);
  const barW = isMonth ? 12 : 3.2;

  for (let i = 0; i < days.length; i++) {
    const visible = i <= shownCount;
    const justLit = Math.max(0, 1 - (shownCount - i) / (isMonth ? 3 : 16));
    ctx.save();
    ctx.rotate(i * step);
    if (!visible) {
      ctx.fillStyle = "rgba(255,255,255,0.1)";
      ctx.fillRect(-barW / 2, -165, barW, -16);
    } else {
      const val = days[i];
      ctx.fillStyle = val ? rayGrad : "rgba(255,255,255,0.22)";
      const targetLen = val ? 112 + Math.min(2, val - 1) * 34 + justLit * 22 : 18;
      ctx.fillRect(-barW / 2, -165, barW, -targetLen);
    }
    ctx.restore();
  }

  if (sweep > 0.01 && sweep < 0.99) {
    ctx.save();
    ctx.rotate(sweep * Math.PI * 2);
    ctx.strokeStyle = C.white;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, -150);
    ctx.lineTo(0, -365);
    ctx.stroke();
    ctx.restore();
  }

  if (!isMonth) {
    for (let m = 0; m < 12; m++) {
      const ang = ((m + 0.5) / 12) * Math.PI * 2;
      const lit = sweep >= m / 12;
      drawFittedText(
        ctx,
        strings.bucketLabels[m] ?? String(m + 1),
        376 * Math.sin(ang),
        9 - 376 * Math.cos(ang),
        76,
        700,
        24,
        MONO,
        lit ? C.accent : "rgba(255,255,255,0.3)",
      );
    }
  } else {
    [1, 8, 15, 22, Math.min(29, days.length)].forEach(d => {
      const ang = ((d - 1) / Math.max(1, days.length)) * Math.PI * 2;
      drawFittedText(ctx, String(d), 376 * Math.sin(ang), 9 - 376 * Math.cos(ang), 76, 700, 26, MONO, C.accent);
    });
  }

  drawFittedText(ctx, String(activeSoFar), 0, 24, 270, 900, 118, SANS, C.white);
  drawFittedText(ctx, strings.activeDaysLabel, 0, 68, 260, 700, 22, MONO, C.accent);
  ctx.restore();

  const hP = easeOutCubic(segProgress(p, 0.52, 0.84));
  ctx.save();
  ctx.globalAlpha *= hP;
  const hy = 1095 + (1 - hP) * 32;
  ctx.fillStyle = C.cardBg;
  ctx.strokeStyle = C.cardBorder;
  ctx.lineWidth = 2;
  roundRect(ctx, 110, hy, 860, 128, 26);
  ctx.fill();
  ctx.stroke();
  drawFittedText(ctx, strings.peakLine, 540, hy + 56, 800, 800, 31, SANS, C.white);
  drawFittedText(ctx, strings.regularityLine, 540, hy + 98, 800, 700, 25, MONO, C.accent);
  ctx.restore();
}

function drawPeaks(
  ctx: CanvasRenderingContext2D,
  p: number,
  data: PeriodRecapData,
  C: ThemePalette,
  strings: VideoCanvasStrings,
): void {
  const buckets = data.buckets;
  const high = Math.max(1, ...buckets);
  const grow = easeOutCubic(segProgress(p, 0.06, 0.62));
  const lineDraw = easeInOut(segProgress(p, 0.22, 0.82));

  drawFittedText(ctx, strings.peaksTitle, 540, 210, 920, 800, 46, MONO, C.accent);
  drawFittedText(ctx, strings.peaksSub, 540, 266, 920, 600, 28, SANS, C.sub);

  ctx.save();
  ctx.globalAlpha *= 0.22;
  drawFittedText(
    ctx,
    strings.introHeadline,
    540,
    520,
    940,
    900,
    strings.introHeadline.length > 4 ? 170 : 320,
    SANS,
    C.white,
  );
  ctx.restore();

  const sunY = 580 - grow * 45;
  ctx.fillStyle = C.accent;
  ctx.beginPath();
  ctx.arc(785, sunY, 96, 0, Math.PI * 2);
  ctx.fill();

  const stepX = buckets.length > 1 ? 924 / (buckets.length - 1) : 0;
  const points = buckets.map((v, i) => ({
    x: 78 + i * stepX,
    y: 840 - ((310 * v) / high) * grow,
  }));

  function drawRidge(offset: number, fill: string, shade: string): void {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(-20, 860 + offset);
    points.forEach(({ x, y }, i) => {
      const prev = points[i - 1]?.y ?? 770;
      const valley = Math.max(y, prev) + (buckets[i] ? 42 * grow : 0);
      ctx.lineTo(x - stepX * 0.48, valley + offset);
      ctx.lineTo(x, y + offset);
    });
    ctx.lineTo(1100, 860 + offset);
    ctx.lineTo(1100, 1950);
    ctx.lineTo(-20, 1950);
    ctx.closePath();
    ctx.fill();

    points.forEach(({ x, y }, i) => {
      if (!buckets[i]) return;
      ctx.fillStyle = shade;
      ctx.beginPath();
      ctx.moveTo(x, y + offset);
      ctx.lineTo(x - stepX * 0.48, Math.max(y, points[i - 1]?.y ?? 770) + offset + 42 * grow);
      ctx.lineTo(x - stepX * 0.14, y + offset + 38);
      ctx.lineTo(x - stepX * 0.22, y + offset + 68);
      ctx.closePath();
      ctx.fill();
    });
  }

  drawRidge(0, C.ridge1, C.shade1);
  drawRidge(64, C.ridge2, C.shade2);
  drawRidge(134, C.ridge3, C.shade3);

  const totalSegs = Math.max(1, points.length - 1);
  const drawnSegs = totalSegs * lineDraw;
  ctx.lineWidth = 4;
  ctx.strokeStyle = C.white;
  ctx.beginPath();
  for (let i = 0; i < points.length; i++) {
    if (i === 0) {
      ctx.moveTo(points[0].x, points[0].y);
    } else if (i <= Math.floor(drawnSegs)) {
      ctx.lineTo(points[i].x, points[i].y);
    } else if (i === Math.floor(drawnSegs) + 1) {
      const frac = drawnSegs - Math.floor(drawnSegs);
      ctx.lineTo(
        points[i - 1].x + (points[i].x - points[i - 1].x) * frac,
        points[i - 1].y + (points[i].y - points[i - 1].y) * frac,
      );
    }
  }
  ctx.stroke();

  points.forEach(({ x, y }, i) => {
    const lit = i <= drawnSegs + 0.05;
    const isPeak = i === data.peakIndex && data.peakCount > 0;
    if (lit) {
      ctx.fillStyle = isPeak ? C.accent : C.ink;
      ctx.beginPath();
      ctx.arc(x, y, isPeak ? 12 : 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = C.white;
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    drawFittedText(ctx, String(buckets[i]), x, 945, 72, 800, 30, SANS, isPeak ? C.accent : C.white);
    drawFittedText(ctx, strings.bucketLabels[i] ?? "", x, 985, 76, 700, 22, MONO, C.sub);
  });

  const cp = easeOutBack(segProgress(p, 0.56, 0.86));
  if (cp > 0.01 && data.peakCount > 0 && points[data.peakIndex]) {
    const peakPt = points[data.peakIndex];
    ctx.save();
    ctx.translate(Math.max(230, Math.min(850, peakPt.x)), peakPt.y - 72);
    ctx.scale(cp, cp);
    ctx.fillStyle = C.accent;
    roundRect(ctx, -170, -34, 340, 56, 28);
    ctx.fill();
    drawFittedText(ctx, strings.peakBadge, 0, 4, 310, 800, 26, SANS, C.ink);
    ctx.restore();
  }
}

function drawStreak(
  ctx: CanvasRenderingContext2D,
  p: number,
  data: PeriodRecapData,
  theme: VideoTheme,
  C: ThemePalette,
  strings: VideoCanvasStrings,
  lang: string,
): void {
  drawFittedText(ctx, strings.streakTitle, 540, 210, 920, 800, 44, MONO, C.accent);
  const st = data.streak;
  if (!st) {
    drawFittedText(ctx, strings.streakEmpty, 540, 620, 860, 700, 38, SANS, C.sub);
    return;
  }

  const pulse = 1 + Math.sin(p * Math.PI * 5) * 0.035;
  const countP = easeOutCubic(segProgress(p, 0.06, 0.58));
  const shownWeeks = Math.max(1, Math.round(st.weeks * countP));

  ctx.save();
  ctx.translate(540, 445);
  ctx.scale(pulse, pulse);
  ctx.save();
  ctx.translate(-175, -72);
  const flameGrad = ctx.createLinearGradient(0, -85, 0, 75);
  flameGrad.addColorStop(0, C.accent);
  flameGrad.addColorStop(1, C.glow);
  ctx.fillStyle = flameGrad;
  ctx.beginPath();
  ctx.moveTo(0, -82);
  ctx.bezierCurveTo(42, -32, 62, 6, 48, 44);
  ctx.bezierCurveTo(38, 70, 18, 78, 0, 78);
  ctx.bezierCurveTo(-24, 78, -50, 62, -52, 26);
  ctx.bezierCurveTo(-54, -8, -28, -32, -16, -54);
  ctx.bezierCurveTo(-8, -36, -6, -24, 0, -82);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = C.white;
  ctx.beginPath();
  ctx.moveTo(2, -16);
  ctx.bezierCurveTo(22, 12, 26, 36, 14, 54);
  ctx.bezierCurveTo(6, 66, -12, 62, -18, 44);
  ctx.bezierCurveTo(-24, 24, -8, 4, 2, -16);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  drawFittedText(ctx, String(shownWeeks), 48, 0, 620, 900, 218, SANS, C.white);
  ctx.restore();

  drawFittedText(ctx, strings.streakUnit, 540, 535, 900, 800, 44, MONO, C.accent);
  const fmt = (d: string) => new Date(d).toLocaleDateString(lang, { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
  drawFittedText(ctx, `${fmt(st.start)} — ${fmt(st.end)}`, 540, 595, 900, 600, 31, SANS, C.sub);

  const totalTiles = Math.min(52, st.weeks);
  const cols = totalTiles <= 6 ? totalTiles : Math.min(13, Math.ceil(totalTiles / 2));
  const rows = Math.ceil(totalTiles / cols);
  const tileGap = 14;
  const tileSize = Math.min(74, Math.floor((880 - tileGap * (cols - 1)) / cols));
  const gridW = cols * tileSize + (cols - 1) * tileGap;
  const gridH = rows * tileSize + (rows - 1) * tileGap;
  const gx = 540 - gridW / 2;
  const gy = 745 - gridH / 2;

  const waveP = segProgress(p, 0.12, 0.72);
  for (let i = 0; i < totalTiles; i++) {
    const r = Math.floor(i / cols);
    const col = i % cols;
    const x = gx + col * (tileSize + tileGap);
    const y = gy + r * (tileSize + tileGap);
    const tileStart = (i / Math.max(1, totalTiles)) * 0.82;
    const lit = easeOutBack(clamp01((waveP - tileStart) / 0.18));

    ctx.save();
    ctx.translate(x + tileSize / 2, y + tileSize / 2);
    ctx.scale(0.65 + 0.35 * lit, 0.65 + 0.35 * lit);
    ctx.fillStyle = lit > 0.05 ? (theme === "night" ? "#26cfad" : "#ff7e52") : "rgba(255,255,255,0.12)";
    roundRect(ctx, -tileSize / 2, -tileSize / 2, tileSize, tileSize, 14);
    ctx.fill();
    if (lit > 0.3) {
      ctx.fillStyle = "rgba(255,255,255,0.28)";
      roundRect(ctx, -tileSize / 2 + 6, -tileSize / 2 + 6, tileSize - 12, (tileSize - 12) * 0.38, 8);
      ctx.fill();
    }
    ctx.restore();
  }

  const sp = easeOutCubic(segProgress(p, 0.50, 0.82));
  ctx.save();
  ctx.globalAlpha *= sp;
  const by = 965 + (1 - sp) * 32;
  ctx.fillStyle = C.cardBg;
  ctx.strokeStyle = C.cardBorder;
  ctx.lineWidth = 2;
  roundRect(ctx, 110, by, 860, 146, 28);
  ctx.fill();
  ctx.stroke();

  if (st.seconds != null && st.seconds > 0) {
    drawFittedText(ctx, String(st.sessions), 325, by + 70, 380, 900, 46, SANS, C.white);
    drawFittedText(ctx, strings.streakSessionsLabel, 325, by + 112, 380, 700, 22, MONO, C.sub);
    ctx.fillStyle = "rgba(255,255,255,0.18)";
    ctx.fillRect(540, by + 28, 2, 90);
    const hrs = (st.seconds / 3600).toLocaleString(lang, { maximumFractionDigits: 1 });
    drawFittedText(ctx, `${hrs} ${strings.unitHours}`, 755, by + 70, 380, 900, 46, SANS, C.accent);
    drawFittedText(ctx, strings.streakHoursLabel, 755, by + 112, 380, 700, 22, MONO, C.sub);
  } else {
    drawFittedText(ctx, String(st.sessions), 540, by + 70, 760, 900, 50, SANS, C.white);
    drawFittedText(ctx, strings.streakSessionsLabel, 540, by + 112, 760, 700, 23, MONO, C.accent);
  }
  ctx.restore();
}

function drawMedals(
  ctx: CanvasRenderingContext2D,
  p: number,
  selected: readonly RecapAchievement[],
  C: ThemePalette,
  strings: VideoCanvasStrings,
): void {
  drawFittedText(ctx, strings.medalsTitle, 540, 200, 920, 800, 44, MONO, C.accent);
  drawFittedText(ctx, strings.medalsSub, 540, 255, 920, 600, 28, SANS, C.sub);

  if (!selected.length) return;
  const wallStart = selected.length === 1 ? 1.1 : 0.72;

  if (p < wallStart) {
    const slotDur = wallStart / selected.length;
    const idx = Math.min(selected.length - 1, Math.floor(p / slotDur));
    const lp = clamp01((p - idx * slotDur) / slotDur);
    const medal = selected[idx];
    const img = getCachedPatch(medal.scene, medal.level);

    const pop = easeOutBack(segProgress(lp, 0.0, 0.24));
    const fadeOut = 1 - easeInOut(segProgress(lp, 0.88, 1.0));
    const mAlpha = clamp01(Math.min(segProgress(lp, 0, 0.11), fadeOut));

    ctx.save();
    ctx.globalAlpha *= mAlpha;

    const halo = ctx.createRadialGradient(540, 600, 60, 540, 600, 340);
    halo.addColorStop(0, `${SCENE_ACCENTS[medal.scene]}66`);
    halo.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(540, 600, 340, 0, Math.PI * 2);
    ctx.fill();

    const size = 470 * (0.72 + 0.28 * pop);
    const rot = (1 - pop) * -0.14;
    ctx.save();
    ctx.translate(540, 600);
    ctx.rotate(rot);
    if (img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, -size / 2, -size / 2, size, size);
    } else {
      ctx.fillStyle = SCENE_ACCENTS[medal.scene];
      ctx.beginPath();
      ctx.arc(0, 0, size * 0.44, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    const rp = easeOutCubic(segProgress(lp, 0.10, 0.30));
    drawFittedText(ctx, strings.medalTitleOf(medal), 540, 960 + (1 - rp) * 28, 920, 900, 66, SANS, C.white);
    drawFittedText(ctx, strings.medalSubOf(medal), 540, 1030 + (1 - rp) * 28, 900, 600, 34, SANS, C.accent);

    for (let i = 0; i < selected.length; i++) {
      ctx.fillStyle = i === idx ? C.accent : "rgba(255,255,255,0.25)";
      ctx.beginPath();
      ctx.arc(540 + (i - (selected.length - 1) / 2) * 28, 1130, i === idx ? 8 : 5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  } else {
    const wp = easeOutCubic(segProgress(p, wallStart, 0.92));
    const cols = selected.length <= 2 ? selected.length : selected.length <= 4 ? 2 : 3;
    const rows = Math.ceil(selected.length / cols);
    const cellW = Math.min(400, 920 / cols);
    const cellH = Math.min(360, 740 / rows);
    const imgSize = Math.min(cellW * 0.72, cellH * 0.72);

    selected.forEach((medal, i) => {
      const r = Math.floor(i / cols);
      const inRow = Math.min(cols, selected.length - r * cols);
      const col = i % cols;
      const x = 540 + (col - (inRow - 1) / 2) * cellW;
      const y = 695 + (r - (rows - 1) / 2) * cellH;
      const itemP = easeOutBack(clamp01((wp - i * 0.06) / 0.55));
      const img = getCachedPatch(medal.scene, medal.level);

      ctx.save();
      ctx.translate(x, y);
      ctx.scale(itemP, itemP);
      if (img.complete && img.naturalWidth > 0) {
        ctx.drawImage(img, -imgSize / 2, -imgSize / 2 - 22, imgSize, imgSize);
      } else {
        ctx.fillStyle = SCENE_ACCENTS[medal.scene];
        ctx.beginPath();
        ctx.arc(0, -22, imgSize * 0.44, 0, Math.PI * 2);
        ctx.fill();
      }
      drawFittedText(ctx, strings.medalTitleOf(medal), 0, imgSize / 2 + 16, cellW - 22, 800, 26, SANS, C.white);
      ctx.restore();
    });
  }
}

function drawCompare(
  ctx: CanvasRenderingContext2D,
  p: number,
  selected: readonly RecapComparison[],
  C: ThemePalette,
  strings: VideoCanvasStrings,
): void {
  drawFittedText(ctx, strings.compareTitle, 540, 215, 920, 800, 44, MONO, C.accent);
  drawFittedText(ctx, strings.compareSub, 540, 272, 920, 600, 28, SANS, C.sub);

  if (!selected.length) return;
  const cardH = selected.length === 3 ? 215 : 265;
  const gap = 28;
  const totalH = selected.length * cardH + (selected.length - 1) * gap;
  const startY = 740 - totalH / 2;

  selected.forEach((item, idx) => {
    const sp = easeOutBack(segProgress(p, 0.04 + idx * 0.11, 0.32 + idx * 0.11));
    const y = startY + idx * (cardH + gap);
    const card = strings.compareCardOf(item);

    ctx.save();
    ctx.globalAlpha *= clamp01(sp * 1.3);
    ctx.translate(540, y + cardH / 2);
    ctx.scale(0.86 + 0.14 * sp, 0.86 + 0.14 * sp);

    ctx.fillStyle = C.cardBg;
    ctx.strokeStyle = C.cardBorder;
    ctx.lineWidth = 2.5;
    roundRect(ctx, -456, -cardH / 2, 912, cardH, 32);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = C.glow;
    ctx.beginPath();
    ctx.arc(-368, 0, 52, 0, Math.PI * 2);
    ctx.fill();
    drawFittedText(ctx, card.badge, -368, 12, 86, 900, 32, MONO, C.white, "center");

    drawFittedText(ctx, card.big, -280, -8, 690, 900, 54, SANS, C.accent, "left");
    drawFittedText(ctx, card.detail, -280, 48, 690, 600, 29, SANS, C.white, "left");
    ctx.restore();
  });
}

function drawOutro(
  ctx: CanvasRenderingContext2D,
  p: number,
  data: PeriodRecapData,
  C: ThemePalette,
  strings: VideoCanvasStrings,
  lang: string,
): void {
  const pop = easeOutBack(segProgress(p, 0.05, 0.42));
  drawBrandMarkPath(ctx, 540, 430, pop * 3.4, C.accent);

  drawFittedText(ctx, "ENDURANCE HUNTERS", 540, 565, 920, 900, 68, SANS, C.white);
  drawFittedText(ctx, strings.outroSubtitle, 540, 635, 920, 600, 34, SANS, C.sub);

  const sp = easeOutCubic(segProgress(p, 0.20, 0.56));
  ctx.save();
  ctx.globalAlpha *= sp;
  const sy = 720 + (1 - sp) * 28;
  ctx.fillStyle = C.cardBg;
  ctx.strokeStyle = C.cardBorder;
  ctx.lineWidth = 2;
  roundRect(ctx, 90, sy, 900, 150, 30);
  ctx.fill();
  ctx.stroke();

  // Never duplicate active days when both distance and duration are missing.
  const cols: [string, string][] = [[String(data.count), strings.sessionsLabel]];
  if (data.meters != null && data.meters > 0) {
    cols.push([
      (data.meters / 1000).toLocaleString(lang, { maximumFractionDigits: data.meters >= 100_000 ? 0 : 1 }),
      strings.distanceLabel,
    ]);
  }
  if (data.seconds != null && data.seconds > 0) {
    cols.push([
      (data.seconds / 3600).toLocaleString(lang, { maximumFractionDigits: data.seconds >= 180_000 ? 0 : 1 }),
      strings.hoursLabel,
    ]);
  }
  if (cols.length < 3) {
    cols.push([String(data.days), strings.activeDaysLabel]);
  }

  const slotW = 900 / cols.length;
  cols.forEach(([val, lbl], i) => {
    const cx = 90 + slotW * (i + 0.5);
    drawFittedText(ctx, val, cx, sy + 76, slotW - 36, 900, 54, SANS, C.white);
    drawFittedText(ctx, lbl, cx, sy + 116, slotW - 36, 700, 20, MONO, C.accent);
  });

  const cp = easeOutBack(segProgress(p, 0.42, 0.78));
  ctx.save();
  ctx.translate(540, 1005);
  ctx.scale(cp, cp);
  ctx.fillStyle = C.accent;
  roundRect(ctx, -380, -44, 760, 88, 44);
  ctx.fill();
  if ("direction" in ctx) {
    ctx.direction = "ltr";
  }
  drawFittedText(ctx, `${strings.outroCta} · ${strings.serviceDomain}`, 0, 10, 710, 800, 27, SANS, C.ink);
  ctx.restore();
  ctx.restore();
}
