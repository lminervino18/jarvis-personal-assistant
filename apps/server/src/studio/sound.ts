import { readFileSync, writeFileSync } from "node:fs";
import type { MusicKind, SfxKind } from "@jarvis/contracts";
import { decodeWav, toSamples } from "../voice/pcm.js";

export const SOUND_RATE = 48000;

/** Deterministic noise, so a sound is the same every time it is made. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TAU = Math.PI * 2;
const samples = (ms: number) => Math.max(1, Math.round((ms / 1000) * SOUND_RATE));
const db = (x: number) => 10 ** (x / 20);

function peakNormalize(buffer: Float32Array, peak: number): Float32Array {
  let max = 0;
  for (const value of buffer) max = Math.max(max, Math.abs(value));
  if (max === 0) return buffer;
  const gain = peak / max;
  for (let i = 0; i < buffer.length; i++) buffer[i]! *= gain;
  return buffer;
}

function onePoleLow(input: Float32Array, cutoff: (i: number) => number): Float32Array {
  const out = new Float32Array(input.length);
  let y = 0;
  for (let i = 0; i < input.length; i++) {
    const a = 1 - Math.exp((-TAU * cutoff(i)) / SOUND_RATE);
    y += a * (input[i]! - y);
    out[i] = y;
  }
  return out;
}

function highPass(input: Float32Array, cutoff: (i: number) => number): Float32Array {
  const low = onePoleLow(input, cutoff);
  return input.map((value, i) => value - low[i]!);
}

function noise(length: number, seed: number): Float32Array {
  const random = rng(seed);
  return Float32Array.from({ length }, () => random() * 2 - 1);
}

const env = (i: number, n: number, attack: number, decay: number) => Math.min(1, i / Math.max(1, attack * n)) * Math.exp((-decay * i) / n);

/** One sound effect, synthesized, peaking at -3 dBFS before its own gain. */
export function synthSfx(kind: SfxKind, seed = 1): Float32Array {
  switch (kind) {
    case "whoosh": {
      const n = samples(750);
      const raw = noise(n, seed);
      const swept = onePoleLow(highPass(raw, () => 280), (i) => 500 + 5200 * Math.sin((Math.PI * i) / n) ** 1.5);
      return peakNormalize(swept.map((v, i) => v * Math.sin((Math.PI * i) / n) ** 1.6), db(-3));
    }
    case "riser": {
      const n = samples(1600);
      const raw = noise(n, seed + 3);
      const hi = highPass(raw, (i) => 400 + (6000 * i) / n);
      const out = new Float32Array(n);
      let phase = 0;
      for (let i = 0; i < n; i++) {
        phase += (TAU * (180 + (1100 * i) / n)) / SOUND_RATE;
        out[i] = (hi[i]! * 0.7 + Math.sin(phase) * 0.45) * (i / n) ** 2.2;
      }
      return peakNormalize(out, db(-4));
    }
    case "hit":
    case "boom": {
      const n = samples(kind === "boom" ? 1500 : 800);
      const out = new Float32Array(n);
      const low = onePoleLow(noise(n, seed), () => 220);
      let phase = 0;
      for (let i = 0; i < n; i++) {
        const t = i / SOUND_RATE;
        phase += (TAU * (46 + 120 * Math.exp(-t * 14))) / SOUND_RATE;
        out[i] = (Math.sin(phase) * 0.95 + low[i]! * 0.5 * Math.exp(-t * 30)) * Math.exp(-t * (kind === "boom" ? 2.2 : 5.5));
      }
      return peakNormalize(out, db(-2.5));
    }
    case "pop": {
      const n = samples(260);
      const out = new Float32Array(n);
      let phase = 0;
      for (let i = 0; i < n; i++) {
        const t = i / SOUND_RATE;
        phase += (TAU * (240 + 700 * Math.exp(-t * 38))) / SOUND_RATE;
        out[i] = Math.sin(phase) * Math.exp(-t * 20);
      }
      return peakNormalize(out, db(-5));
    }
    case "click":
    case "tick": {
      const n = samples(kind === "click" ? 90 : 70);
      const nz = noise(n, seed + 7);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SOUND_RATE;
        out[i] = (nz[i]! * 0.5 * Math.exp(-t * 600) + Math.sin(TAU * (kind === "click" ? 1900 : 1250) * t) * Math.exp(-t * 90)) * 0.9;
      }
      return peakNormalize(out, db(-8));
    }
    case "snap": {
      const n = samples(220);
      const raw = highPass(noise(n, seed + 11), () => 1800);
      const out = new Float32Array(n);
      let phase = 0;
      for (let i = 0; i < n; i++) {
        const t = i / SOUND_RATE;
        phase += (TAU * (190 + 400 * Math.exp(-t * 60))) / SOUND_RATE;
        out[i] = (raw[i]! * Math.exp(-t * 55) * 0.9 + Math.sin(phase) * Math.exp(-t * 35) * 0.6) * 0.95;
      }
      return peakNormalize(out, db(-4));
    }
    case "shimmer": {
      const n = samples(1400);
      const out = new Float32Array(n);
      const random = rng(seed + 5);
      const partials = Array.from({ length: 9 }, () => ({ f: 1800 + random() * 5200, p: random() * TAU, m: 3 + random() * 6 }));
      for (let i = 0; i < n; i++) {
        const t = i / SOUND_RATE;
        let value = 0;
        for (const part of partials) value += Math.sin(TAU * part.f * t + part.p) * (0.6 + 0.4 * Math.sin(TAU * part.m * t));
        out[i] = value * env(i, n, 0.04, 4.2);
      }
      return peakNormalize(out, db(-9));
    }
    case "chime": {
      const n = samples(1500);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SOUND_RATE;
        out[i] = (Math.sin(TAU * 988 * t) + 0.5 * Math.sin(TAU * 1480 * t) * Math.exp(-t * 3) + 0.3 * Math.sin(TAU * 2637 * t) * Math.exp(-t * 6)) * Math.exp(-t * 2.8);
      }
      return peakNormalize(out, db(-7));
    }
    case "swell": {
      const n = samples(1800);
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const t = i / SOUND_RATE;
        const shape = Math.sin((Math.PI * i) / n) ** 2;
        out[i] = (Math.sin(TAU * 110 * t) + Math.sin(TAU * 165.3 * t) * 0.6 + Math.sin(TAU * 220.6 * t) * 0.4) * shape;
      }
      return peakNormalize(out, db(-8));
    }
  }
}

const NOTE = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

interface MusicSpec {
  minor: boolean;
  root: number;
  kick: boolean;
  hat: boolean;
  bass: boolean;
  pad: boolean;
  pluck: boolean;
  drone: boolean;
}

const MUSIC: Record<Exclude<MusicKind, "none">, MusicSpec> = {
  pulse: { minor: true, root: 45, kick: true, hat: true, bass: true, pad: true, pluck: false, drone: false },
  ambient: { minor: true, root: 48, kick: false, hat: false, bass: false, pad: true, pluck: false, drone: false },
  tension: { minor: true, root: 38, kick: false, hat: false, bass: false, pad: false, pluck: false, drone: true },
  bright: { minor: false, root: 48, kick: true, hat: true, bass: true, pad: false, pluck: true, drone: false },
  minimal: { minor: true, root: 45, kick: false, hat: true, bass: true, pad: false, pluck: false, drone: false },
};

/** A music bed made of code: the same kind, tempo and length give the same audio, and it ends with a fade. */
export function synthMusic(kind: Exclude<MusicKind, "none">, bpm: number, durationMs: number): Float32Array {
  const n = samples(durationMs);
  const out = new Float32Array(n);
  const spec = MUSIC[kind];
  const beat = (60 / bpm) * SOUND_RATE;
  const scale = spec.minor ? [0, 3, 7, 10] : [0, 4, 7, 11];
  const chords = spec.minor ? [0, -2, -4, -5] : [0, -3, -5, -7];
  const random = rng(7);
  const noiseBed = noise(n, 99);
  const hatBed = highPass(noiseBed, () => 6500);
  const kick = synthSfx("hit", 3).slice(0, samples(260));
  const beats = Math.ceil(n / beat);
  for (let b = 0; b < beats; b++) {
    const start = Math.round(b * beat);
    const bar = Math.floor(b / 4);
    const chordRoot = spec.root + chords[bar % chords.length]!;
    if (spec.kick && b % 2 === 0) for (let i = 0; i < kick.length && start + i < n; i++) out[start + i]! += kick[i]! * 0.55;
    if (spec.hat) {
      const at = Math.round(start + beat / 2);
      for (let i = 0; i < samples(60) && at + i < n; i++) out[at + i]! += hatBed[at + i]! * Math.exp(-i / (SOUND_RATE * 0.012)) * 0.22;
    }
    if (spec.bass) {
      const f = NOTE(chordRoot - 12);
      const length = Math.round(beat * 0.9);
      for (let i = 0; i < length && start + i < n; i++) {
        const t = i / SOUND_RATE;
        out[start + i]! += Math.sin(TAU * f * t) * 0.38 * Math.exp(-t * 3.2) * Math.min(1, i / 120);
      }
    }
    if (spec.pluck) {
      for (let s = 0; s < 2; s++) {
        const at = Math.round(start + (s * beat) / 2);
        const f = NOTE(chordRoot + 12 + scale[(b * 2 + s) % scale.length]!);
        for (let i = 0; i < samples(280) && at + i < n; i++) {
          const t = i / SOUND_RATE;
          const tri = (2 / Math.PI) * Math.asin(Math.sin(TAU * f * t));
          out[at + i]! += tri * 0.2 * Math.exp(-t * 11);
        }
      }
    }
  }
  if (spec.pad) {
    const barLength = beat * 4;
    for (let i = 0; i < n; i++) {
      const t = i / SOUND_RATE;
      const bar = Math.floor(i / barLength);
      const root = spec.root + chords[bar % chords.length]!;
      const within = (i % barLength) / barLength;
      const swell = Math.min(1, within * 6) * Math.min(1, (1 - within) * 6);
      let value = 0;
      for (const [index, step] of scale.entries()) value += Math.sin(TAU * NOTE(root + 12 + step) * t + index) * 0.5 + Math.sin(TAU * NOTE(root + 12 + step) * 1.004 * t) * 0.5;
      out[i]! += (value / scale.length) * 0.32 * (0.55 + 0.45 * swell);
    }
  }
  if (spec.drone) {
    const f = NOTE(spec.root - 12);
    for (let i = 0; i < n; i++) {
      const t = i / SOUND_RATE;
      const pulse = 0.7 + 0.3 * Math.sin(TAU * (bpm / 60 / 2) * t);
      out[i]! += (Math.sin(TAU * f * t) + 0.5 * Math.sin(TAU * f * 1.5 * t + 1) + 0.3 * Math.sin(TAU * f * 2.01 * t)) * 0.3 * pulse + (hatBed[i]! * 0.04 * (i / n)) + (random() - 0.5) * 0.0005;
    }
  }
  const fadeIn = samples(350);
  const fadeOut = Math.min(n, samples(900));
  for (let i = 0; i < n; i++) {
    const inGain = Math.min(1, i / fadeIn);
    const outGain = Math.min(1, (n - i) / fadeOut);
    out[i]! *= inGain * outGain;
  }
  return out;
}

/** A real track cut to the video's length: it comes in at once on its downbeat and leaves with a fade that follows the end of the video. */
function shapeBed(bed: Float32Array, length: number): Float32Array {
  const out = new Float32Array(length);
  const fadeIn = samples(40);
  const fadeOut = Math.min(length, samples(1100));
  for (let i = 0; i < length; i++) {
    const value = bed[i] ?? 0;
    out[i] = value * Math.min(1, i / fadeIn) * Math.min(1, (length - i) / fadeOut);
  }
  return out;
}

function rms(buffer: Float32Array): number {
  if (buffer.length === 0) return 0;
  let sum = 0;
  for (const value of buffer) sum += value * value;
  return Math.sqrt(sum / buffer.length);
}

/** Reads a mono WAV into float samples at the mixing rate. */
export function readWavMono(path: string): Float32Array {
  const wav = decodeWav(new Uint8Array(readFileSync(path)));
  const pcm = toSamples(wav.pcm);
  if (wav.sampleRate === SOUND_RATE) return Float32Array.from(pcm, (v) => v / 32768);
  const ratio = wav.sampleRate / SOUND_RATE;
  const length = Math.floor(pcm.length / ratio);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const position = i * ratio;
    const index = Math.floor(position);
    const frac = position - index;
    out[i] = ((pcm[index] ?? 0) * (1 - frac) + (pcm[index + 1] ?? pcm[index] ?? 0) * frac) / 32768;
  }
  return out;
}

export interface MixTrack {
  startMs: number;
  data: Float32Array;
  gain: number;
  pan: number;
}

export interface Mix {
  durationMs: number;
  narration: { startMs: number; endMs: number }[];
  tracks: MixTrack[];
  music?: { kind: Exclude<MusicKind, "none">; bpm: number; level: number; bed?: Float32Array };
}

export interface MixResult {
  path: string;
  peakDb: number;
  rmsDb: number;
}

/**
 * Sums narration, effects and music into a stereo 48 kHz WAV. Music sits under the voice, never
 * louder than it, and goes down further while someone speaks; a soft limiter keeps the peaks under -1 dBFS.
 */
export function writeMix(mix: Mix, path: string): MixResult {
  const n = samples(mix.durationMs);
  const left = new Float32Array(n);
  const right = new Float32Array(n);
  const add = (track: MixTrack) => {
    const offset = samples(track.startMs);
    const angle = ((track.pan + 1) * Math.PI) / 4;
    const l = Math.cos(angle) * Math.SQRT2 * track.gain;
    const r = Math.sin(angle) * Math.SQRT2 * track.gain;
    for (let i = 0; i < track.data.length && offset + i < n; i++) {
      left[offset + i]! += track.data[i]! * l;
      right[offset + i]! += track.data[i]! * r;
    }
  };
  if (mix.music) {
    const bed = mix.music.bed ? shapeBed(mix.music.bed, n) : synthMusic(mix.music.kind, mix.music.bpm, mix.durationMs);
    const target = db(-23) * (0.35 + mix.music.level * 1.3);
    const gain = rms(bed) > 0 ? target / rms(bed) : 0;
    const ducking = new Float32Array(n).fill(1);
    for (const span of mix.narration) {
      const from = samples(Math.max(0, span.startMs - 80));
      const to = Math.min(n, samples(span.endMs + 120));
      for (let i = from; i < to; i++) ducking[i] = mix.music.bed ? 0.33 : 0.4;
    }
    let smooth = 1;
    const attack = 1 - Math.exp(-1 / (SOUND_RATE * 0.05));
    const release = 1 - Math.exp(-1 / (SOUND_RATE * 0.35));
    for (let i = 0; i < n; i++) {
      smooth += (ducking[i]! - smooth) * (ducking[i]! < smooth ? attack : release);
      left[i]! += bed[i]! * gain * smooth;
      right[i]! += bed[i]! * gain * smooth;
    }
  }
  for (const track of mix.tracks) add(track);
  const ceiling = db(-1.2);
  let peak = 0;
  let energy = 0;
  const pcm = new Int16Array(n * 2);
  for (let i = 0; i < n; i++) {
    const l = Math.tanh(left[i]! * 0.9) * ceiling;
    const r = Math.tanh(right[i]! * 0.9) * ceiling;
    peak = Math.max(peak, Math.abs(l), Math.abs(r));
    energy += l * l + r * r;
    pcm[i * 2] = Math.round(l * 32767);
    pcm[i * 2 + 1] = Math.round(r * 32767);
  }
  const bytes = new Uint8Array(pcm.buffer);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + bytes.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(SOUND_RATE, 24);
  header.writeUInt32LE(SOUND_RATE * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(bytes.length, 40);
  writeFileSync(path, Buffer.concat([header, Buffer.from(bytes)]));
  return { path, peakDb: 20 * Math.log10(peak || 1e-9), rmsDb: 10 * Math.log10(energy / (2 * n) || 1e-12) };
}

/** Gain that brings a narration take to a steady speaking level without clipping. */
export function speechGain(data: Float32Array): number {
  const level = rms(data);
  if (level === 0) return 1;
  let peak = 0;
  for (const value of data) peak = Math.max(peak, Math.abs(value));
  return Math.min(db(-18) / level, db(-2) / peak, 6);
}
