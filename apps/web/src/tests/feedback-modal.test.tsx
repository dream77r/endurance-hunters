import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FeedbackModal } from "../components/FeedbackModal";
import i18n from "../i18n";

describe("FeedbackModal", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("ru");
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it("submits a feature idea without a screenshot", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "/api/v1/ai/coach/config") {
        return new Response(
          JSON.stringify({ server_voice_available: true, server_voice_stream_available: true }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          id: "00000000-0000-0000-0000-000000000001",
          kind: "idea",
          status: "new",
          has_screenshot: false,
          created_at: "2026-12-26T18:00:00Z",
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    });

    render(<FeedbackModal open={true} onClose={() => {}} hasSession={true} />);

    fireEvent.click(screen.getByRole("radio", { name: i18n.t("feedback.kindIdea") }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Сделать сравнение двух недель на одном экране" },
    });
    fireEvent.click(screen.getByRole("button", { name: i18n.t("feedback.submit") }));

    await waitFor(() => {
      expect(screen.getByText(i18n.t("feedback.sentTitle"))).toBeInTheDocument();
    });

    const postCall = fetchMock.mock.calls.find(([url]) => url === "/api/v1/feedback");
    expect(postCall).toBeDefined();
    const [, init] = postCall!;
    expect(init?.method).toBe("POST");
    const sentForm = init?.body as FormData;
    expect(sentForm.get("kind")).toBe("idea");
    expect(sentForm.get("message")).toBe("Сделать сравнение двух недель на одном экране");
  });

  it("shows voice dictation button when server voice is available", async () => {
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: vi.fn() },
    });
    vi.stubGlobal("MediaRecorder", class {});
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({ server_voice_available: true, server_voice_stream_available: true }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    render(<FeedbackModal open={true} onClose={() => {}} hasSession={true} />);

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: i18n.t("aiChat.voiceInput") }),
      ).toBeInTheDocument();
    });
  });

  it("opens region selector, captures full screen, annotates, and submits screenshot", async () => {
    const fakeCanvas = document.createElement("canvas");
    fakeCanvas.width = 200;
    fakeCanvas.height = 120;

    // jsdom canvas stub for 2D context & toBlob
    const fakeCtx = {
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      strokeRect: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
    } as unknown as CanvasRenderingContext2D;

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(fakeCtx);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      cb(new Blob(["fake-png"], { type: "image/png" }));
    });
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn().mockReturnValue("blob:mock-preview");
    URL.revokeObjectURL = vi.fn();

    try {
      const captureMock = vi.fn().mockResolvedValue(fakeCanvas);
      const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === "/api/v1/ai/coach/config") {
          return new Response(
            JSON.stringify({ server_voice_available: false, server_voice_stream_available: false }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            id: "00000000-0000-0000-0000-000000000002",
            kind: "bug",
            status: "new",
            has_screenshot: true,
            created_at: "2026-12-26T18:00:00Z",
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      });

      render(
        <FeedbackModal
          open={true}
          onClose={() => {}}
          hasSession={true}
          captureFn={captureMock}
        />,
      );

      // Open region selection overlay, then pick full screen
      fireEvent.click(screen.getByRole("button", { name: i18n.t("feedback.selectRegion") }));
      expect(screen.getByText(i18n.t("feedback.selectRegionHint"))).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: i18n.t("feedback.fullScreen") }));

      await waitFor(() => {
        expect(screen.getByText(i18n.t("feedback.annotateTitle"))).toBeInTheDocument();
      });
      expect(captureMock).toHaveBeenCalledTimes(1);

      // Apply screenshot and return to form
      fireEvent.click(screen.getByRole("button", { name: i18n.t("feedback.applyScreenshot") }));

      await waitFor(() => {
        expect(screen.getByAltText(i18n.t("feedback.screenshotPreviewAlt"))).toBeInTheDocument();
      });

      fireEvent.change(screen.getByRole("textbox"), {
        target: { value: "Кнопка наезжает на заголовок" },
      });
      fireEvent.click(screen.getByRole("button", { name: i18n.t("feedback.submit") }));

      await waitFor(() => {
        expect(screen.getByText(i18n.t("feedback.sentTitle"))).toBeInTheDocument();
      });

      const postCall = fetchMock.mock.calls.find(([url]) => url === "/api/v1/feedback");
      expect(postCall).toBeDefined();
      const [, init] = postCall!;
      const sentForm = init?.body as FormData;
      expect(sentForm.get("kind")).toBe("bug");
      expect(sentForm.get("screenshot")).toBeInstanceOf(File);
    } finally {
      cleanup();
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});
