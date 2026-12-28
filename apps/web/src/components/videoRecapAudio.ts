/**
 * Pure Web Audio procedural soundtrack synthesizer for Endurance Hunters video recaps.
 *
 * Generates copyright-free energetic electronic tracks offline using
 * OfflineAudioContext, synchronized to the exact video duration and scene
 * transition timestamps. Runs 100% locally in the browser with zero audio assets.
 */

import type { VideoAudioTrack } from "../videoRecapModel";

export const AUDIO_SAMPLE_RATE = 48_000;
export const AUDIO_CHANNELS = 2;

type TrackProfile = {
  bpm: number;
  rootMidi: number;
  chords: number[][];
  arp: number[];
  bassPattern: number[];
  hatDensity: 2 | 4;
  kickPunch: number;
  synthBrightness: number;
  padGain: number;
};

const TRACKS: Record<Exclude<VideoAudioTrack, "silent">, TrackProfile> = {
  pulse: {
    bpm: 126,
    rootMidi: 57, // A3 minor / C major uplifting drive
    chords: [
      [0, 3, 7, 10],
      [8, 12, 15, 19],
      [3, 7, 10, 14],
      [5, 8, 12, 15],
    ],
    arp: [0, 7, 12, 7, 3, 10, 15, 10],
    bassPattern: [0, -1, 0, 0, -1, 0, 7, -1],
    hatDensity: 2,
    kickPunch: 0.56,
    synthBrightness: 2600,
    padGain: 0.08,
  },
  sprint: {
    bpm: 136,
    rootMidi: 60, // C4 high-energy cardio drive
    chords: [
      [0, 4, 7, 11],
      [9, 12, 16, 19],
      [5, 9, 12, 16],
      [7, 11, 14, 19],
    ],
    arp: [0, 4, 7, 12, 7, 4, 11, 12],
    bassPattern: [0, 0, -1, 0, 0, -1, 7, 5],
    hatDensity: 4,
    kickPunch: 0.62,
    synthBrightness: 3400,
    padGain: 0.07,
  },
  horizon: {
    bpm: 114,
    rootMidi: 53, // F3 warm inspiring synthwave
    chords: [
      [0, 4, 7, 11],
      [2, 5, 9, 12],
      [9, 12, 16, 19],
      [7, 11, 14, 19],
    ],
    arp: [0, 7, 11, 14, 12, 7, 4, 0],
    bassPattern: [0, -1, -1, 0, -1, 0, -1, 7],
    hatDensity: 2,
    kickPunch: 0.44,
    synthBrightness: 1850,
    padGain: 0.11,
  },
};

function midiToHz(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

function makeNoiseBuffer(ctx: BaseAudioContext, seconds: number): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  // Deterministic PRNG so audio renders identically every time.
  let seed = 0x51a7f3c9;
  for (let i = 0; i < length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    data[i] = (seed / 0xffffffff) * 2 - 1;
  }
  return buffer;
}

function scheduleKick(ctx: BaseAudioContext, dest: AudioNode, time: number, punch: number): void {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(148, time);
  osc.frequency.exponentialRampToValueAtTime(42, time + 0.11);

  gain.gain.setValueAtTime(0.001, time);
  gain.gain.linearRampToValueAtTime(punch, time + 0.006);
  gain.gain.exponentialRampToValueAtTime(0.0008, time + 0.22);

  osc.connect(gain);
  gain.connect(dest);
  osc.start(time);
  osc.stop(time + 0.24);
}

function scheduleHat(
  ctx: BaseAudioContext,
  dest: AudioNode,
  noise: AudioBuffer,
  time: number,
  accent: boolean,
): void {
  const src = ctx.createBufferSource();
  src.buffer = noise;

  const hp = ctx.createBiquadFilter();
  hp.type = "highpass";
  hp.frequency.setValueAtTime(accent ? 7200 : 9000, time);

  const gain = ctx.createGain();
  const peak = accent ? 0.11 : 0.055;
  const dur = accent ? 0.075 : 0.04;
  gain.gain.setValueAtTime(peak, time);
  gain.gain.exponentialRampToValueAtTime(0.0008, time + dur);

  src.connect(hp);
  hp.connect(gain);
  gain.connect(dest);
  src.start(time);
  src.stop(time + dur + 0.01);
}

function scheduleClap(ctx: BaseAudioContext, dest: AudioNode, noise: AudioBuffer, time: number): void {
  const src = ctx.createBufferSource();
  src.buffer = noise;

  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.setValueAtTime(1650, time);
  bp.Q.setValueAtTime(1.4, time);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.001, time);
  gain.gain.linearRampToValueAtTime(0.16, time + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.0008, time + 0.14);

  src.connect(bp);
  bp.connect(gain);
  gain.connect(dest);
  src.start(time);
  src.stop(time + 0.16);
}

function scheduleBass(ctx: BaseAudioContext, dest: AudioNode, time: number, dur: number, freq: number): void {
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();

  osc.type = "sawtooth";
  osc.frequency.setValueAtTime(freq, time);

  filter.type = "lowpass";
  filter.frequency.setValueAtTime(680, time);
  filter.frequency.exponentialRampToValueAtTime(190, time + dur);

  gain.gain.setValueAtTime(0.001, time);
  gain.gain.linearRampToValueAtTime(0.24, time + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

  osc.connect(filter);
  filter.connect(gain);
  gain.connect(dest);
  osc.start(time);
  osc.stop(time + dur + 0.02);
}

function schedulePluck(
  ctx: BaseAudioContext,
  dest: AudioNode,
  time: number,
  dur: number,
  freq: number,
  brightness: number,
  pan: number,
): void {
  const osc = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const gain = ctx.createGain();
  const panner = typeof ctx.createStereoPanner === "function" ? ctx.createStereoPanner() : null;

  osc.type = "triangle";
  osc.frequency.setValueAtTime(freq, time);

  filter.type = "lowpass";
  filter.frequency.setValueAtTime(brightness, time);
  filter.frequency.exponentialRampToValueAtTime(520, time + dur);

  gain.gain.setValueAtTime(0.001, time);
  gain.gain.linearRampToValueAtTime(0.14, time + 0.008);
  gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

  osc.connect(filter);
  filter.connect(gain);
  if (panner) {
    panner.pan.setValueAtTime(pan, time);
    gain.connect(panner);
    panner.connect(dest);
  } else {
    gain.connect(dest);
  }
  osc.start(time);
  osc.stop(time + dur + 0.02);
}

function schedulePadChord(
  ctx: BaseAudioContext,
  dest: AudioNode,
  time: number,
  dur: number,
  midis: number[],
  padGain: number,
): void {
  const filter = ctx.createBiquadFilter();
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(1350, time);

  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.001, time);
  gain.gain.linearRampToValueAtTime(padGain, time + Math.min(0.35, dur * 0.25));
  gain.gain.setValueAtTime(padGain, Math.max(time + 0.1, time + dur - 0.25));
  gain.gain.exponentialRampToValueAtTime(0.001, time + dur);

  filter.connect(gain);
  gain.connect(dest);

  for (const m of midis) {
    const osc = ctx.createOscillator();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(midiToHz(m), time);
    osc.connect(filter);
    osc.start(time);
    osc.stop(time + dur + 0.03);
  }
}

function scheduleTransitionAccent(
  ctx: BaseAudioContext,
  dest: AudioNode,
  noise: AudioBuffer,
  time: number,
  rootMidi: number,
): void {
  // Subtle filtered air whoosh leading into the new scene + crisp chime.
  const whooshStart = Math.max(0, time - 0.18);
  const src = ctx.createBufferSource();
  src.buffer = noise;
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.setValueAtTime(420, whooshStart);
  bp.frequency.exponentialRampToValueAtTime(2400, time + 0.04);
  bp.Q.setValueAtTime(2.2, whooshStart);

  const wg = ctx.createGain();
  wg.gain.setValueAtTime(0.001, whooshStart);
  wg.gain.linearRampToValueAtTime(0.09, time);
  wg.gain.exponentialRampToValueAtTime(0.001, time + 0.14);

  src.connect(bp);
  bp.connect(wg);
  wg.connect(dest);
  src.start(whooshStart);
  src.stop(time + 0.16);

  // Soft harmonic sparkle chime at scene entry
  const osc = ctx.createOscillator();
  const cg = ctx.createGain();
  osc.type = "sine";
  osc.frequency.setValueAtTime(midiToHz(rootMidi + 24), time);
  cg.gain.setValueAtTime(0.001, time);
  cg.gain.linearRampToValueAtTime(0.075, time + 0.012);
  cg.gain.exponentialRampToValueAtTime(0.0008, time + 0.26);
  osc.connect(cg);
  cg.connect(dest);
  osc.start(time);
  osc.stop(time + 0.28);
}

/**
 * Render a full stereo AudioBuffer for the chosen soundtrack and duration.
 * Returns null when track is "silent" or OfflineAudioContext is unavailable.
 */
export async function renderSoundtrackBuffer(
  track: VideoAudioTrack,
  durationSec: number,
  transitionTimes: readonly number[] = [],
  sampleRate = AUDIO_SAMPLE_RATE,
): Promise<AudioBuffer | null> {
  if (track === "silent" || durationSec <= 0) return null;
  const OfflineCtor =
    typeof OfflineAudioContext !== "undefined"
      ? OfflineAudioContext
      : (globalThis as unknown as { webkitOfflineAudioContext?: typeof OfflineAudioContext }).webkitOfflineAudioContext;
  if (!OfflineCtor) return null;

  const profile = TRACKS[track];
  const frameCount = Math.max(1, Math.ceil(durationSec * sampleRate));
  const ctx = new OfflineCtor(AUDIO_CHANNELS, frameCount, sampleRate);

  // Master limiter + smooth fade-in / fade-out
  const master = ctx.createGain();
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.setValueAtTime(-10, 0);
  compressor.ratio.setValueAtTime(4, 0);
  compressor.attack.setValueAtTime(0.005, 0);
  compressor.release.setValueAtTime(0.12, 0);

  master.gain.setValueAtTime(0.001, 0);
  master.gain.linearRampToValueAtTime(0.92, Math.min(0.28, durationSec * 0.15));
  const fadeStart = Math.max(0.3, durationSec - Math.min(0.9, durationSec * 0.18));
  master.gain.setValueAtTime(0.92, fadeStart);
  master.gain.linearRampToValueAtTime(0.001, durationSec);

  master.connect(compressor);
  compressor.connect(ctx.destination);

  const noise = makeNoiseBuffer(ctx, 0.35);
  const beatDur = 60 / profile.bpm;
  const eighthDur = beatDur / 2;
  const barDur = beatDur * 4;
  const totalBeats = Math.ceil(durationSec / beatDur);

  // Schedule chord pads per bar
  const totalBars = Math.ceil(durationSec / barDur);
  for (let bar = 0; bar < totalBars; bar++) {
    const t = bar * barDur;
    if (t >= durationSec) break;
    const chord = profile.chords[bar % profile.chords.length].map(semi => profile.rootMidi + semi);
    schedulePadChord(ctx, master, t, Math.min(barDur, durationSec - t), chord, profile.padGain);
  }

  // Schedule percussion (kick on every beat, clap on 2 & 4, hi-hats on subdivisions)
  for (let beat = 0; beat < totalBeats; beat++) {
    const t = beat * beatDur;
    if (t >= durationSec - 0.05) break;
    scheduleKick(ctx, master, t, profile.kickPunch);
    if (beat % 2 === 1) {
      scheduleClap(ctx, master, noise, t);
    }
    const subStep = beatDur / profile.hatDensity;
    for (let s = 0; s < profile.hatDensity; s++) {
      const ht = t + s * subStep;
      if (ht >= durationSec - 0.03) break;
      const isOffbeat = s === Math.floor(profile.hatDensity / 2);
      if (s > 0 || profile.hatDensity === 4) {
        scheduleHat(ctx, master, noise, ht, isOffbeat);
      }
    }
  }

  // Schedule energetic bassline and arpeggio plucks on 8th notes
  const totalEighths = Math.ceil(durationSec / eighthDur);
  for (let step = 0; step < totalEighths; step++) {
    const t = step * eighthDur;
    if (t >= durationSec - 0.04) break;
    const barIdx = Math.floor(step / 8);
    const chord = profile.chords[barIdx % profile.chords.length];
    const chordRoot = profile.rootMidi + chord[0];

    const bassOffset = profile.bassPattern[step % profile.bassPattern.length];
    if (bassOffset >= 0) {
      scheduleBass(ctx, master, t, eighthDur * 0.92, midiToHz(chordRoot - 12 + bassOffset));
    }

    const arpOffset = profile.arp[step % profile.arp.length];
    const pan = step % 2 === 0 ? -0.22 : 0.22;
    schedulePluck(
      ctx,
      master,
      t,
      eighthDur * 0.85,
      midiToHz(chordRoot + 12 + (arpOffset % 12)),
      profile.synthBrightness,
      pan,
    );
  }

  // Schedule crisp whoosh + chime accents at each scene change (skip t=0)
  for (const t of transitionTimes) {
    if (t > 0.25 && t < durationSec - 0.15) {
      scheduleTransitionAccent(ctx, master, noise, t, profile.rootMidi);
    }
  }

  return ctx.startRendering();
}
