import { expect, it } from "vitest";
import { widgetDocument, widgetSnippet, widgetKinds } from "../tools/widgets";

it("packages isolated calculators with no network, storage or parent access", () => {
  for (const lang of ["en", "ru"] as const) for (const kind of widgetKinds) {
    const html = widgetDocument(kind, lang);
    expect(html).toContain("default-src 'none'");
    expect(html).not.toMatch(/fetch\(|https?:|cookie|localStorage|parent\.|postMessage|XMLHttpRequest/);
    const snippet = widgetSnippet(kind, lang);
    const doc = new DOMParser().parseFromString(snippet, "text/html");
    const frame = doc.querySelector("iframe")!;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.srcdoc).toBe(html);
    expect(frame.title.length).toBeGreaterThan(3);
    expect(doc.querySelector("script, a, img")).toBeNull();
  }
});
