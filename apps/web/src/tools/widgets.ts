import en from "../locales/en.json";
import ru from "../locales/ru.json";
import runtime from "./widget-runtime.js?raw";

export const widgetKinds = ["pace", "power", "speed", "finish", "ftp", "tri", "countdown", "pulse"] as const;
export type WidgetKind = typeof widgetKinds[number];
type Language = "ru" | "en";
const defaults = {
  pace: { distance: "10", duration: "50:00" },
  power: { watts: "240", weight: "75" },
  speed: { distance: "40", duration: "1:20:00" },
  finish: { distance: "42.195", pace: "5:00" },
  ftp: { ftp: "250", percent: "80" },
  tri: { swim: "30:00", bike: "1:20:00", run: "50:00", transitions: "5:00" },
  countdown: { date: "" },
  pulse: { peak: "180", lower: "70", upper: "80" },
};

function escapeHtml(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function strings(lang: Language) {
  return (lang === "ru" ? ru : en).widgets;
}

export function widgetDocument(kind: WidgetKind, lang: Language) {
  const t = strings(lang);
  const unit = kind === "finish" || kind === "tri" ? "" : t.units[kind];
  const inputs = Object.entries(defaults[kind]).map(([key, value]) => {
    const attr = key === "date" ? 'type="date"' : value.includes(":") ?
      'data-clock="1" placeholder="' + t.hours + '"' : 'inputmode="decimal"';
    return `<label>${escapeHtml(t.labels[key as keyof typeof t.labels])}<input ${attr} maxlength="12" value="${value}"></label>`;
  }).join("");
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'">
<title>${escapeHtml(t[kind])}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#fff;color:#22232b;font:15px/1.4 system-ui,sans-serif}
main{border:1px solid #d6d6df;border-radius:16px;padding:18px;max-width:620px;margin:auto}
h1{font-size:20px;line-height:1.2;margin:0 0 18px}section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
label{min-width:0;overflow-wrap:anywhere;font-weight:600;font-size:13px;display:grid;align-content:end;gap:6px}input{display:block;width:100%;min-width:0;padding:10px;border-radius:8px;border:1px solid #9999a4;font:16px monospace}
output{display:block;margin:16px 0 0;background:#fdedec;padding:12px;font-weight:700;border-radius:10px;overflow-wrap:anywhere}
@media(max-width:300px){main{padding:12px}section{grid-template-columns:1fr;gap:6px}h1{margin-bottom:10px}input{padding:7px}}
</style></head><body><main data-kind="${kind}" data-unit="${escapeHtml(unit)}" data-invalid="${escapeHtml(t.invalid)}" data-past="${escapeHtml(t.past)}">
<h1>${escapeHtml(t[kind])}</h1><section>${inputs}</section><output aria-live="polite"></output>
${kind === "countdown" || kind === "pulse" ? "<small>"+escapeHtml(kind === "pulse" ? t.pulseHelp : t.dateHelp)+"</small>" : ""}
<noscript>${escapeHtml(t.noscript)}</noscript></main><script>${runtime}</script></body></html>`;
}

export function widgetHeight(kind: WidgetKind) {
  return kind === "pulse" ? 480 : kind === "tri" ? 460 : 340;
}

export function widgetSnippet(kind: WidgetKind, lang: Language, credit = false) {
  const label = escapeHtml(strings(lang)[kind]);
  const link = credit ? `\n<a href="https://endurance-hunters.ru/${lang === "en" ? "en/" : ""}tools" rel="nofollow noreferrer">Endurance Hunters</a>` : "";
  return `<iframe title="${label}" sandbox="allow-scripts" referrerpolicy="no-referrer" width="100%" height="${widgetHeight(kind)}" style="border:0" srcdoc="${escapeHtml(widgetDocument(kind, lang))}"></iframe>${link}`;
}
