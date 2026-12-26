import { domToCanvas } from "modern-screenshot";

export type ScreenRect = {
  x: number;
  y: number;
  width: number;
  height: number;
};

const MAX_EXPORT_DIM = 1600;

function fitCanvas(source: HTMLCanvasElement): HTMLCanvasElement {
  const { width, height } = source;
  if (width <= MAX_EXPORT_DIM && height <= MAX_EXPORT_DIM) {
    return source;
  }
  const ratio = Math.min(MAX_EXPORT_DIM / width, MAX_EXPORT_DIM / height);
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(width * ratio));
  out.height = Math.max(1, Math.round(height * ratio));
  const ctx = out.getContext("2d");
  if (!ctx) return source;
  ctx.drawImage(source, 0, 0, out.width, out.height);
  return out;
}

/**
 * Capture either the entire visible viewport or a user-selected viewport rectangle.
 * Any element marked with `data-feedback-overlay="true"` is excluded from capture.
 */
export async function captureViewportCanvas(crop?: ScreenRect): Promise<HTMLCanvasElement> {
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  const scale = Math.min(window.devicePixelRatio || 1, 2);

  const region: ScreenRect = crop
    ? {
        x: Math.max(0, Math.min(vw - 1, crop.x)),
        y: Math.max(0, Math.min(vh - 1, crop.y)),
        width: Math.max(1, Math.min(vw - Math.max(0, crop.x), crop.width)),
        height: Math.max(1, Math.min(vh - Math.max(0, crop.y), crop.height)),
      }
    : { x: 0, y: 0, width: vw, height: vh };

  const scrollX = window.scrollX || 0;
  const scrollY = window.scrollY || 0;

  const fullCanvas = await domToCanvas(document.documentElement, {
    scale,
    width: vw + scrollX,
    height: vh + scrollY,
    filter: (node) => {
      if (node instanceof HTMLElement && node.dataset.feedbackOverlay === "true") {
        return false;
      }
      return true;
    },
  });

  const cropped = document.createElement("canvas");
  cropped.width = Math.max(1, Math.round(region.width * scale));
  cropped.height = Math.max(1, Math.round(region.height * scale));
  const ctx = cropped.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D context unavailable");
  }
  ctx.drawImage(
    fullCanvas,
    Math.round((region.x + scrollX) * scale),
    Math.round((region.y + scrollY) * scale),
    cropped.width,
    cropped.height,
    0,
    0,
    cropped.width,
    cropped.height,
  );
  return fitCanvas(cropped);
}

export async function loadImageFileToCanvas(file: File): Promise<HTMLCanvasElement> {
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Could not decode image"));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, image.naturalWidth || image.width);
    canvas.height = Math.max(1, image.naturalHeight || image.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Canvas 2D context unavailable");
    }
    ctx.drawImage(image, 0, 0);
    return fitCanvas(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error("Could not export PNG"));
      },
      "image/png",
      0.92,
    );
  });
}
