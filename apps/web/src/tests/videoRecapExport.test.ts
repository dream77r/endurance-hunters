import { afterEach, describe, expect, it, vi } from "vitest";
import { exportRecapVideo } from "../components/videoRecapExport";

vi.mock("mp4-muxer", () => {
  class ArrayBufferTarget {
    buffer = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112]).buffer;
  }
  class Muxer {
    addVideoChunk = vi.fn();
    addAudioChunk = vi.fn();
    finalize = vi.fn();
  }
  return { ArrayBufferTarget, Muxer };
});

vi.mock("../components/videoRecapAudio", () => ({
  AUDIO_CHANNELS: 2,
  AUDIO_SAMPLE_RATE: 48000,
  renderSoundtrackBuffer: vi.fn(async (track: string) => {
    if (track === "silent") return null;
    return {
      sampleRate: 48000,
      numberOfChannels: 2,
      length: 4800,
      duration: 0.1,
      getChannelData: () => new Float32Array(4800),
    } as unknown as AudioBuffer;
  }),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function stubCanvas() {
  const stopTrack = vi.fn();
  const fakeStream = {
    getTracks: () => [{ stop: stopTrack }],
    addTrack: vi.fn(),
  } as unknown as MediaStream;
  const captureStream = vi.fn(() => fakeStream);

  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
  Object.defineProperty(HTMLCanvasElement.prototype, "captureStream", {
    configurable: true,
    value: captureStream,
  });

  return { captureStream, stopTrack, fakeStream };
}

describe("exportRecapVideo", () => {
  it("draws frame t=0 before captureStream, cleans up tracks, and fails on 0-byte MediaRecorder output", async () => {
    const { captureStream, stopTrack } = stubCanvas();
    const callOrder: string[] = [];

    captureStream.mockImplementation(() => {
      callOrder.push("captureStream");
      return { getTracks: () => [{ stop: stopTrack }], addTrack: vi.fn() } as unknown as MediaStream;
    });

    class EmptyMediaRecorder {
      static isTypeSupported = () => true;
      state = "inactive";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      start = () => {
        callOrder.push("start");
        this.state = "recording";
      };
      stop = () => {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob([]) });
        this.onstop?.();
      };
    }

    vi.stubGlobal("VideoEncoder", undefined);
    vi.stubGlobal("MediaRecorder", EmptyMediaRecorder);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => {
      queueMicrotask(() => cb(performance.now() + 500));
      return 1;
    });

    await expect(
      exportRecapVideo({
        format: "9x16",
        quality: "720",
        durationSec: 0.1,
        audioTrack: "silent",
        transitionTimes: [0],
        fps: 10,
        drawFrame: (_ctx, _w, _h, t) => {
          callOrder.push(`draw:${t}`);
        },
      }),
    ).rejects.toThrow(/empty/i);

    expect(callOrder[0]).toBe("draw:0");
    expect(callOrder[1]).toBe("captureStream");
    expect(callOrder[2]).toBe("start");
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it("rejects immediately when MediaRecorder emits onerror and cleans up audio/tracks", async () => {
    const { stopTrack } = stubCanvas();
    const closeAudio = vi.fn(async () => {});

    class FakeAudioContext {
      state = "running";
      createMediaStreamDestination = () => ({ stream: { getAudioTracks: () => [] } });
      createBufferSource = () => ({ buffer: null, connect: vi.fn(), start: vi.fn(), stop: vi.fn() });
      close = closeAudio;
    }

    class FailingMediaRecorder {
      static isTypeSupported = () => true;
      state = "inactive";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: ((e: { error: Error }) => void) | null = null;
      start = () => {
        this.state = "recording";
        queueMicrotask(() => this.onerror?.({ error: new Error("encoder crash") }));
      };
      stop = () => {
        this.state = "inactive";
      };
    }

    vi.stubGlobal("VideoEncoder", undefined);
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("MediaRecorder", FailingMediaRecorder);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => {
      setTimeout(() => cb(performance.now() + 50), 10);
      return 1;
    });

    await expect(
      exportRecapVideo({
        format: "9x16",
        quality: "720",
        durationSec: 1,
        audioTrack: "pulse",
        transitionTimes: [0],
        fps: 10,
        drawFrame: vi.fn(),
      }),
    ).rejects.toThrow("encoder crash");

    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(closeAudio).toHaveBeenCalledTimes(1);
  });

  it("falls back to MediaRecorder when audio is requested but WebCodecs lacks AudioEncoder", async () => {
    const { stopTrack } = stubCanvas();
    const closeAudio = vi.fn(async () => {});

    class FakeAudioContext {
      state = "running";
      createMediaStreamDestination = () => ({ stream: { getAudioTracks: () => [{ stop: vi.fn() }] } });
      createBufferSource = () => ({ buffer: null, connect: vi.fn(), start: vi.fn(), stop: vi.fn() });
      close = closeAudio;
    }

    class WorkingMediaRecorder {
      static isTypeSupported = (m: string) => m === "video/webm";
      state = "inactive";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      start = () => {
        this.state = "recording";
      };
      stop = () => {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["webm-bytes"], { type: "video/webm" }) });
        this.onstop?.();
      };
    }

    vi.stubGlobal("VideoEncoder", { isConfigSupported: vi.fn(async () => ({ supported: true })) });
    vi.stubGlobal("VideoFrame", class {});
    vi.stubGlobal("AudioEncoder", undefined);
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("MediaRecorder", WorkingMediaRecorder);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => {
      queueMicrotask(() => cb(performance.now() + 500));
      return 1;
    });

    const res = await exportRecapVideo({
      format: "9x16",
      quality: "720",
      durationSec: 0.1,
      audioTrack: "pulse",
      transitionTimes: [0],
      fps: 10,
      drawFrame: vi.fn(),
    });

    expect(res.engine).toBe("MediaRecorder");
    expect(res.hasAudio).toBe(true);
    expect(res.audioSkipped).toBe(false);
    expect(res.blob.size).toBeGreaterThan(0);
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(closeAudio).toHaveBeenCalledTimes(1);
  });

  it("resumes a suspended AudioContext and flags audioSkipped when AudioContext creation fails", async () => {
    stubCanvas();
    const resumeSpy = vi.fn(async () => {});
    class SuspendedAudioContext {
      state = "suspended";
      resume = resumeSpy;
      createMediaStreamDestination = () => ({ stream: { getAudioTracks: () => [{ stop: vi.fn() }] } });
      createBufferSource = () => ({ buffer: null, connect: vi.fn(), start: vi.fn(), stop: vi.fn() });
      close = vi.fn(async () => {});
    }
    class WorkingMediaRecorder {
      static isTypeSupported = () => true;
      state = "inactive";
      ondataavailable: ((e: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      start = () => {
        this.state = "recording";
      };
      stop = () => {
        this.state = "inactive";
        this.ondataavailable?.({ data: new Blob(["ok"], { type: "video/webm" }) });
        this.onstop?.();
      };
    }

    vi.stubGlobal("VideoEncoder", undefined);
    vi.stubGlobal("MediaRecorder", WorkingMediaRecorder);
    vi.stubGlobal("AudioContext", SuspendedAudioContext);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(cb => {
      queueMicrotask(() => cb(performance.now() + 500));
      return 1;
    });

    const okRes = await exportRecapVideo({
      format: "9x16",
      quality: "720",
      durationSec: 0.1,
      audioTrack: "pulse",
      transitionTimes: [0],
      fps: 10,
      drawFrame: vi.fn(),
    });
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(okRes.hasAudio).toBe(true);
    expect(okRes.audioSkipped).toBe(false);

    vi.stubGlobal("AudioContext", class { constructor() { throw new Error("audio blocked"); } });
    const skippedRes = await exportRecapVideo({
      format: "9x16",
      quality: "720",
      durationSec: 0.1,
      audioTrack: "pulse",
      transitionTimes: [0],
      fps: 10,
      drawFrame: vi.fn(),
    });
    expect(skippedRes.hasAudio).toBe(false);
    expect(skippedRes.audioSkipped).toBe(true);
  });

  it("aborts cleanly while awaiting a hanging AudioContext.resume and closes audio and stream tracks", async () => {
    const { stopTrack } = stubCanvas();
    const closeSpy = vi.fn(async () => {});
    const controller = new AbortController();

    class HangingAudioContext {
      state = "suspended";
      resume = vi.fn(() => new Promise<void>(() => {}));
      createMediaStreamDestination = vi.fn();
      createBufferSource = vi.fn();
      close = closeSpy;
    }
    class UnusedMediaRecorder {
      static isTypeSupported = () => true;
      state = "inactive";
      start = vi.fn();
      stop = vi.fn();
    }

    vi.stubGlobal("VideoEncoder", undefined);
    vi.stubGlobal("MediaRecorder", UnusedMediaRecorder);
    vi.stubGlobal("AudioContext", HangingAudioContext);

    const exportPromise = exportRecapVideo({
      format: "9x16",
      quality: "720",
      durationSec: 0.5,
      audioTrack: "pulse",
      transitionTimes: [0],
      fps: 10,
      drawFrame: vi.fn(),
      signal: controller.signal,
    });

    setTimeout(() => controller.abort(), 15);

    await expect(exportPromise).rejects.toThrow("Aborted");
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(stopTrack).toHaveBeenCalledTimes(1);
  });

  it("aborts cleanly during WebCodecs flush and closes VideoEncoder", async () => {
    stubCanvas();
    const controller = new AbortController();
    const closeSpy = vi.fn();

    class FakeVideoEncoder {
      static isConfigSupported = vi.fn(async () => ({ supported: true }));
      state = "configured";
      encodeQueueSize = 0;
      configure = vi.fn();
      encode = vi.fn();
      flush = vi.fn(async () => {
        controller.abort();
      });
      close = closeSpy;
    }
    class FakeVideoFrame {
      close = vi.fn();
    }

    vi.stubGlobal("VideoEncoder", FakeVideoEncoder);
    vi.stubGlobal("VideoFrame", FakeVideoFrame);

    await expect(
      exportRecapVideo({
        format: "9x16",
        quality: "720",
        durationSec: 0.1,
        audioTrack: "silent",
        transitionTimes: [0],
        fps: 10,
        drawFrame: vi.fn(),
        signal: controller.signal,
      }),
    ).rejects.toThrow("Aborted");

    expect(closeSpy).toHaveBeenCalled();
  });
});
