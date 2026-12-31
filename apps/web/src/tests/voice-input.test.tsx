import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import {
  STREAM_FINISH_MAX_TIMEOUT_MS,
  useVoiceInput,
} from "../components/useVoiceInput";

type ProcessorLike = {
  onaudioprocess: ((event: { inputBuffer: { getChannelData: (channel: number) => Float32Array } }) => void) | null;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
};

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  static processors: ProcessorLike[] = [];

  state: AudioContextState = "suspended";
  sampleRate = 48000;
  destination = {};
  resume = vi.fn(async () => {
    this.state = "running";
  });
  close = vi.fn(async () => {
    this.state = "closed";
  });
  createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect: vi.fn() }));
  createScriptProcessor = vi.fn(() => {
    const processor: ProcessorLike = {
      onaudioprocess: null,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    FakeAudioContext.processors.push(processor);
    return processor;
  });
  createAnalyser = vi.fn(() => ({
    fftSize: 0,
    frequencyBinCount: 128,
    getByteTimeDomainData: vi.fn(),
    connect: vi.fn(),
  }));

  constructor() {
    FakeAudioContext.instances.push(this);
  }
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  static CONNECTING = 0;
  static CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;
  binaryType = "";
  sent: Array<string | ArrayBuffer | Uint8Array> = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  send = vi.fn((data: string | ArrayBuffer | Uint8Array) => {
    this.sent.push(data);
  });

  close = vi.fn(() => {
    this.readyState = FakeWebSocket.CLOSED;
  });

  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  delete (navigator as unknown as Record<string, unknown>).mediaDevices;
  FakeAudioContext.instances = [];
  FakeAudioContext.processors = [];
  FakeWebSocket.instances = [];
});

it("creates and resumes the audio context inside the click before awaiting the microphone", async () => {
  localStorage.setItem("eh_access_token", "test-token");
  const microphone = deferred<MediaStream>();
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("WebSocket", FakeWebSocket);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(() => microphone.promise) },
  });

  const onPartialTranscript = vi.fn();
  const onTranscript = vi.fn();
  const { result } = renderHook(() =>
    useVoiceInput({
      locale: "ru",
      onTranscript,
      onPartialTranscript,
      serverVoiceAvailable: true,
      serverVoiceStreamAvailable: true,
    }),
  );

  act(() => {
    result.current.toggle();
  });

  // Mobile browsers suspend an AudioContext created after an await. It must be
  // created and resumed synchronously in the click/tap handler.
  expect(FakeAudioContext.instances).toHaveLength(1);
  const context = FakeAudioContext.instances[0];
  expect(context.resume).toHaveBeenCalledTimes(1);

  await act(async () => {
    microphone.resolve({ getTracks: () => [] } as unknown as MediaStream);
    await Promise.resolve();
  });

  expect(FakeWebSocket.instances).toHaveLength(1);
  const socket = FakeWebSocket.instances[0];
  act(() => {
    socket.open();
  });

  // The same already-running context is reused once the stream arrives.
  expect(FakeAudioContext.instances).toHaveLength(1);
  expect(context.resume.mock.calls.length).toBeGreaterThanOrEqual(1);
  expect(FakeAudioContext.processors).toHaveLength(1);
  expect(result.current.listening).toBe(true);
  expect(result.current.streaming).toBe(true);

  const processor = FakeAudioContext.processors[0];
  const samples = new Float32Array(4096).fill(0.25);
  act(() => {
    for (let i = 0; i < 4; i += 1) {
      processor.onaudioprocess?.({
        inputBuffer: { getChannelData: () => samples },
      });
    }
  });

  const frames = socket.sent.filter((item): item is ArrayBuffer => item instanceof ArrayBuffer);
  expect(frames.length).toBeGreaterThanOrEqual(1);
  expect(frames[0]?.byteLength).toBe(5120 * 4);
  expect(result.current.level).toBeGreaterThan(0);

  act(() => {
    socket.onmessage?.({
      data: JSON.stringify({ type: "commit", text: "Болит колено" }),
    });
  });
  expect(onPartialTranscript).toHaveBeenCalledWith("Болит колено");

  let waitingForFinal = false;
  act(() => {
    waitingForFinal = result.current.stop();
  });
  expect(waitingForFinal).toBe(true);
  expect(result.current.listening).toBe(false);
  expect(result.current.transcribing).toBe(true);
  expect(socket.sent[socket.sent.length - 1]).toBeInstanceOf(Uint8Array);
  expect((socket.sent[socket.sent.length - 1] as Uint8Array).byteLength).toBe(0);

  act(() => {
    socket.onmessage?.({
      data: JSON.stringify({ type: "commit", text: "после пробежки" }),
    });
    socket.onmessage?.({
      data: JSON.stringify({ type: "done" }),
    });
  });
  expect(onPartialTranscript).toHaveBeenLastCalledWith("Болит колено после пробежки");
  expect(result.current.transcribing).toBe(false);
  expect(result.current.stop()).toBe(false);
});

it("waits past 4 seconds for slow server finish and extends timeout while chunks arrive", async () => {
  localStorage.setItem("eh_access_token", "test-token");
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("WebSocket", FakeWebSocket);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [] })) },
  });

  const onPartialTranscript = vi.fn();
  const { result } = renderHook(() =>
    useVoiceInput({
      locale: "ru",
      onTranscript: vi.fn(),
      onPartialTranscript,
      serverVoiceAvailable: true,
      serverVoiceStreamAvailable: true,
    }),
  );

  await act(async () => {
    result.current.toggle();
    await Promise.resolve();
  });

  const socket = FakeWebSocket.instances[0];
  act(() => {
    socket.open();
    socket.onmessage?.({
      data: JSON.stringify({ type: "commit", text: "Первая часть речи" }),
    });
  });

  vi.useFakeTimers();
  try {
    act(() => {
      result.current.stop();
    });
    expect(result.current.transcribing).toBe(true);

    // 10s after stop (well past the old 4s timeout): still draining, no error.
    act(() => {
      vi.advanceTimersByTime(10_000);
    });
    expect(result.current.error).toBeNull();
    expect(result.current.transcribing).toBe(true);

    // Server sends trailing chunk at +10s, which refreshes the idle timer.
    act(() => {
      socket.onmessage?.({
        data: JSON.stringify({ type: "commit", text: "и длинный хвост" }),
      });
    });

    // Another 15s pass (25s total after stop, 15s since last chunk): still alive.
    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(result.current.error).toBeNull();
    expect(result.current.transcribing).toBe(true);

    act(() => {
      socket.onmessage?.({
        data: JSON.stringify({ type: "commit", text: "до конца фразы" }),
      });
      socket.onmessage?.({
        data: JSON.stringify({ type: "done", lang: "ru" }),
      });
    });

    expect(result.current.error).toBeNull();
    expect(result.current.transcribing).toBe(false);
    expect(onPartialTranscript).toHaveBeenLastCalledWith(
      "Первая часть речи и длинный хвост до конца фразы",
    );
  } finally {
    vi.useRealTimers();
  }
});

it("enforces a hard cap if the server keeps sending partials without ever sending done", async () => {
  localStorage.setItem("eh_access_token", "test-token");
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("WebSocket", FakeWebSocket);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [] })) },
  });

  const { result } = renderHook(() =>
    useVoiceInput({
      locale: "ru",
      onTranscript: vi.fn(),
      onPartialTranscript: vi.fn(),
      serverVoiceAvailable: true,
      serverVoiceStreamAvailable: true,
    }),
  );

  await act(async () => {
    result.current.toggle();
    await Promise.resolve();
  });

  const socket = FakeWebSocket.instances[0];
  act(() => {
    socket.open();
  });

  vi.useFakeTimers();
  try {
    act(() => {
      result.current.stop();
    });
    for (let elapsed = 0; elapsed < STREAM_FINISH_MAX_TIMEOUT_MS; elapsed += 10_000) {
      act(() => {
        socket.onmessage?.({ data: JSON.stringify({ type: "partial", open: "ещё" }) });
        vi.advanceTimersByTime(10_000);
      });
    }
    expect(result.current.transcribing).toBe(false);
    expect(result.current.error).toBe("aiChat.voiceError");
  } finally {
    vi.useRealTimers();
  }
});
