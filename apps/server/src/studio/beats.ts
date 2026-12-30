export const ANALYSIS_RATE = 22050;
const FRAME = 1024;
const HOP = 256;
const MIN_BPM = 70;
const MAX_BPM = 180;
const PRIOR_BPM = 112;

/** Where a track's pulse sits: its tempo and the time of one downbeat (the first beat of a bar). */
export interface BeatGrid {
  bpm: number;
  beatMs: number;
  /** A downbeat, in milliseconds from the start of the track; bars repeat every four beats from here. */
  downbeatMs: number;
  /** How hard each bar of the track hits, from 0 to 1, first bar of the grid first. */
  barEnergy: number[];
  /** How sure the pulse is, from 0 (no pulse) to 1 (a clean one). */
  confidence: number;
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let length = 2; length <= n; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let start = 0; start < n; start += length) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < length / 2; k++) {
        const a = start + k;
        const b = a + length / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a]! += tr;
        im[a]! += ti;
        const next = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = next;
      }
    }
  }
}

/** How much new sound appears in every hop (spectral flux over log-compressed bands), the signal beats are read from. */
export function onsetEnvelope(samples: Float32Array): { flux: Float32Array; low: Float32Array; rms: Float32Array } {
  const frames = Math.max(0, Math.floor((samples.length - FRAME) / HOP));
  const flux = new Float32Array(frames);
  const low = new Float32Array(frames);
  const rms = new Float32Array(frames);
  const window = Float64Array.from({ length: FRAME }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME - 1)));
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  let previous = new Float64Array(FRAME / 2);
  const magnitudes = new Float64Array(FRAME / 2);
  const loBin = 2;
  const lowBin = Math.ceil((200 * FRAME) / ANALYSIS_RATE);
  const hiBin = Math.floor(FRAME / 2 * (8000 / (ANALYSIS_RATE / 2)));
  for (let frame = 0; frame < frames; frame++) {
    const offset = frame * HOP;
    let energy = 0;
    for (let i = 0; i < FRAME; i++) {
      const value = samples[offset + i]!;
      re[i] = value * window[i]!;
      im[i] = 0;
      energy += value * value;
    }
    rms[frame] = Math.sqrt(energy / FRAME);
    fft(re, im);
    let total = 0;
    let bass = 0;
    for (let bin = loBin; bin < hiBin; bin++) {
      const magnitude = Math.log1p(10 * Math.hypot(re[bin]!, im[bin]!));
      magnitudes[bin] = magnitude;
      const rise = Math.max(0, magnitude - previous[bin]!);
      total += rise;
      if (bin < lowBin) bass += rise;
    }
    flux[frame] = total;
    low[frame] = bass;
    previous = Float64Array.from(magnitudes);
  }
  return { flux, low, rms };
}

const framesPerSecond = ANALYSIS_RATE / HOP;
/** A hit is seen in the frame that ends on it, which starts this long before it. */
const ONSET_LAG_FRAMES = FRAME / HOP;

function normalized(values: Float32Array): Float32Array {
  let sum = 0;
  for (const value of values) sum += value;
  const mean = sum / Math.max(1, values.length);
  let max = 0;
  const out = values.map((value) => Math.max(0, value - mean));
  for (const value of out) max = Math.max(max, value);
  return max > 0 ? out.map((value) => value / max) : out;
}

/** The tempo that best repeats the onsets: autocorrelation over the usual range, leaning on the tempos music mostly has. */
function tempoOf(onsets: Float32Array): { period: number; confidence: number } {
  const minLag = Math.floor((60 / MAX_BPM) * framesPerSecond);
  const maxLag = Math.ceil((60 / MIN_BPM) * framesPerSecond);
  const centered = onsets.map((value) => value - 0.1);
  const correlation = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < centered.length; i++) sum += centered[i]! * centered[i + lag]!;
    correlation[lag] = sum / Math.max(1, centered.length - lag);
  }
  let best = minLag;
  let bestScore = -Infinity;
  let total = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * framesPerSecond) / lag;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / PRIOR_BPM) / 0.55) ** 2);
    const score = correlation[lag]! * (0.5 + 0.5 * prior);
    total += Math.max(0, correlation[lag]!);
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  const left = correlation[best - 1]!;
  const right = correlation[best + 1]!;
  const middle = correlation[best]!;
  const denominator = left - 2 * middle + right;
  const shift = denominator < 0 ? (0.5 * (left - right)) / denominator : 0;
  const mean = total / Math.max(1, maxLag - minLag + 1);
  return { period: best + Math.max(-0.5, Math.min(0.5, shift)), confidence: Math.max(0, Math.min(1, mean > 0 ? (middle / mean - 1) / 4 : 0)) };
}

/** The tempo, the beat positions and the downbeat of a mono track at `ANALYSIS_RATE`. */
export function analyzeBeats(samples: Float32Array): BeatGrid | undefined {
  const { flux, low, rms } = onsetEnvelope(samples);
  if (flux.length < framesPerSecond * 6) return undefined;
  const { period, confidence } = tempoOf(normalized(flux));
  const bass = normalized(low);
  const full = normalized(flux);
  const onsets = full.map((value, i) => 0.35 * value + 0.65 * bass[i]!);
  const beatFrames = period;
  let bestPhase = 0;
  let bestSum = -Infinity;
  for (let phase = 0; phase < beatFrames; phase += 0.5) {
    let sum = 0;
    for (let at = phase; at < onsets.length - 1; at += beatFrames) sum += onsets[Math.round(at)]!;
    if (sum > bestSum) {
      bestSum = sum;
      bestPhase = phase;
    }
  }
  const beatCount = Math.floor((onsets.length - bestPhase) / beatFrames);
  const strengths = Array.from({ length: beatCount }, (_, index) => onsets[Math.round(bestPhase + index * beatFrames)]!);
  let downbeat = 0;
  let strongest = -Infinity;
  for (let offset = 0; offset < 4; offset++) {
    let sum = 0;
    for (let beat = offset; beat < beatCount; beat += 4) sum += strengths[beat]!;
    if (sum > strongest) {
      strongest = sum;
      downbeat = offset;
    }
  }
  const barFrames = beatFrames * 4;
  const first = bestPhase + downbeat * beatFrames;
  const bars = Math.floor((onsets.length - first) / barFrames);
  const level = Array.from({ length: bars }, (_, bar) => {
    let sum = 0;
    const from = Math.round(first + bar * barFrames);
    const to = Math.min(rms.length, Math.round(first + (bar + 1) * barFrames));
    for (let i = from; i < to; i++) sum += rms[i]!;
    return sum / Math.max(1, to - from);
  });
  const peak = Math.max(1e-9, ...level);
  return {
    bpm: (60 * framesPerSecond) / beatFrames,
    beatMs: (1000 * beatFrames) / framesPerSecond,
    downbeatMs: (1000 * (first + ONSET_LAG_FRAMES)) / framesPerSecond,
    barEnergy: level.map((value) => value / peak),
    confidence,
  };
}

/** The bar to start from so a piece of `durationMs` plays the loudest stretch of the track, never an intro that is still building. */
export function bestStart(grid: BeatGrid, durationMs: number, trackMs: number): { startMs: number; bar: number } {
  const barMs = grid.beatMs * 4;
  const needed = Math.ceil(durationMs / barMs);
  let best = { bar: 0, score: -Infinity };
  for (let bar = 0; bar + needed <= grid.barEnergy.length; bar++) {
    const startMs = grid.downbeatMs + bar * barMs;
    if (startMs + durationMs + 600 > trackMs) break;
    let sum = 0;
    for (let i = 0; i < needed; i++) sum += grid.barEnergy[bar + i]!;
    const mean = sum / needed;
    const early = bar < 2 ? 0.12 : 0;
    const score = mean - early - Math.abs(grid.barEnergy[bar]! - mean) * 0.2;
    if (score > best.score) best = { bar, score };
  }
  return { bar: best.bar, startMs: grid.downbeatMs + best.bar * barMs };
}
