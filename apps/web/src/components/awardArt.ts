// Patch artwork is entirely local. Only this fixed palette and our own paths enter the SVG.
const palettes = {
  run: ["#ff6442", "#ffc06a", "#92345b", "#381d43", "#170f2c"],
  ride: ["#f6a01e", "#ffe897", "#db5133", "#66233c", "#241533"],
  swim: ["#20bbdc", "#bdfbd4", "#047aab", "#0f4178", "#071a43"],
  crew: ["#a687ff", "#ffd2a5", "#6e47b7", "#3b2870", "#170f36"],
  week: ["#26cfad", "#ddff90", "#198b7c", "#134652", "#08232e"],
  finish: ["#fe557d", "#ffcb74", "#af3360", "#62234d", "#260f30"],
};
export type Scene = keyof typeof palettes;
export type Poster = { date?: string; level?: number; scene: Scene; headline: string; caption: string; signature: string };
export type Format = "4x5" | "9x16";
const ivory = "#fff3cf";

function runner(ink: string, jersey: string) {
  return `<g fill="${ink}">
    <path d="M-6 -162q-6 -11 0 -21l-4 -4 14 -5q23 -7 23 11l4 9 -5 2 -1 11 -11 -1 -4 15 -19 -5Z"/>
    <path d="M-14 -154q10 -7 26 0l5 17 -17 39 -9 20 -30 -8 12 -32Z"/>
    <path d="M-36 -96l30 7 31 4q11 1 12 14l7 59 20 7 -1 5 -33 0 -12 -57 -45 -3 -18 -7Z"/>
    <path d="M-23 -73l-34 39 -55 -20 -9 12 -6 -3 10 -27 53 11 27 -35Z"/>
    <path fill="${jersey}" d="M-12 -154l18 -3 10 13 -11 29 -18 19 -22 -5 7 -26Z"/>
    <path d="M-13 -151l-36 14 -20 37 8 4 23 -29 24 -3Z"/>
    <path d="M7 -149q8 -2 13 6l14 22 28 -17 7 4 -28 32 -11 2 -29 -32Z"/>
    <path fill="${ivory}" d="M-11 -186q26 -13 39 5l11 2 -1 4 -46 -2Z"/>
    <path fill="${jersey}" d="M30 -4h30l5 5H31Z M-130 -45l10 -28 4 2 -9 30Z"/>
  </g>`;
}

function rider(ink: string, accent: string) {
  return `<g stroke="${ink}" fill="none" stroke-width="7" stroke-linejoin="round">
    <circle cx="-81" cy="-51" r="49"/><circle cx="81" cy="-51" r="49"/>
    <path d="M-81 -51h72l-28 -78 -44 78 54 -56 77 -8 -59 64m90 0 -33 -77 17 -1q25 0 13 19l-7 4M-58 -128h37"/>
    <circle cx="-9" cy="-51" r="11"/>
    <path stroke-width="14" d="M-47 -127l9 49 44 18"/>
    <path stroke-width="20" d="M-40 -128l40 23 -18 72"/>
    <path d="M-21 -35l23 12h-24Z" fill="${ink}"/>
    <path d="M-63 -131q7 -40 65 -49l25 14 6 25 -37 8 -29 20Z" fill="${ink}"/>
    <path d="M-55 -151q49 -39 74 -14l-28 29Z" fill="${accent}" stroke="none"/>
    <path stroke-width="14" d="M8 -156l20 31 40 -4"/>
    <path fill="${ink}" d="M20 -174q14 -26 39 -8l1 15 -8 15 -26 -7Z"/>
    <path fill="${ivory}" d="M5 -185q46 -27 60 6l-34 -1Z"/>
  </g>`;
}

function landscape(scene: Scene) {
  const [bright, light, mid, deep, ink] = palettes[scene];
  const water = scene === "swim";
  const trees = [37, 56, 82, 109, 134, 421, 443, 470, 486].map((x, i) =>
    `<path fill="${deep}" transform="translate(${x} 367) scale(${[1.6,1.1,1.4,.88,.62,.67,1.2,.95,1.55][i]})" d="M0 -105l14 42h-6l12 30h-7l15 35h-56l15 -35h-7l12 -30h-6Z"/>`).join("");
  const athlete = scene === "ride" ? rider(ink, light)
    : scene === "crew" ? `<g transform="translate(-84 -5) scale(.72)">${runner(deep, bright)}</g>
      <g transform="translate(93 1) scale(.8)">${runner(deep, bright)}</g>${runner(ink, bright)}`
    : runner(ink, bright);
  return `<path fill="${mid}" d="M0 217L68 153 122 221 174 189 271 273 345 184 366 211 412 154 520 224V460H0Z"/>
    <path fill="${light}" d="M37 192L68 153 115 214 74 184 82 210 62 177Z M353 224L412 154 467 197 416 182 432 219 396 187Z"/>
    <path fill="${deep}" d="M0 184L82 260 117 232 176 276 218 289 288 316 414 247 439 259 512 204V495H0Z"/>
    ${water ? `<path fill="${bright}" d="M0 272H512V512H0Z"/>
    <path fill="${light}" d="M127 279h248l-153 9 96 6 -126 19 147 5 -195 69 45 -42 -88 -9 125 -31 -69 -5 41 -10Z"/>
    <path fill="${ink}" d="M74 349q45 -55 150 -50l75 -63q13 -9 29 2l91 68 -39 -9 -63 -28 -41 47 24 18 -148 52Z"/>
    <circle fill="${ink}" cx="330" cy="323" r="34"/>
    <path fill="${ivory}" d="M296 329q-8 -46 39 -41l17 8 -21 9 -12 18Z"/>
    <path fill="${mid}" d="M0 314Q103 279 202 345T512 313V512H0Z"/>
    <path fill="${light}" d="M46 378Q155 325 257 361T480 323Q396 412 259 380T46 378"/>
    <path fill="${ink}" d="M0 399Q90 350 244 390T512 335V512H0Z"/>`
    : `${trees}<path fill="${ink}" d="M0 345L113 332 189 346 364 344 512 322V512H0Z"/>
      <g transform="translate(263 346) scale(1.12)">${athlete}</g>
      <path fill="${bright}" d="M77 357l224 -5 -48 18 162 -9 -167 23 -43 -1 36 -18Z"/>`}`;
}

export function patchUrl(scene: Scene, level?: number) {
  const rank = level && Number.isInteger(level) && level >= 1 && level <= 8 ? level : 0;
  const stars = Array.from({ length: rank }, (_, i) => {
    const angle = (i - (rank - 1) / 2) * 13;
    return `<use href="#star" transform="rotate(${angle} 256 256) translate(256 427)"/>`;
  }).join("");
  const [bright, light, , deep, ink] = palettes[scene];
  const skyTone = rank ? [bright, "#549ad8", "#ed8842", "#1ca88e", "#eb629d", "#7364d8", "#c3365c", "#356478"][rank - 1] : bright;
  const rim = rank ? ["#f19663", "#c6e4ff", "#ffce53", "#7affc3"][(rank - 1) % 4] : bright;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900" viewBox="0 0 512 512">
    <defs>
      <linearGradient id="sky" x2="0" y2="1"><stop stop-color="${deep}"/><stop offset=".4" stop-color="${skyTone}"/><stop offset=".83" stop-color="${light}"/></linearGradient>
      <clipPath id="cut"><circle cx="256" cy="256" r="222"/></clipPath>
      <path id="star" d="M0 -15L4 -4 15 0 4 4 0 15 -4 4 -15 0 -4 -4Z"/>
    </defs>
    <circle cx="256" cy="256" r="251" fill="${ink}" stroke="${light}" stroke-width="5"/>
    <circle cx="256" cy="256" r="238" fill="none" stroke="${rim}" stroke-width="${rank ? 12 : 6}" stroke-dasharray="${rank ? "24 5" : "2 6"}"/>
    <g clip-path="url(#cut)">
      <rect width="512" height="512" fill="url(#sky)"/>
      <circle cx="256" cy="233" r="146" fill="none" stroke="${light}" stroke-width="2"/>
      <circle cx="${rank ? 180 + rank * 17 : 256}" cy="${rank ? 240 - rank * 6 : 233}" r="${rank ? 76 + rank * 6 : 128}" fill="${light}"/>
      <path fill="${ivory}" d="M12 147l187 6 -124 3Z M309 117l142 2 -43 6Z M240 189l178 -7 -20 7Z"/>
      ${landscape(scene)}
    </g>
    <circle cx="256" cy="256" r="222" fill="none" stroke="${light}" stroke-width="5"/>
    <g fill="${ivory}"><use href="#star" x="174" y="100"/><use href="#star" x="330" y="88"/>
      ${stars || `<use href="#star" x="208" y="423"/><use href="#star" x="304" y="423"/>
      <use href="#star" transform="translate(256 426) scale(1.55)"/>`}</g>
  </svg>`;
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
}

export async function paintPoster(award: Poster, format: Format): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = format === "9x16" ? 1920 : 1350;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("Canvas unavailable");
  const image = new Image();
  image.src = patchUrl(award.scene, award.level);
  await Promise.all([image.decode(), document.fonts?.load('800 52px "JetBrains Mono"', award.caption + award.headline)]);
  const [bright, light, , deep, ink] = palettes[award.scene];
  const height = canvas.height;
  const bg = ctx.createRadialGradient(480, height * .33, 80, 490, height * .38, height * .66);
  bg.addColorStop(0, deep);
  bg.addColorStop(.63, ink);
  bg.addColorStop(1, "#090c17");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 1080, height);

  // The same contour lines extend into the safe margins of tall story images.
  ctx.translate(540, (height - 1350) / 2);
  ctx.lineWidth = 2;
  ctx.strokeStyle = bright;
  ctx.globalAlpha = .23;
  for (let j = 0; j < 45; j++) {
    ctx.beginPath();
    const r = 370 + 14 * j + .17 * j * j;
    for (let i = 0; i <= 360; i++) {
      const a = i * Math.PI / 180;
      const n = r * (1 + .08 * Math.sin(4*a + j*.07) + .055 * Math.cos(7*a - j*.04));
      ctx.lineTo(n * Math.cos(a), 458 + n * Math.sin(a));
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  function label(value: string, y: number, size: number, fill: string, display = false) {
    const c = ctx!;
    c.textAlign = "center";
    c.fillStyle = fill;
    const font = display ? "Arial, sans-serif" : '"JetBrains Mono", monospace';
    c.font = `800 ${size}px ${font}`;
    const fit = Math.min(1, 926 / Math.max(1, c.measureText(value).width));
    c.font = `800 ${size * fit}px ${font}`;
    c.fillText(value, 0, y);
  }
  ctx.save();
  ctx.translate(-235, 51);
  ctx.scale(1.85, 1.85);
  ctx.lineWidth = 3;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = bright;
  ctx.stroke(new Path2D("M2 21 13 4l5 8m-8 9L21 4l9 17H17l4-6"));
  ctx.restore();
  ctx.translate(37, 0);
  label("ENDURANCE HUNTERS", 89, 39, ivory);
  ctx.translate(-37, 0);
  ctx.drawImage(image, -362, 138, 724, 724);
  label(award.headline, 1053, 205, ivory, true);
  label(award.caption, 1147, 54, light);
  if (award.date) label(award.date, 1213, 37, ivory);
  else {
    ctx.fillStyle = bright;
    ctx.fillRect(-49, 1204, 98, 5);
  }
  label(award.signature || "endurance-hunters.org", 1280, 36, ivory);
  return new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(), "image/png"));
}
