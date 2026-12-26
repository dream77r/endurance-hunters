import { useCallback, useEffect, useRef, useState } from "react";

import { API_PREFIX, apiRequest } from "../api";
import { readSessionToken } from "../authSession";

export type VoiceInputLocale = "ru" | "en";

const TARGET_SAMPLE_RATE = 16000;
const STREAM_CHUNK_SAMPLES = 5120; // 320 ms @ 16 kHz (matches tinyasr chunk_ms)
export const STREAM_FINISH_IDLE_TIMEOUT_MS = 20_000;
export const STREAM_FINISH_MAX_TIMEOUT_MS = 90_000;

type SpeechAlternativeLike = { transcript?: string };
type SpeechResultLike = {
  isFinal?: boolean;
  length?: number;
  0?: SpeechAlternativeLike;
  transcript?: string;
};
type SpeechResultListLike = {
  length: number;
  [index: number]: SpeechResultLike;
};
type SpeechResultEventLike = {
  resultIndex?: number;
  results: SpeechResultListLike;
};
type SpeechErrorEventLike = { error?: string };
type SpeechRecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  onerror: ((event: SpeechErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
};
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

type StreamEvent =
  | { type: "stream_start"; langs?: string; chunk_ms?: number }
  | { type: "partial"; open?: string; tail?: string }
  | { type: "commit"; text?: string }
  | { type: "replace"; text?: string }
  | { type: "lang"; lang?: string }
  | { type: "done"; lang?: string }
  | { type: "error"; error?: string };

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const speechWindow = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition ?? null;
}

function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const audioWindow = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return audioWindow.AudioContext ?? audioWindow.webkitAudioContext ?? null;
}

function hasMediaRecorderSupport(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

function hasLiveStreamSupport(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof WebSocket !== "undefined" &&
    getAudioContextCtor() !== null &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

export function speechRecognitionLang(locale: VoiceInputLocale): string {
  return locale === "en" ? "en-US" : "ru-RU";
}

function buildStreamWebSocketUrl(): string {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}${API_PREFIX}/ai/coach/transcribe/stream`;
}

function downsampleTo16k(input: Float32Array, inputRate: number): Float32Array {
  if (inputRate === TARGET_SAMPLE_RATE || input.length === 0) return input;
  const ratio = inputRate / TARGET_SAMPLE_RATE;
  const outLength = Math.max(1, Math.round(input.length / ratio));
  const out = new Float32Array(outLength);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outLength) {
    const nextOffsetBuffer = Math.min(input.length, Math.round((offsetResult + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i += 1) {
      sum += input[i] ?? 0;
      count += 1;
    }
    out[offsetResult] = count > 0 ? sum / count : 0;
    offsetResult += 1;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

function computeRmsLevel(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i] ?? 0;
    sum += s * s;
  }
  const rms = Math.sqrt(sum / samples.length);
  return Math.min(1, rms * 4.5);
}

function joinTranscriptParts(...parts: string[]): string {
  return parts
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" ")
    .trim();
}

function collectTranscript(results: SpeechResultListLike): string {
  const parts: string[] = [];
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    if (!result) continue;
    const transcript = (result[0]?.transcript ?? result.transcript ?? "").trim();
    if (transcript) parts.push(transcript);
  }
  return parts.join(" ").trim();
}

function detachRecognition(recognition: SpeechRecognitionLike): void {
  recognition.onresult = null;
  recognition.onerror = null;
  recognition.onend = null;
}

/**
 * Voice dictation helper:
 * - Prefers live WebSocket PCM streaming (/api/v1/ai/coach/transcribe/stream)
 *   when `serverVoiceStreamAvailable` is true, showing words immediately as you speak.
 * - Falls back to MediaRecorder + POST /api/v1/ai/coach/transcribe when
 *   `serverVoiceAvailable` is true.
 * - Falls back to browser Web Speech API with `interimResults = true` otherwise.
 */
export function useVoiceInput({
  locale,
  onTranscript,
  onPartialTranscript,
  serverVoiceAvailable = false,
  serverVoiceStreamAvailable = false,
}: {
  locale: VoiceInputLocale;
  onTranscript: (text: string) => void;
  onPartialTranscript?: (text: string) => void;
  serverVoiceAvailable?: boolean;
  serverVoiceStreamAvailable?: boolean;
}) {
  const useLiveStream = serverVoiceStreamAvailable && hasLiveStreamSupport();
  const useServerRecorder = !useLiveStream && serverVoiceAvailable && hasMediaRecorderSupport();
  const supported = useLiveStream || useServerRecorder || getSpeechRecognitionCtor() !== null;
  const [listening, setListening] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const wsRef = useRef<WebSocket | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const pcmQueueRef = useRef<number[]>([]);
  const committedRef = useRef("");
  const lastLiveTextRef = useRef("");
  const levelRafRef = useRef<number | null>(null);
  const stopTimeoutRef = useRef<number | null>(null);
  const stopMaxTimeoutRef = useRef<number | null>(null);
  const stoppingRef = useRef(false);
  const onTranscriptRef = useRef(onTranscript);
  const onPartialRef = useRef(onPartialTranscript);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    onPartialRef.current = onPartialTranscript;
  }, [onPartialTranscript]);

  const clearTimers = useCallback(() => {
    if (levelRafRef.current !== null) {
      cancelAnimationFrame(levelRafRef.current);
      levelRafRef.current = null;
    }
    if (stopTimeoutRef.current !== null) {
      window.clearTimeout(stopTimeoutRef.current);
      stopTimeoutRef.current = null;
    }
    if (stopMaxTimeoutRef.current !== null) {
      window.clearTimeout(stopMaxTimeoutRef.current);
      stopMaxTimeoutRef.current = null;
    }
  }, []);

  const releaseAudioNodes = useCallback(() => {
    const processor = processorRef.current;
    processorRef.current = null;
    if (processor) {
      processor.onaudioprocess = null;
      try {
        processor.disconnect();
      } catch {
        /* ignore */
      }
    }
    const source = sourceRef.current;
    sourceRef.current = null;
    if (source) {
      try {
        source.disconnect();
      } catch {
        /* ignore */
      }
    }
    const ctx = audioCtxRef.current;
    audioCtxRef.current = null;
    if (ctx) {
      void ctx.close().catch(() => undefined);
    }
  }, []);

  const ensureAudioContext = useCallback((): AudioContext | null => {
    const existing = audioCtxRef.current;
    if (existing && existing.state !== "closed") {
      if (existing.state !== "running") {
        void existing.resume().catch(() => undefined);
      }
      return existing;
    }
    const AudioCtx = getAudioContextCtor();
    if (!AudioCtx) return null;
    try {
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      // Mobile browsers (Chromium/Yandex, iOS Safari) start an AudioContext
      // suspended unless it is created and resumed inside the tap handler.
      if (ctx.state !== "running") {
        void ctx.resume().catch(() => undefined);
      }
      return ctx;
    } catch {
      audioCtxRef.current = null;
      return null;
    }
  }, []);

  const releaseStream = useCallback(() => {
    clearTimers();
    releaseAudioNodes();
    const stream = streamRef.current;
    streamRef.current = null;
    setLevel(0);
    if (!stream) return;
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        /* ignore */
      }
    }
  }, [clearTimers, releaseAudioNodes]);

  const closeSocket = useCallback(() => {
    const ws = wsRef.current;
    wsRef.current = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    try {
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close();
      }
    } catch {
      /* ignore */
    }
  }, []);

  const flushPcmQueue = useCallback((ws: WebSocket, flushRemainder = false) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const queue = pcmQueueRef.current;
    while (queue.length >= STREAM_CHUNK_SAMPLES) {
      const slice = queue.splice(0, STREAM_CHUNK_SAMPLES);
      const frame = new Float32Array(slice);
      ws.send(frame.buffer);
    }
    if (flushRemainder && queue.length > 0) {
      const frame = new Float32Array(queue.splice(0, queue.length));
      ws.send(frame.buffer);
    }
  }, []);

  const finalizeStream = useCallback(() => {
    stoppingRef.current = false;
    clearTimers();
    releaseAudioNodes();
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
    }
    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      } catch {
        /* ignore */
      }
    }
    setConnecting(false);
    setListening(false);
    setStreaming(false);
    setTranscribing(false);
    setLevel(0);
    pcmQueueRef.current = [];
  }, [clearTimers, releaseAudioNodes]);

  const failStream = useCallback(() => {
    setError("aiChat.voiceError");
    finalizeStream();
  }, [finalizeStream]);

  const armStopIdleTimeout = useCallback(() => {
    if (stopTimeoutRef.current !== null) {
      window.clearTimeout(stopTimeoutRef.current);
    }
    stopTimeoutRef.current = window.setTimeout(failStream, STREAM_FINISH_IDLE_TIMEOUT_MS);
  }, [failStream]);

  const stop = useCallback((): boolean => {
    const ws = wsRef.current;
    if (ws) {
      // Only "done" confirms the full transcript. Even synchronous failures
      // must go through the pending-send error check in the chat.
      if (ws.readyState !== WebSocket.OPEN) {
        failStream();
      } else {
        releaseStream();
        stoppingRef.current = true;
        setListening(false);
        setConnecting(false);
        setStreaming(false);
        setTranscribing(true);
        try {
          flushPcmQueue(ws, true);
          ws.send(new Uint8Array(0));
          armStopIdleTimeout();
          stopMaxTimeoutRef.current = window.setTimeout(failStream, STREAM_FINISH_MAX_TIMEOUT_MS);
        } catch {
          failStream();
        }
      }
      return true;
    }

    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      setListening(false);
      setTranscribing(true);
      try {
        recorder.stop();
      } catch {
        releaseStream();
        recorderRef.current = null;
        setTranscribing(false);
        return false;
      }
      return true;
    }
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    setListening(false);
    setStreaming(false);
    if (!recognition) return false;
    detachRecognition(recognition);
    try {
      recognition.stop();
    } catch {
      /* Recognition might have already ended in the browser. */
    }
    return false;
  }, [armStopIdleTimeout, failStream, flushPcmQueue, releaseStream]);

  const startLiveStream = useCallback(async () => {
    setError(null);
    setConnecting(true);
    stoppingRef.current = false;
    committedRef.current = "";
    lastLiveTextRef.current = "";
    pcmQueueRef.current = [];
    const token = readSessionToken();
    if (!token) {
      setConnecting(false);
      setError("aiChat.voiceError");
      return;
    }

    // Create and resume the AudioContext synchronously inside the tap handler:
    // mobile browsers suspend contexts created after an await (e.g. behind the
    // microphone permission prompt), leaving the stream silent.
    const ctx = ensureAudioContext();
    if (!ctx) {
      setConnecting(false);
      setError("aiChat.voiceUnsupported");
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (caught) {
      releaseAudioNodes();
      setConnecting(false);
      const name = caught instanceof Error ? caught.name : "";
      setError(
        name === "NotAllowedError" || name === "PermissionDeniedError"
          ? "aiChat.voicePermissionDenied"
          : "aiChat.voiceError",
      );
      return;
    }
    streamRef.current = stream;

    const ws = new WebSocket(buildStreamWebSocketUrl());
    ws.binaryType = "arraybuffer";
    wsRef.current = ws;

    let streamReady = false;
    const attachAudioGraph = () => {
      if (wsRef.current !== ws || streamReady) return;
      streamReady = true;
      const activeCtx = ensureAudioContext();
      if (!activeCtx) {
        setError("aiChat.voiceUnsupported");
        finalizeStream();
        return;
      }
      const source = activeCtx.createMediaStreamSource(stream);
      sourceRef.current = source;
      const processor = activeCtx.createScriptProcessor(4096, 1, 1);
      processorRef.current = processor;
      processor.onaudioprocess = (event) => {
        if (wsRef.current !== ws) return;
        const input = event.inputBuffer.getChannelData(0);
        setLevel(computeRmsLevel(input));
        const pcm16k = downsampleTo16k(input, activeCtx.sampleRate);
        const queue = pcmQueueRef.current;
        for (let i = 0; i < pcm16k.length; i += 1) {
          queue.push(pcm16k[i] ?? 0);
        }
        flushPcmQueue(ws);
      };
      source.connect(processor);
      processor.connect(activeCtx.destination);
      setConnecting(false);
      setListening(true);
      setStreaming(true);
    };

    ws.onopen = () => {
      if (wsRef.current !== ws) return;
      ws.send(JSON.stringify({ type: "auth", token, locale }));
      attachAudioGraph();
    };

    ws.onmessage = (event) => {
      if (wsRef.current !== ws || typeof event.data !== "string") return;
      let payload: StreamEvent;
      try {
        payload = JSON.parse(event.data) as StreamEvent;
      } catch {
        return;
      }
      if (payload.type === "commit") {
        if (stoppingRef.current) armStopIdleTimeout();
        const chunk = (payload.text ?? "").trim();
        if (chunk) {
          committedRef.current = joinTranscriptParts(committedRef.current, chunk);
          lastLiveTextRef.current = committedRef.current;
          onPartialRef.current?.(committedRef.current);
        }
      } else if (payload.type === "replace") {
        if (stoppingRef.current) armStopIdleTimeout();
        const full = (payload.text ?? "").trim();
        committedRef.current = full;
        lastLiveTextRef.current = full;
        onPartialRef.current?.(full);
      } else if (payload.type === "partial") {
        if (stoppingRef.current) armStopIdleTimeout();
        const combined = joinTranscriptParts(
          committedRef.current,
          payload.open ?? "",
          payload.tail ?? "",
        );
        lastLiveTextRef.current = combined;
        onPartialRef.current?.(combined);
      } else if (payload.type === "lang") {
        if (stoppingRef.current) armStopIdleTimeout();
      } else if (payload.type === "done") {
        const finalText = lastLiveTextRef.current.trim();
        if (finalText) {
          if (onPartialRef.current) onPartialRef.current(finalText);
          else onTranscriptRef.current(finalText);
        }
        finalizeStream();
      } else if (payload.type === "error") {
        failStream();
      }
    };

    ws.onerror = ws.onclose = () => {
      if (wsRef.current === ws) failStream();
    };
  }, [armStopIdleTimeout, ensureAudioContext, failStream, finalizeStream, flushPcmQueue, locale, releaseAudioNodes]);

  const startLevelMeter = useCallback((stream: MediaStream) => {
    const ctx = ensureAudioContext();
    if (!ctx) return;
    try {
      const source = ctx.createMediaStreamSource(stream);
      sourceRef.current = source;
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        if (!streamRef.current) return;
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i += 1) {
          const v = ((data[i] ?? 128) - 128) / 128;
          sum += v * v;
        }
        setLevel(Math.min(1, Math.sqrt(sum / data.length) * 4.5));
        levelRafRef.current = requestAnimationFrame(tick);
      };
      levelRafRef.current = requestAnimationFrame(tick);
    } catch {
      /* Level meter is progressive enhancement only. */
    }
  }, [ensureAudioContext]);

  const startServerRecording = useCallback(async () => {
    setError(null);
    // Keep the level meter's context alive on mobile too: create it in the tap.
    ensureAudioContext();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const mimeType =
        typeof MediaRecorder.isTypeSupported === "function" &&
        MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : typeof MediaRecorder.isTypeSupported === "function" &&
              MediaRecorder.isTypeSupported("audio/mp4")
            ? "audio/mp4"
            : "";
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        recorderRef.current = null;
        releaseStream();
        setListening(false);
        setError("aiChat.voiceError");
      };
      recorder.onstop = () => {
        recorderRef.current = null;
        releaseStream();
        setListening(false);
        const type = recorder.mimeType || "audio/webm";
        const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
        const blob = new Blob(chunksRef.current, { type });
        chunksRef.current = [];
        if (blob.size === 0) {
          setError("aiChat.voiceError");
          return;
        }
        const form = new FormData();
        form.append("file", blob, `voice.${ext}`);
        form.append("locale", locale);
        setTranscribing(true);
        void apiRequest<{ text?: string }>("/ai/coach/transcribe", { form })
          .then((res) => {
            const text = (res?.text ?? "").trim();
            if (text) onTranscriptRef.current(text);
            else setError("aiChat.voiceError");
          })
          .catch(() => setError("aiChat.voiceError"))
          .finally(() => setTranscribing(false));
      };
      setListening(true);
      startLevelMeter(stream);
      recorder.start();
    } catch (caught) {
      releaseStream();
      recorderRef.current = null;
      setListening(false);
      const name = caught instanceof Error ? caught.name : "";
      setError(
        name === "NotAllowedError" || name === "PermissionDeniedError"
          ? "aiChat.voicePermissionDenied"
          : "aiChat.voiceError",
      );
    }
  }, [ensureAudioContext, locale, releaseStream, startLevelMeter]);

  const start = useCallback(() => {
    if (useLiveStream) {
      void startLiveStream();
      return;
    }
    if (useServerRecorder) {
      void startServerRecording();
      return;
    }
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError("aiChat.voiceUnsupported");
      return;
    }
    const previous = recognitionRef.current;
    if (previous) {
      recognitionRef.current = null;
      detachRecognition(previous);
      try {
        previous.abort?.();
      } catch {
        /* Ignore a stale recognizer that already ended in the browser. */
      }
    }
    setError(null);
    try {
      const recognition = new Ctor();
      recognition.lang = speechRecognitionLang(locale);
      recognition.continuous = false;
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      recognition.onresult = (event) => {
        if (recognitionRef.current !== recognition) return;
        const transcript = collectTranscript(event.results);
        if (!transcript) return;
        if (onPartialRef.current) onPartialRef.current(transcript);
        else {
          const results = event.results;
          const last = results[results.length - 1];
          if (last?.isFinal !== false) onTranscriptRef.current(transcript);
        }
      };
      recognition.onerror = (event) => {
        if (recognitionRef.current !== recognition) return;
        const code = event.error ?? "";
        if (code === "aborted") return;
        setError(
          code === "not-allowed" || code === "service-not-allowed" || code === "audio-capture"
            ? "aiChat.voicePermissionDenied"
            : "aiChat.voiceError",
        );
        recognitionRef.current = null;
        setListening(false);
        setStreaming(false);
      };
      recognition.onend = () => {
        if (recognitionRef.current !== recognition) return;
        recognitionRef.current = null;
        setListening(false);
        setStreaming(false);
      };
      recognitionRef.current = recognition;
      setListening(true);
      setStreaming(Boolean(onPartialRef.current));
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setStreaming(false);
      setError("aiChat.voiceError");
    }
  }, [locale, startLiveStream, startServerRecording, useLiveStream, useServerRecorder]);

  const toggle = useCallback(() => {
    if (transcribing || connecting) return;
    if (wsRef.current || recorderRef.current || recognitionRef.current) stop();
    else start();
  }, [connecting, start, stop, transcribing]);

  const clearError = useCallback(() => setError(null), []);

  useEffect(
    () => () => {
      closeSocket();
      const recorder = recorderRef.current;
      recorderRef.current = null;
      if (recorder && recorder.state !== "inactive") {
        recorder.onstop = null;
        try {
          recorder.stop();
        } catch {
          /* ignore */
        }
      }
      releaseStream();
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      if (!recognition) return;
      detachRecognition(recognition);
      try {
        recognition.abort?.();
      } catch {
        /* Ignore teardown errors from a finished recognizer. */
      }
    },
    [closeSocket, releaseStream],
  );

  return {
    supported,
    listening,
    connecting,
    streaming,
    transcribing,
    level,
    error,
    start,
    stop,
    toggle,
    clearError,
  };
}
