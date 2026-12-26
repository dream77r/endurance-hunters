import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  ApiError,
  apiRequest,
  detailMessage,
  type AiCoachConfigResponse,
  type FeedbackCreatedResponse,
  type FeedbackKind,
} from "../api";
import { INPUT, LABEL, MUTED, PRIMARY_BUTTON, SECONDARY_BUTTON } from "../styles";
import {
  canvasToPngBlob,
  captureViewportCanvas,
  loadImageFileToCanvas,
  type ScreenRect,
} from "./feedbackCapture";
import { useVoiceInput } from "./useVoiceInput";

type ModalMode = "form" | "select-region" | "annotate" | "sent";
type DrawTool = "pen" | "rect" | "arrow";
type Point = { x: number; y: number };

type Stroke =
  | { tool: "pen"; color: string; width: number; points: Point[] }
  | { tool: "rect"; color: string; width: number; start: Point; end: Point }
  | { tool: "arrow"; color: string; width: number; start: Point; end: Point };

const COLORS = [
  { id: "red", value: "#ef4444" },
  { id: "amber", value: "#f59e0b" },
  { id: "ink", value: "#18181b" },
] as const;

function Icon({ d, className = "h-4 w-4 shrink-0" }: { d: string; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
    >
      <path d={d} />
    </svg>
  );
}

const ICONS = {
  bug: "M8 7a4 4 0 0 1 8 0v1h-8V7Zm-1 4h10v4a5 5 0 0 1-10 0v-4ZM4 9l3 2m13-2-3 2M3 14h4m10 0h4M5 19l2.5-2M19 19l-2.5-2M9 4 7.5 2.5M15 4l1.5-1.5",
  idea: "M9 18h6m-5 3h4M12 3a6 6 0 0 0-3.6 10.8c.5.4.8 1 .9 1.7h5.4c.1-.7.4-1.3.9-1.7A6 6 0 0 0 12 3Z",
  region: "M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3",
  fullscreen: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Zm4 14h8",
  upload: "M12 16V5m0 0-4 4m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2",
  pen: "M15.2 4.8a2 2 0 0 1 2.8 2.8L8.5 17.1 4 19l1.9-4.5 9.3-9.7Z",
  rect: "M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Z",
  arrow: "M5 19 19 5m0 0h-7m7 0v7",
  undo: "M9 14 4 9l5-5m-5 5h11a5 5 0 0 1 0 10h-3",
  clear: "M4 7h16m-10 4v6m4-6v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3",
  retake: "M4 4v5h5M20 20v-5h-5M5.5 14A7 7 0 0 0 18 16.5M18.5 10A7 7 0 0 0 6 7.5",
  check: "M5 13l4 4L19 7",
  send: "M21 3 10 14m11-11-7 18-4-7-7-4 18-7Z",
  mic: "M12 3a3 3 0 0 0-3 3v6a3 3 0 1 0 6 0V6a3 3 0 0 0-3-3Zm-6 9a6 6 0 0 0 12 0m-6 6v3m-3 0h6",
};

const MIN_SELECTION_PX = 20;

function drawStroke(ctx: CanvasRenderingContext2D, stroke: Stroke): void {
  ctx.save();
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineWidth = stroke.width;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (stroke.tool === "pen") {
    if (stroke.points.length === 0) {
      ctx.restore();
      return;
    }
    ctx.beginPath();
    ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
    if (stroke.points.length === 1) {
      ctx.lineTo(stroke.points[0].x + 0.1, stroke.points[0].y + 0.1);
    } else {
      for (let i = 1; i < stroke.points.length; i += 1) {
        ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
      }
    }
    ctx.stroke();
  } else if (stroke.tool === "rect") {
    const x = Math.min(stroke.start.x, stroke.end.x);
    const y = Math.min(stroke.start.y, stroke.end.y);
    const w = Math.abs(stroke.end.x - stroke.start.x);
    const h = Math.abs(stroke.end.y - stroke.start.y);
    ctx.strokeRect(x, y, w, h);
  } else if (stroke.tool === "arrow") {
    const { start, end } = stroke;
    ctx.beginPath();
    ctx.moveTo(start.x, start.y);
    ctx.lineTo(end.x, end.y);
    ctx.stroke();

    const angle = Math.atan2(end.y - start.y, end.x - start.x);
    const headLen = Math.max(12, stroke.width * 4);
    ctx.beginPath();
    ctx.moveTo(end.x, end.y);
    ctx.lineTo(
      end.x - headLen * Math.cos(angle - Math.PI / 6),
      end.y - headLen * Math.sin(angle - Math.PI / 6),
    );
    ctx.lineTo(
      end.x - headLen * Math.cos(angle + Math.PI / 6),
      end.y - headLen * Math.sin(angle + Math.PI / 6),
    );
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

export type FeedbackModalProps = {
  open: boolean;
  onClose: () => void;
  hasSession: boolean;
  defaultEmail?: string | null;
  captureFn?: (crop?: ScreenRect) => Promise<HTMLCanvasElement>;
};

export function FeedbackModal({
  open,
  onClose,
  hasSession,
  defaultEmail,
  captureFn = captureViewportCanvas,
}: FeedbackModalProps) {
  const { t, i18n } = useTranslation();
  const [mode, setMode] = useState<ModalMode>("form");
  const [kind, setKind] = useState<FeedbackKind>("bug");
  const [message, setMessage] = useState("");
  const [contactEmail, setContactEmail] = useState(defaultEmail ?? "");
  const [capturing, setCapturing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverVoice, setServerVoice] = useState<{
    available: boolean;
    stream: boolean;
  }>({ available: false, stream: false });

  const messageRef = useRef(message);
  const voiceBaseMessageRef = useRef<string | null>(null);
  useEffect(() => {
    messageRef.current = message;
  }, [message]);

  const appendTranscript = useCallback((text: string) => {
    voiceBaseMessageRef.current = null;
    setMessage((current) => {
      const base = current.trimEnd();
      const next = (base ? `${base} ${text}` : text).slice(0, 4000);
      messageRef.current = next;
      return next;
    });
  }, []);

  const handlePartialTranscript = useCallback((text: string) => {
    if (voiceBaseMessageRef.current === null) {
      voiceBaseMessageRef.current = messageRef.current.trimEnd();
    }
    const base = voiceBaseMessageRef.current;
    const next = (base ? `${base} ${text}` : text).slice(0, 4000);
    messageRef.current = next;
    setMessage(next);
  }, []);

  const voiceLocale = (i18n.resolvedLanguage ?? "ru").startsWith("en") ? "en" : "ru";
  const voice = useVoiceInput({
    locale: voiceLocale,
    onTranscript: appendTranscript,
    onPartialTranscript: handlePartialTranscript,
    serverVoiceAvailable: serverVoice.available,
    serverVoiceStreamAvailable: serverVoice.stream,
  });

  useEffect(() => {
    if (!voice.listening && !voice.connecting && !voice.transcribing) {
      voiceBaseMessageRef.current = null;
    }
  }, [voice.connecting, voice.listening, voice.transcribing]);

  useEffect(() => {
    if (!open || !hasSession) return;
    const abort = new AbortController();
    apiRequest<AiCoachConfigResponse>("/ai/coach/config", { signal: abort.signal })
      .then((cfg) => {
        if (abort.signal.aborted || !cfg) return;
        setServerVoice({
          available: Boolean(cfg.server_voice_available),
          stream: Boolean(cfg.server_voice_stream_available),
        });
      })
      .catch(() => {
        /* Fallback to browser speech recognition when available. */
      });
    return () => abort.abort();
  }, [open, hasSession]);

  // Selection overlay state
  const [dragStart, setDragStart] = useState<Point | null>(null);
  const [dragCurrent, setDragCurrent] = useState<Point | null>(null);

  // Annotation editor state
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const editCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const activeStrokeRef = useRef<Stroke | null>(null);
  const [tool, setTool] = useState<DrawTool>("pen");
  const [color, setColor] = useState<string>(COLORS[0].value);

  // Final attached screenshot
  const [screenshotBlob, setScreenshotBlob] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Sync default email when profile loads
  useEffect(() => {
    if (defaultEmail && !contactEmail) {
      setContactEmail(defaultEmail);
    }
  }, [defaultEmail, contactEmail]);

  // Clean up preview object URL on change/unmount
  useEffect(() => {
    return () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    };
  }, [previewUrl]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (mode === "select-region") {
        setDragStart(null);
        setDragCurrent(null);
        setMode("form");
      } else if (mode === "annotate") {
        setMode("form");
      } else {
        onClose();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, mode, onClose]);

  const redrawEditor = useCallback((nextStrokes: Stroke[], previewStroke?: Stroke | null) => {
    const base = baseCanvasRef.current;
    const canvas = editCanvasRef.current;
    if (!base || !canvas) return;
    if (canvas.width !== base.width || canvas.height !== base.height) {
      canvas.width = base.width;
      canvas.height = base.height;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(base, 0, 0);
    for (const stroke of nextStrokes) {
      drawStroke(ctx, stroke);
    }
    if (previewStroke) {
      drawStroke(ctx, previewStroke);
    }
  }, []);

  useEffect(() => {
    if (mode === "annotate") {
      redrawEditor(strokes, activeStrokeRef.current);
    }
  }, [mode, strokes, redrawEditor]);

  function resetAll() {
    setMode("form");
    setKind("bug");
    setMessage("");
    setError(null);
    setStrokes([]);
    baseCanvasRef.current = null;
    setScreenshotBlob(null);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }

  function handleClose() {
    voice.stop();
    resetAll();
    onClose();
  }

  async function runCapture(crop?: ScreenRect) {
    setCapturing(true);
    setError(null);
    try {
      // Wait a frame so any modal/overlay updates settle before capture.
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(undefined)));
      const canvas = await captureFn(crop);
      baseCanvasRef.current = canvas;
      setStrokes([]);
      setMode("annotate");
    } catch {
      setError(t("feedback.captureFailed"));
      setMode("form");
    } finally {
      setCapturing(false);
    }
  }

  async function handleFileSelected(file: File | null | undefined) {
    if (!file) return;
    setError(null);
    try {
      const canvas = await loadImageFileToCanvas(file);
      baseCanvasRef.current = canvas;
      setStrokes([]);
      setMode("annotate");
    } catch {
      setError(t("feedback.fileFailed"));
    }
  }

  function handlePaste(event: React.ClipboardEvent) {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          event.preventDefault();
          void handleFileSelected(file);
          return;
        }
      }
    }
  }

  async function commitAnnotation() {
    const canvas = editCanvasRef.current;
    if (!canvas) {
      setMode("form");
      return;
    }
    redrawEditor(strokes, null);
    try {
      const blob = await canvasToPngBlob(canvas);
      setScreenshotBlob(blob);
      const nextUrl = URL.createObjectURL(blob);
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setMode("form");
    } catch {
      setError(t("feedback.captureFailed"));
      setMode("form");
    }
  }

  function removeScreenshot() {
    setScreenshotBlob(null);
    baseCanvasRef.current = null;
    setStrokes([]);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
  }

  function canvasPoint(event: React.PointerEvent<HTMLCanvasElement>): Point {
    const canvas = editCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? canvas.height / rect.height : 1;
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY,
    };
  }

  function strokeWidthForCanvas(): number {
    const canvas = editCanvasRef.current;
    if (!canvas) return 4;
    return Math.max(3, Math.round(Math.max(canvas.width, canvas.height) / 220));
  }

  function onCanvasPointerDown(event: React.PointerEvent<HTMLCanvasElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    const pt = canvasPoint(event);
    const width = strokeWidthForCanvas();
    if (tool === "pen") {
      activeStrokeRef.current = { tool: "pen", color, width, points: [pt] };
    } else if (tool === "rect") {
      activeStrokeRef.current = { tool: "rect", color, width, start: pt, end: pt };
    } else {
      activeStrokeRef.current = { tool: "arrow", color, width, start: pt, end: pt };
    }
    redrawEditor(strokes, activeStrokeRef.current);
  }

  function onCanvasPointerMove(event: React.PointerEvent<HTMLCanvasElement>) {
    const current = activeStrokeRef.current;
    if (!current) return;
    const pt = canvasPoint(event);
    if (current.tool === "pen") {
      current.points.push(pt);
    } else {
      current.end = pt;
    }
    redrawEditor(strokes, current);
  }

  function onCanvasPointerUp() {
    const current = activeStrokeRef.current;
    if (!current) return;
    activeStrokeRef.current = null;
    setStrokes((prev) => [...prev, current]);
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting) return;
    const trimmed = message.trim();
    if (trimmed.length < 3) {
      setError(t("feedback.messageTooShort"));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const form = new FormData();
      form.append("kind", kind);
      form.append("message", trimmed);
      form.append("page_url", window.location.pathname + window.location.search);
      form.append("viewport", `${window.innerWidth}x${window.innerHeight}`);
      form.append("locale", (i18n.resolvedLanguage ?? "ru").startsWith("en") ? "en" : "ru");
      if (contactEmail.trim()) {
        form.append("contact_email", contactEmail.trim());
      }
      if (screenshotBlob) {
        form.append("screenshot", screenshotBlob, "screenshot.png");
      }
      await apiRequest<FeedbackCreatedResponse>("/feedback", {
        method: "POST",
        form,
      });
      setMode("sent");
    } catch (caught) {
      if (caught instanceof ApiError) {
        setError(detailMessage(caught.detail) ?? t("errors.default"));
      } else {
        setError(t("errors.default"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (!open) return null;

  // Region selection overlay
  if (mode === "select-region") {
    const selectionRect: ScreenRect | null =
      dragStart && dragCurrent
        ? {
            x: Math.min(dragStart.x, dragCurrent.x),
            y: Math.min(dragStart.y, dragCurrent.y),
            width: Math.abs(dragCurrent.x - dragStart.x),
            height: Math.abs(dragCurrent.y - dragStart.y),
          }
        : null;

    return (
      <div
        data-feedback-overlay="true"
        role="dialog"
        aria-modal="true"
        aria-label={t("feedback.selectRegionTitle")}
        className="fixed inset-0 z-50 cursor-crosshair select-none bg-black/35"
        style={{ touchAction: "none" }}
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest("[data-feedback-toolbar='true']")) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          const pt = { x: event.clientX, y: event.clientY };
          setDragStart(pt);
          setDragCurrent(pt);
        }}
        onPointerMove={(event) => {
          if (!dragStart) return;
          setDragCurrent({ x: event.clientX, y: event.clientY });
        }}
        onPointerUp={() => {
          if (!dragStart || !dragCurrent) return;
          const rect: ScreenRect = {
            x: Math.min(dragStart.x, dragCurrent.x),
            y: Math.min(dragStart.y, dragCurrent.y),
            width: Math.abs(dragCurrent.x - dragStart.x),
            height: Math.abs(dragCurrent.y - dragStart.y),
          };
          setDragStart(null);
          setDragCurrent(null);
          if (rect.width >= MIN_SELECTION_PX && rect.height >= MIN_SELECTION_PX) {
            void runCapture(rect);
          }
        }}
      >
        <div
          data-feedback-toolbar="true"
          className="fixed left-1/2 top-4 z-10 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--eh-border)] bg-[var(--eh-bg)] px-4 py-2.5 shadow-xl"
        >
          <span className="text-xs font-semibold text-[var(--eh-ink)]">
            {capturing ? t("feedback.capturing") : t("feedback.selectRegionHint")}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={capturing}
              className="rounded-lg bg-[var(--eh-salmon)] px-3 py-1.5 text-xs font-semibold text-white transition hover:opacity-90 disabled:opacity-50"
              onClick={() => void runCapture()}
            >
              {t("feedback.fullScreen")}
            </button>
            <button
              type="button"
              disabled={capturing}
              className="rounded-lg bg-[var(--eh-subtle)] px-3 py-1.5 text-xs font-semibold text-[var(--eh-ink)] transition hover:bg-[var(--eh-subtle-hover)]"
              onClick={() => {
                setDragStart(null);
                setDragCurrent(null);
                setMode("form");
              }}
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>

        {selectionRect && selectionRect.width > 2 && selectionRect.height > 2 ? (
          <div
            className="pointer-events-none fixed rounded-lg border-2 border-[var(--eh-salmon)] bg-[var(--eh-bg)]/10"
            style={{
              left: selectionRect.x,
              top: selectionRect.y,
              width: selectionRect.width,
              height: selectionRect.height,
              boxShadow: "0 0 0 9999px rgba(0, 0, 0, 0.28)",
            }}
          >
            <span className="absolute -bottom-6 right-0 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] text-white">
              {Math.round(selectionRect.width)}×{Math.round(selectionRect.height)}
            </span>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-feedback-overlay="true"
      role="dialog"
      aria-modal="true"
      aria-label={t("feedback.title")}
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 p-0 sm:items-center sm:p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget && mode !== "annotate") {
          handleClose();
        }
      }}
      onPaste={handlePaste}
    >
      <div className="max-h-[92dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl border border-[var(--eh-border)] bg-[var(--eh-bg)] p-5 shadow-2xl sm:rounded-2xl sm:p-6">
        {mode === "sent" ? (
          <div className="space-y-4 py-3 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[var(--eh-blush)] text-[var(--eh-salmon-deep)]">
              <svg className="h-6 w-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M5 13l4 4L19 7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
            <div className="space-y-1">
              <h3 className="text-base font-bold text-[var(--eh-ink)]">
                {t("feedback.sentTitle")}
              </h3>
              <p className={MUTED}>{t("feedback.sentBody")}</p>
            </div>
            <button type="button" className={PRIMARY_BUTTON} onClick={handleClose}>
              {t("feedback.done")}
            </button>
          </div>
        ) : mode === "annotate" ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-base font-bold text-[var(--eh-ink)]">
                {t("feedback.annotateTitle")}
              </h3>
              <button
                type="button"
                className="text-xs font-semibold text-[var(--eh-ink-3)] hover:text-[var(--eh-ink)]"
                onClick={() => setMode("form")}
              >
                {t("common.cancel")}
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--eh-subtle)] p-2">
              <div className="flex flex-wrap items-center gap-1">
                {(
                  [
                    { id: "pen", label: t("feedback.toolPen"), icon: ICONS.pen },
                    { id: "rect", label: t("feedback.toolRect"), icon: ICONS.rect },
                    { id: "arrow", label: t("feedback.toolArrow"), icon: ICONS.arrow },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={tool === item.id}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                      tool === item.id
                        ? "bg-[var(--eh-salmon)] text-white"
                        : "bg-[var(--eh-bg)] text-[var(--eh-ink-2)] hover:text-[var(--eh-ink)]"
                    }`}
                    onClick={() => setTool(item.id)}
                  >
                    <Icon d={item.icon} className="h-3.5 w-3.5 shrink-0" />
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                {COLORS.map((swatch) => (
                  <button
                    key={swatch.id}
                    type="button"
                    aria-label={swatch.id}
                    aria-pressed={color === swatch.value}
                    className={`h-6 w-6 rounded-full border-2 transition ${
                      color === swatch.value
                        ? "scale-110 border-[var(--eh-ink)]"
                        : "border-transparent"
                    }`}
                    style={{ backgroundColor: swatch.value }}
                    onClick={() => setColor(swatch.value)}
                  />
                ))}
                <button
                  type="button"
                  disabled={strokes.length === 0}
                  className="ml-1 inline-flex items-center gap-1 rounded-lg bg-[var(--eh-bg)] px-2 py-1 text-xs font-semibold text-[var(--eh-ink-2)] disabled:opacity-40"
                  onClick={() => setStrokes((prev) => prev.slice(0, -1))}
                >
                  <Icon d={ICONS.undo} className="h-3.5 w-3.5 shrink-0" />
                  {t("feedback.undo")}
                </button>
                <button
                  type="button"
                  disabled={strokes.length === 0}
                  className="inline-flex items-center gap-1 rounded-lg bg-[var(--eh-bg)] px-2 py-1 text-xs font-semibold text-[var(--eh-ink-2)] disabled:opacity-40"
                  onClick={() => setStrokes([])}
                >
                  <Icon d={ICONS.clear} className="h-3.5 w-3.5 shrink-0" />
                  {t("feedback.clear")}
                </button>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl border border-[var(--eh-border)] bg-black/5">
              <canvas
                ref={editCanvasRef}
                data-testid="feedback-annotate-canvas"
                className="mx-auto block max-h-[52dvh] max-w-full cursor-crosshair"
                style={{ touchAction: "none" }}
                onPointerDown={onCanvasPointerDown}
                onPointerMove={onCanvasPointerMove}
                onPointerUp={onCanvasPointerUp}
                onPointerCancel={onCanvasPointerUp}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <button
                type="button"
                className={`${SECONDARY_BUTTON} gap-1.5`}
                onClick={() => setMode("select-region")}
              >
                <Icon d={ICONS.retake} />
                {t("feedback.retake")}
              </button>
              <button
                type="button"
                className={`${PRIMARY_BUTTON} gap-1.5`}
                onClick={() => void commitAnnotation()}
              >
                <Icon d={ICONS.check} />
                {t("feedback.applyScreenshot")}
              </button>
            </div>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={handleSubmit}>
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[var(--eh-ink)]">
                  {t("feedback.title")}
                </h3>
                <p className={`mt-0.5 ${MUTED}`}>{t("feedback.subtitle")}</p>
              </div>
              <button
                type="button"
                aria-label={t("common.cancel")}
                className="rounded-lg p-1.5 text-[var(--eh-ink-3)] transition hover:bg-[var(--eh-subtle)] hover:text-[var(--eh-ink)]"
                onClick={handleClose}
              >
                <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M6 6l12 12M18 6 6 18" strokeLinecap="round" />
                </svg>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t("feedback.kindLabel")}>
              {(
                [
                  { id: "bug", label: t("feedback.kindBug"), icon: ICONS.bug },
                  { id: "idea", label: t("feedback.kindIdea"), icon: ICONS.idea },
                ] as const
              ).map((option) => {
                const active = kind === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    className={`inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-semibold transition ${
                      active
                        ? "border-[var(--eh-salmon)] bg-[var(--eh-blush)] text-[var(--eh-salmon-deep)]"
                        : "border-[var(--eh-border)] bg-[var(--eh-subtle)] text-[var(--eh-ink-2)] hover:text-[var(--eh-ink)]"
                    }`}
                    onClick={() => setKind(option.id)}
                  >
                    <Icon d={option.icon} />
                    {option.label}
                  </button>
                );
              })}
            </div>

            <div className="grid gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="eh-feedback-message" className={LABEL}>
                  {kind === "bug" ? t("feedback.messageLabelBug") : t("feedback.messageLabelIdea")}
                </label>
                {voice.supported ? (
                  <button
                    type="button"
                    aria-label={t("aiChat.voiceInput")}
                    aria-pressed={voice.listening}
                    title={t(voice.listening ? "aiChat.voiceStop" : "aiChat.voiceInput")}
                    disabled={submitting}
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                      voice.listening || voice.connecting
                        ? "border-[var(--eh-blush-border)] bg-[var(--eh-blush)] text-[var(--eh-salmon-deep)]"
                        : voice.transcribing
                          ? "animate-pulse border-[var(--eh-border-strong)] bg-[var(--eh-subtle)] text-[var(--eh-salmon)]"
                          : "border-[var(--eh-border)] bg-[var(--eh-subtle)] text-[var(--eh-ink-2)] hover:text-[var(--eh-ink)]"
                    }`}
                    onClick={voice.toggle}
                  >
                    <Icon d={ICONS.mic} className="h-3.5 w-3.5 shrink-0" />
                    {t(voice.listening || voice.connecting ? "aiChat.voiceStop" : "aiChat.voiceInput")}
                  </button>
                ) : null}
              </div>

              {voice.connecting ? (
                <p role="status" className="flex items-center gap-2 text-xs font-semibold text-[var(--eh-ink-2)]">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--eh-salmon)]" aria-hidden="true" />
                  {t("aiChat.voiceConnecting")}
                </p>
              ) : voice.listening ? (
                <p role="status" className="flex items-center gap-2 text-xs font-semibold text-[var(--eh-salmon-deep)]">
                  <span className="inline-flex h-4 items-center gap-0.5" aria-hidden="true">
                    {[0.55, 0.9, 1.0, 0.75, 0.5].map((weight, idx) => {
                      const pct = Math.round(25 + Math.min(1, voice.level * weight) * 75);
                      return (
                        <span
                          key={idx}
                          className={`w-1 rounded-full bg-[var(--eh-salmon)] transition-all duration-100 ${
                            voice.level < 0.05 ? "animate-pulse" : ""
                          }`}
                          style={{ height: `${pct}%` }}
                        />
                      );
                    })}
                  </span>
                  {t(voice.streaming ? "aiChat.voiceStreaming" : "aiChat.listening")}
                </p>
              ) : voice.transcribing ? (
                <p role="status" className="flex items-center gap-2 text-xs font-semibold text-[var(--eh-ink-2)]">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--eh-salmon)]" aria-hidden="true" />
                  {t("aiChat.voiceTranscribing")}
                </p>
              ) : null}

              {voice.error ? (
                <p
                  role="alert"
                  className="rounded-xl border border-[var(--eh-blush-border)] bg-[var(--eh-blush)] px-3 py-2 text-xs leading-relaxed text-[var(--eh-error)]"
                >
                  {t(voice.error)}
                </p>
              ) : null}

              <textarea
                id="eh-feedback-message"
                rows={4}
                required
                maxLength={4000}
                className={`${INPUT} resize-y`}
                placeholder={
                  kind === "bug"
                    ? t("feedback.messagePlaceholderBug")
                    : t("feedback.messagePlaceholderIdea")
                }
                value={message}
                onChange={(event) => {
                  messageRef.current = event.target.value;
                  setMessage(event.target.value);
                  if (voice.error) voice.clearError();
                }}
              />
            </div>

            <div className="space-y-2">
              <span className={LABEL}>{t("feedback.screenshotLabel")}</span>
              {previewUrl ? (
                <div className="space-y-2 rounded-xl border border-[var(--eh-border)] bg-[var(--eh-subtle)] p-2.5">
                  <img
                    src={previewUrl}
                    alt={t("feedback.screenshotPreviewAlt")}
                    className="mx-auto max-h-48 rounded-lg object-contain"
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--eh-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--eh-ink)] shadow-xs"
                      onClick={() => setMode("annotate")}
                    >
                      <Icon d={ICONS.pen} className="h-3.5 w-3.5 shrink-0" />
                      {t("feedback.editDrawing")}
                    </button>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--eh-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--eh-ink-2)]"
                      onClick={() => setMode("select-region")}
                    >
                      <Icon d={ICONS.retake} className="h-3.5 w-3.5 shrink-0" />
                      {t("feedback.retake")}
                    </button>
                    <button
                      type="button"
                      className="ml-auto inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[var(--eh-error)]"
                      onClick={removeScreenshot}
                    >
                      <Icon d={ICONS.clear} className="h-3.5 w-3.5 shrink-0" />
                      {t("feedback.removeScreenshot")}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={capturing}
                    className={`${SECONDARY_BUTTON} gap-1.5`}
                    onClick={() => setMode("select-region")}
                  >
                    <Icon d={ICONS.region} />
                    {t("feedback.selectRegion")}
                  </button>
                  <button
                    type="button"
                    disabled={capturing}
                    className={`${SECONDARY_BUTTON} gap-1.5`}
                    onClick={() => void runCapture()}
                  >
                    <Icon d={ICONS.fullscreen} />
                    {capturing ? t("feedback.capturing") : t("feedback.fullScreen")}
                  </button>
                  <button
                    type="button"
                    disabled={capturing}
                    className={`${SECONDARY_BUTTON} gap-1.5`}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <Icon d={ICONS.upload} />
                    {t("feedback.uploadFile")}
                  </button>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(event) => {
                      void handleFileSelected(event.target.files?.[0]);
                      event.target.value = "";
                    }}
                  />
                </div>
              )}
              <p className={MUTED}>{t("feedback.screenshotHint")}</p>
            </div>

            {!hasSession ? (
              <label className="grid gap-1.5">
                <span className={LABEL}>{t("feedback.emailOptionalLabel")}</span>
                <input
                  type="email"
                  className={INPUT}
                  placeholder="you@example.com"
                  value={contactEmail}
                  onChange={(event) => setContactEmail(event.target.value)}
                />
              </label>
            ) : null}

            {error ? (
              <p role="alert" className="text-xs font-medium text-[var(--eh-error)]">
                {error}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button type="button" className={SECONDARY_BUTTON} onClick={handleClose}>
                {t("common.cancel")}
              </button>
              <button
                type="submit"
                className={`${PRIMARY_BUTTON} gap-1.5`}
                disabled={submitting || voice.transcribing || message.trim().length < 3}
              >
                <Icon d={ICONS.send} />
                {submitting ? t("feedback.sending") : t("feedback.submit")}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
