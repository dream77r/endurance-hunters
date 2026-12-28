import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import iconSvg from "../../public/icon.svg?raw";
import {
  BRAND_MARK_BARS,
  BRAND_MARK_DOT,
  BrandMark,
  drawBrandMark,
} from "../components/BrandMark";

describe("BrandMark", () => {
  it("renders three cadence bars and salmon goal dot using theme tokens", () => {
    const { container } = render(<BrandMark className="h-6 w-6" />);
    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    expect(svg?.getAttribute("class")).toContain("h-6 w-6");

    const rects = Array.from(container.querySelectorAll("rect"));
    expect(rects).toHaveLength(BRAND_MARK_BARS.length);
    BRAND_MARK_BARS.forEach((bar, index) => {
      const rect = rects[index];
      expect(rect?.getAttribute("x")).toBe(String(bar.x));
      expect(rect?.getAttribute("y")).toBe(String(bar.y));
      expect(rect?.getAttribute("width")).toBe(String(bar.width));
      expect(rect?.getAttribute("height")).toBe(String(bar.height));
      expect(rect?.getAttribute("rx")).toBe(String(bar.rx));
      expect(rect?.getAttribute("fill")).toBe("currentColor");
    });

    const dot = container.querySelector("circle");
    expect(dot?.getAttribute("cx")).toBe(String(BRAND_MARK_DOT.cx));
    expect(dot?.getAttribute("cy")).toBe(String(BRAND_MARK_DOT.cy));
    expect(dot?.getAttribute("r")).toBe(String(BRAND_MARK_DOT.r));
    expect(dot?.getAttribute("fill")).toBe("var(--eh-salmon)");
  });

  it("draws the same three-bar and goal-dot geometry onto a Canvas2D context", () => {
    const fillColors: string[] = [];
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      translate: vi.fn(),
      scale: vi.fn(),
      beginPath: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(function (this: { fillStyle: string }) {
        fillColors.push(this.fillStyle);
      }),
      fillStyle: "",
    };

    drawBrandMark(ctx as unknown as CanvasRenderingContext2D, 76, 72, 48, "#22232B", "#F06E50");

    expect(ctx.save).toHaveBeenCalledTimes(1);
    expect(ctx.restore).toHaveBeenCalledTimes(1);
    expect(ctx.arc).toHaveBeenCalledWith(
      BRAND_MARK_DOT.cx,
      BRAND_MARK_DOT.cy,
      BRAND_MARK_DOT.r,
      0,
      Math.PI * 2,
    );
    expect(fillColors).toEqual(["#22232B", "#22232B", "#22232B", "#F06E50"]);
  });

  it("keeps public/icon.svg synchronized with the BrandMark geometry and B1 palette", () => {
    for (const bar of BRAND_MARK_BARS) {
      expect(iconSvg).toContain(
        `x="${bar.x}" y="${bar.y}" width="${bar.width}" height="${bar.height}" rx="${bar.rx}"`,
      );
    }
    expect(iconSvg).toContain(
      `cx="${BRAND_MARK_DOT.cx}" cy="${BRAND_MARK_DOT.cy}" r="${BRAND_MARK_DOT.r}"`,
    );
    expect(iconSvg).toContain('fill="#22232b"');
    expect(iconSvg).toContain('fill="#f06e50"');
    expect(iconSvg).toContain('fill="#ffffff"');
  });
});
