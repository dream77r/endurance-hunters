/**
 * Local in-browser video exporter for Endurance Hunters video recaps.
 *
 * Uses WebCodecs (VideoEncoder H.264 + optional AudioEncoder AAC/Opus) muxed
 * via lazy-loaded `mp4-muxer` into a standard `.mp4` file (fastStart in-memory).
 * Falls back cleanly to MediaRecorder when WebCodecs cannot fulfill the request
 * (including when audio is requested without AudioEncoder support, or on init error).
 */

import type { VideoAudioTrack, VideoFormat } from "../videoRecapModel";
import { AUDIO_CHANNELS, AUDIO_SAMPLE_RATE, renderSoundtrackBuffer } from "./videoRecapAudio";

export type VideoQuality = "720" | "1080";

export type ExportProgress = {
  percent: number;
  frame: number;
  totalFrames: number;
  etaSec: number;
  stage: "probing" | "encoding" | "audio" | "finalizing";
};

export type ExportResult = {
  blob: Blob;
  ext: "mp4" | "webm";
  mime: string;
  width: number;
  height: number;
  engine: string;
  hasAudio: boolean;
  audioSkipped: boolean;
  renderSec: number;
};

export type ExportVideoOptions = {
  format: VideoFormat;
  quality: VideoQuality;
  durationSec: number;
  audioTrack: VideoAudioTrack;
  transitionTimes: readonly number[];
  fps?: number;
  drawFrame: (ctx: CanvasRenderingContext2D, width: number, height: number, timeSec: number) => void;
  onProgress?: (progress: ExportProgress) => void;
  signal?: AbortSignal;
};

export function videoDimensions(format: VideoFormat, quality: VideoQuality): { width: number; height: number } {
  const hd = quality === "1080";
  const width = hd ? 1080 : 720;
  const height = format === "9x16" ? (hd ? 1920 : 1280) : hd ? 1350 : 900;
  return { width, height };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException("Aborted", "AbortError");
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === "AbortError";
}

async function pickH264Config(
  width: number,
  height: number,
  fps: number,
  bitrate: number,
): Promise<VideoEncoderConfig | null> {
  if (typeof VideoEncoder === "undefined" || typeof VideoFrame === "undefined") {
    return null;
  }
  const codecs = [
    "avc1.64002a",
    "avc1.640028",
    "avc1.4d002a",
    "avc1.4d0028",
    "avc1.42002a",
    "avc1.42001f",
  ];
  const hwModes: HardwareAcceleration[] = ["prefer-hardware", "no-preference", "prefer-software"];
  for (const hardwareAcceleration of hwModes) {
    for (const codec of codecs) {
      const cfg: VideoEncoderConfig = { codec, width, height, bitrate, framerate: fps, hardwareAcceleration };
      try {
        const res = await VideoEncoder.isConfigSupported(cfg);
        if (res.supported) return cfg;
      } catch {
        // Try next profile/level.
      }
    }
  }
  return null;
}

async function pickAudioConfig(
  sampleRate: number,
  numberOfChannels: number,
): Promise<{ encoderConfig: AudioEncoderConfig; muxerCodec: "aac" | "opus" } | null> {
  if (typeof AudioEncoder === "undefined" || typeof AudioData === "undefined") {
    return null;
  }
  const candidates: { codec: string; muxerCodec: "aac" | "opus"; bitrate: number }[] = [
    { codec: "mp4a.40.2", muxerCodec: "aac", bitrate: 128_000 },
    { codec: "opus", muxerCodec: "opus", bitrate: 128_000 },
  ];
  for (const c of candidates) {
    const encoderConfig: AudioEncoderConfig = {
      codec: c.codec,
      sampleRate,
      numberOfChannels,
      bitrate: c.bitrate,
    };
    try {
      const res = await AudioEncoder.isConfigSupported(encoderConfig);
      if (res.supported) return { encoderConfig, muxerCodec: c.muxerCodec };
    } catch {
      // Try next audio codec.
    }
  }
  return null;
}

function encodeAudioBufferChunks(
  buffer: AudioBuffer,
  encoder: AudioEncoder,
  signal?: AbortSignal,
): void {
  const chunkFrames = 4096;
  const chCount = buffer.numberOfChannels;
  const totalFrames = buffer.length;

  for (let offset = 0; offset < totalFrames; offset += chunkFrames) {
    throwIfAborted(signal);
    const frames = Math.min(chunkFrames, totalFrames - offset);
    const planar = new Float32Array(frames * chCount);
    for (let ch = 0; ch < chCount; ch++) {
      planar.set(buffer.getChannelData(ch).subarray(offset, offset + frames), ch * frames);
    }
    const audioData = new AudioData({
      format: "f32-planar",
      sampleRate: buffer.sampleRate,
      numberOfFrames: frames,
      numberOfChannels: chCount,
      timestamp: Math.round((offset / buffer.sampleRate) * 1_000_000),
      data: planar,
    });
    encoder.encode(audioData);
    audioData.close();
  }
}

async function exportWithWebCodecs(
  opts: ExportVideoOptions,
  width: number,
  height: number,
  fps: number,
  videoConfig: VideoEncoderConfig,
  audioBuffer: AudioBuffer | null,
  audioChoice: { encoderConfig: AudioEncoderConfig; muxerCodec: "aac" | "opus" } | null,
  t0: number,
): Promise<ExportResult> {
  throwIfAborted(opts.signal);
  const { Muxer, ArrayBufferTarget } = await import("mp4-muxer");
  throwIfAborted(opts.signal);

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: "avc", width, height },
    ...(audioChoice && audioBuffer
      ? {
          audio: {
            codec: audioChoice.muxerCodec,
            numberOfChannels: audioBuffer.numberOfChannels,
            sampleRate: audioBuffer.sampleRate,
          },
        }
      : {}),
    fastStart: "in-memory",
    firstTimestampBehavior: "offset",
  });

  let encodeError: unknown = null;
  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: err => {
      encodeError = err;
    },
  });
  let audioEncoder: AudioEncoder | null = null;

  try {
    videoEncoder.configure(videoConfig);
    if (audioChoice && audioBuffer) {
      audioEncoder = new AudioEncoder({
        output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
        error: err => {
          encodeError = err;
        },
      });
      audioEncoder.configure(audioChoice.encoderConfig);
    }

    const offscreen = document.createElement("canvas");
    offscreen.width = width;
    offscreen.height = height;
    const octx = offscreen.getContext("2d", { alpha: false });
    if (!octx) throw new Error("Canvas 2D context unavailable");

    const totalFrames = Math.max(1, Math.ceil(opts.durationSec * fps));
    const frameDurUs = Math.round(1_000_000 / fps);

    for (let i = 0; i < totalFrames; i++) {
      throwIfAborted(opts.signal);
      if (encodeError) throw encodeError;

      const t = Math.min(opts.durationSec - 0.0001, i / fps);
      opts.drawFrame(octx, width, height, t);

      const frame = new VideoFrame(offscreen, {
        timestamp: i * frameDurUs,
        duration: frameDurUs,
      });
      videoEncoder.encode(frame, { keyFrame: i % (fps * 2) === 0 });
      frame.close();

      if (videoEncoder.encodeQueueSize > 6 || i % 6 === 0) {
        const elapsed = (performance.now() - t0) / 1000;
        const etaSec = i > 5 ? Math.max(0, (elapsed / (i + 1)) * (totalFrames - i - 1)) : 0;
        opts.onProgress?.({
          percent: Math.round(((i + 1) / totalFrames) * (audioEncoder ? 90 : 95)),
          frame: i + 1,
          totalFrames,
          etaSec,
          stage: "encoding",
        });
        await new Promise(resolve => window.setTimeout(resolve, 0));
      }
      while (videoEncoder.encodeQueueSize > 12) {
        throwIfAborted(opts.signal);
        if (encodeError) throw encodeError;
        await new Promise(resolve => window.setTimeout(resolve, 12));
      }
    }

    throwIfAborted(opts.signal);
    if (audioEncoder && audioBuffer) {
      opts.onProgress?.({ percent: 93, frame: totalFrames, totalFrames, etaSec: 0, stage: "audio" });
      encodeAudioBufferChunks(audioBuffer, audioEncoder, opts.signal);
      throwIfAborted(opts.signal);
      await audioEncoder.flush();
      throwIfAborted(opts.signal);
      audioEncoder.close();
      audioEncoder = null;
    }

    opts.onProgress?.({ percent: 98, frame: totalFrames, totalFrames, etaSec: 0, stage: "finalizing" });
    await videoEncoder.flush();
    throwIfAborted(opts.signal);
    videoEncoder.close();
    if (encodeError) throw encodeError;
    muxer.finalize();
  } catch (err) {
    try {
      if (videoEncoder.state !== "closed") videoEncoder.close();
    } catch {
      // Ignore cleanup errors.
    }
    try {
      if (audioEncoder && audioEncoder.state !== "closed") audioEncoder.close();
    } catch {
      // Ignore cleanup errors.
    }
    throw err;
  }

  throwIfAborted(opts.signal);
  const blob = new Blob([target.buffer], { type: "video/mp4" });
  if (blob.size === 0) {
    throw new Error("Generated MP4 is empty");
  }
  const hasAudio = Boolean(audioChoice && audioBuffer);
  return {
    blob,
    ext: "mp4",
    mime: "video/mp4",
    width,
    height,
    engine: hasAudio ? `WebCodecs H.264 + ${audioChoice!.muxerCodec.toUpperCase()}` : "WebCodecs H.264",
    hasAudio,
    audioSkipped: opts.audioTrack !== "silent" && !hasAudio,
    renderSec: Math.round(((performance.now() - t0) / 1000) * 10) / 10,
  };
}

function awaitResumeWithAbortAndTimeout(
  ctx: AudioContext,
  signal: AbortSignal | undefined,
  timeoutMs = 1500,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    let settled = false;
    const done = (err?: unknown) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (err) reject(err);
      else resolve();
    };
    const onAbort = () => done(new DOMException("Aborted", "AbortError"));
    const timer = window.setTimeout(() => done(new Error("AudioContext.resume timed out")), timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    ctx.resume().then(() => done(), err => done(err));
  });
}

async function exportWithMediaRecorder(
  opts: ExportVideoOptions,
  width: number,
  height: number,
  fps: number,
  audioBuffer: AudioBuffer | null,
  t0: number,
): Promise<ExportResult> {
  throwIfAborted(opts.signal);
  if (typeof MediaRecorder === "undefined") {
    throw new Error("Video recording is not supported in this browser.");
  }

  const offscreen = document.createElement("canvas");
  offscreen.width = width;
  offscreen.height = height;
  const octx = offscreen.getContext("2d", { alpha: false });
  if (!octx) throw new Error("Canvas 2D context unavailable");

  // Draw the initial frame at t = 0 BEFORE captureStream() / recorder.start()
  // so frame 0 is never blank and always includes the mandatory service address.
  opts.drawFrame(octx, width, height, 0);

  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let audioSource: AudioBufferSourceNode | null = null;
  let recorder: MediaRecorder | null = null;
  let rafId = 0;
  let hasAudio = false;

  try {
    stream = offscreen.captureStream(fps);

    if (audioBuffer && typeof AudioContext !== "undefined") {
      try {
        audioCtx = new AudioContext({ sampleRate: audioBuffer.sampleRate });
        if (audioCtx.state === "suspended") {
          await awaitResumeWithAbortAndTimeout(audioCtx, opts.signal);
        }
        throwIfAborted(opts.signal);
        const dest = audioCtx.createMediaStreamDestination();
        audioSource = audioCtx.createBufferSource();
        audioSource.buffer = audioBuffer;
        audioSource.connect(dest);
        dest.stream.getAudioTracks().forEach(track => stream!.addTrack(track));
        hasAudio = true;
      } catch (err) {
        if (audioCtx) {
          void audioCtx.close();
          audioCtx = null;
        }
        audioSource = null;
        hasAudio = false;
        if (isAbortError(err)) {
          throw err;
        }
      }
    }

    const candidates: { mime: string; ext: "mp4" | "webm" }[] = [
      { mime: "video/mp4;codecs=avc1", ext: "mp4" },
      { mime: "video/mp4", ext: "mp4" },
      { mime: "video/webm;codecs=vp9,opus", ext: "webm" },
      { mime: "video/webm;codecs=vp8,opus", ext: "webm" },
      { mime: "video/webm", ext: "webm" },
    ];
    const picked = candidates.find(c => MediaRecorder.isTypeSupported(c.mime)) ?? { mime: "", ext: "webm" as const };

    recorder = new MediaRecorder(
      stream,
      picked.mime ? { mimeType: picked.mime, videoBitsPerSecond: 4_500_000 } : undefined,
    );
    const chunks: Blob[] = [];
    let recorderErr: Error | null = null;
    let notifyLoopError: ((err: Error) => void) | null = null;

    recorder.ondataavailable = e => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    const stopped = new Promise<void>((resolve, reject) => {
      recorder!.onstop = () => {
        if (recorderErr) reject(recorderErr);
        else resolve();
      };
      recorder!.onerror = ev => {
        const detail = (ev as unknown as { error?: Error }).error;
        recorderErr = detail ?? new Error("MediaRecorder failed");
        notifyLoopError?.(recorderErr);
        reject(recorderErr);
      };
    });
    // Prevent unhandled rejection if onerror fires before `await stopped` is reached.
    stopped.catch(() => {});

    recorder.start();
    audioSource?.start();

    const totalFrames = Math.max(1, Math.ceil(opts.durationSec * fps));
    const startTs = performance.now();

    await new Promise<void>((resolve, reject) => {
      const finish = (err?: unknown) => {
        notifyLoopError = null;
        opts.signal?.removeEventListener("abort", onAbort);
        window.cancelAnimationFrame(rafId);
        if (err) reject(err);
        else resolve();
      };
      const onAbort = () => finish(new DOMException("Aborted", "AbortError"));
      notifyLoopError = err => finish(err);

      if (recorderErr) {
        finish(recorderErr);
        return;
      }
      if (opts.signal?.aborted) {
        onAbort();
        return;
      }
      opts.signal?.addEventListener("abort", onAbort, { once: true });

      const step = (now: number) => {
        try {
          if (opts.signal?.aborted) {
            finish(new DOMException("Aborted", "AbortError"));
            return;
          }
          if (recorderErr) {
            finish(recorderErr);
            return;
          }
          const elapsed = (now - startTs) / 1000;
          const t = Math.min(opts.durationSec - 0.001, elapsed);
          opts.drawFrame(octx, width, height, t);
          const pct = Math.min(98, Math.round((elapsed / opts.durationSec) * 100));
          opts.onProgress?.({
            percent: pct,
            frame: Math.min(totalFrames, Math.floor(elapsed * fps)),
            totalFrames,
            etaSec: Math.max(0, opts.durationSec - elapsed),
            stage: "encoding",
          });
          if (elapsed < opts.durationSec) {
            rafId = window.requestAnimationFrame(step);
          } else {
            finish();
          }
        } catch (err) {
          finish(err);
        }
      };

      rafId = window.requestAnimationFrame(step);
    });

    if (recorder.state !== "inactive") {
      recorder.stop();
    }
    await stopped;
    throwIfAborted(opts.signal);

    const mime = picked.mime || "video/webm";
    const blob = new Blob(chunks, { type: mime });
    if (blob.size === 0) {
      throw new Error("Recorded video is empty");
    }
    return {
      blob,
      ext: picked.ext,
      mime,
      width,
      height,
      engine: "MediaRecorder",
      hasAudio,
      audioSkipped: opts.audioTrack !== "silent" && !hasAudio,
      renderSec: Math.round(((performance.now() - t0) / 1000) * 10) / 10,
    };
  } finally {
    window.cancelAnimationFrame(rafId);
    try {
      if (recorder && recorder.state !== "inactive") recorder.stop();
    } catch {
      // Ignore cleanup errors.
    }
    try {
      audioSource?.stop();
    } catch {
      // Ignore cleanup errors.
    }
    stream?.getTracks().forEach(track => track.stop());
    if (audioCtx && audioCtx.state !== "closed") {
      void audioCtx.close();
    }
  }
}

/** Export the configured video recap locally in the browser. */
export async function exportRecapVideo(opts: ExportVideoOptions): Promise<ExportResult> {
  throwIfAborted(opts.signal);
  const fps = opts.fps ?? 30;
  const { width, height } = videoDimensions(opts.format, opts.quality);
  const bitrate = opts.quality === "1080" ? 6_500_000 : 3_800_000;
  const t0 = performance.now();

  opts.onProgress?.({
    percent: 2,
    frame: 0,
    totalFrames: Math.max(1, Math.ceil(opts.durationSec * fps)),
    etaSec: 0,
    stage: "probing",
  });

  const wantAudio = opts.audioTrack !== "silent";
  const audioBuffer = wantAudio
    ? await renderSoundtrackBuffer(opts.audioTrack, opts.durationSec, opts.transitionTimes, AUDIO_SAMPLE_RATE)
    : null;
  throwIfAborted(opts.signal);

  const videoConfig = await pickH264Config(width, height, fps, bitrate);
  const audioChoice = audioBuffer
    ? await pickAudioConfig(audioBuffer.sampleRate, audioBuffer.numberOfChannels)
    : null;

  // If the user selected a soundtrack and WebCodecs lacks an AudioEncoder, prefer MediaRecorder
  // so the chosen audio track is preserved instead of silently dropped.
  const canUseWebCodecs = Boolean(videoConfig) && (!wantAudio || Boolean(audioChoice) || typeof MediaRecorder === "undefined");

  if (canUseWebCodecs && videoConfig) {
    try {
      return await exportWithWebCodecs(opts, width, height, fps, videoConfig, audioBuffer, audioChoice, t0);
    } catch (err) {
      if (isAbortError(err) || typeof MediaRecorder === "undefined") {
        throw err;
      }
      // Fall back to MediaRecorder if WebCodecs fails at runtime.
    }
  }
  return exportWithMediaRecorder(opts, width, height, fps, audioBuffer, t0);
}

export { AUDIO_CHANNELS };
