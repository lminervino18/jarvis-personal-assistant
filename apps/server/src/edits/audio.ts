/** Sample rate of every buffer the mix handles: interleaved stereo float32 in [-1, 1]. */
export const MIX_RATE = 48_000;

export type Span = [number, number];

export interface TimedWord {
  text: string;
  start: number;
  end: number;
  /** Median pitch of the word in Hz, when it is voiced; tells one voice from another. */
  f0?: number;
}

export function fromF32le(bytes: Uint8Array): Float32Array {
  const copy = new Uint8Array(bytes.byteLength - (bytes.byteLength % 4));
  copy.set(bytes.subarray(0, copy.byteLength));
  return new Float32Array(copy.buffer);
}

/** A 32-bit float WAV, the lossless hand-off from the mix to the final encode. */
export function toWav(samples: Float32Array, rate: number, channels: number): Buffer {
  const header = Buffer.alloc(44);
  const bytes = samples.length * 4;
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + bytes, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(3, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * channels * 4, 28);
  header.writeUInt16LE(channels * 4, 32);
  header.writeUInt16LE(32, 34);
  header.write("data", 36);
  header.writeUInt32LE(bytes, 40);
  return Buffer.concat([header, Buffer.from(samples.buffer, samples.byteOffset, bytes)]);
}

export const dbToGain = (db: number) => 10 ** (db / 20);

function frameLevels(samples: Float32Array, frame: number): Float64Array {
  const levels = new Float64Array(Math.floor(samples.length / frame));
  for (let index = 0; index < levels.length; index += 1) {
    let sum = 0;
    for (let at = index * frame; at < (index + 1) * frame; at += 1) sum += (samples[at] ?? 0) ** 2;
    levels[index] = 10 * Math.log10(sum / frame + 1e-12);
  }
  return levels;
}

function percentile(values: ArrayLike<number>, share: number): number {
  const sorted = Float64Array.from(values).sort();
  return sorted.length ? (sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))] ?? -120) : -120;
}

/** Level under which nothing is said, in dBFS: the quietest tenth of the recording. */
export function noiseFloorDb(samples: Float32Array, rate: number): number {
  return percentile(frameLevels(samples, Math.round(rate / 100)), 0.1);
}

/**
 * Speech in mono audio already limited to the voice band (250 Hz to 8 kHz), in seconds. It starts
 * above a high threshold and lasts while above a low one, and gaps under 120 ms are joined, since
 * plosives like «p» or «t» go silent inside a word.
 */
export function detectSpeech(samples: Float32Array, rate: number): Span[] {
  const frame = Math.round(rate / 100);
  const levels = frameLevels(samples, frame);
  const floor = percentile(levels, 0.1);
  const high = Math.max(floor + 12, -50);
  const low = Math.max(floor + 6, -56);
  const spans: Span[] = [];
  let start = -1;
  for (let index = 0; index <= levels.length; index += 1) {
    const level = levels[index] ?? -120;
    if (start < 0 && level >= high) start = index;
    else if (start >= 0 && level < low) {
      spans.push([start / 100, index / 100]);
      start = -1;
    }
  }
  const joined: Span[] = [];
  for (const span of spans) {
    const last = joined.at(-1);
    if (last && span[0] - last[1] < 0.12) last[1] = span[1];
    else joined.push([...span]);
  }
  return joined.filter(([from, to]) => to - from >= 0.08);
}

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

export const sameWord = (a: string, b: string) => plain(a) === plain(b) && plain(a) !== "";

/** How alike two words are as written, from 0 to 1, so «Festejemos» still finds «Fistejemos». */
export function wordSimilarity(a: string, b: string): number {
  const x = plain(a);
  const y = plain(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  let previous = Array.from({ length: y.length + 1 }, (_, index) => index);
  for (let i = 1; i <= x.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= y.length; j += 1) current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, (previous[j - 1] ?? 0) + (x[i - 1] === y[j - 1] ? 0 : 1));
    previous = current;
  }
  return 1 - (previous[y.length] ?? 0) / Math.max(x.length, y.length);
}

/**
 * Median pitch of each word, from mono audio low-passed under 1 kHz: the autocorrelation peak
 * between 70 and 400 Hz of the voiced frames inside the word.
 */
export function wordPitches(samples: Float32Array, rate: number, words: readonly TimedWord[]): (number | undefined)[] {
  const size = Math.round(rate * 0.032);
  const hop = Math.round(rate * 0.016);
  const minLag = Math.floor(rate / 400);
  const maxLag = Math.ceil(rate / 70);
  return words.map((word) => {
    const pitches: number[] = [];
    for (let start = Math.floor(word.start * rate); start + size + maxLag < Math.min(samples.length, word.end * rate); start += hop) {
      let energy = 0;
      for (let index = start; index < start + size; index += 1) energy += (samples[index] ?? 0) ** 2;
      if (energy / size < 1e-6) continue;
      let best = 0;
      let bestLag = 0;
      for (let lag = minLag; lag <= maxLag; lag += 1) {
        let sum = 0;
        let shifted = 0;
        for (let index = start; index < start + size; index += 1) {
          sum += (samples[index] ?? 0) * (samples[index + lag] ?? 0);
          shifted += (samples[index + lag] ?? 0) ** 2;
        }
        const score = sum / Math.sqrt(energy * shifted + 1e-12);
        if (score > best) {
          best = score;
          bestLag = lag;
        }
      }
      if (best > 0.5 && bestLag) pitches.push(rate / bestLag);
    }
    pitches.sort((a, b) => a - b);
    return pitches.length >= 2 ? Math.round(pitches[Math.floor(pitches.length / 2)] ?? 0) : undefined;
  });
}

/**
 * Indexes of the words where another voice starts: phrases split at pauses of 0.3 s, and a phrase
 * whose median pitch differs by a quarter or more from the previous one is someone else speaking.
 */
export function voiceTurns(words: readonly TimedWord[]): Set<number> {
  const phrases: number[][] = [];
  words.forEach((word, index) => {
    const previous = words[index - 1];
    if (!previous || word.start - previous.end >= 0.3) phrases.push([index]);
    else phrases.at(-1)?.push(index);
  });
  const median = (indexes: number[]) => {
    const pitches = indexes.map((index) => words[index]?.f0).filter((value): value is number => value !== undefined).sort((a, b) => a - b);
    return pitches.length ? pitches[Math.floor(pitches.length / 2)] : undefined;
  };
  const turns = new Set<number>();
  for (let index = 1; index < phrases.length; index += 1) {
    const before = median(phrases[index - 1] ?? []);
    const after = median(phrases[index] ?? []);
    if (before && after && Math.abs(Math.log2(after / before)) >= 0.32) turns.add(phrases[index]?.[0] ?? 0);
  }
  return turns;
}

/**
 * Word timings fit to the voice detection. After a real pause the transcriber starts a word early
 * and stretches it, so its start moves to where speech begins, except for nasals, too weak in the
 * voice band. An end never moves before the transcriber's: a final «s» is too weak to detect.
 */
export function refineWords(words: readonly TimedWord[], speech: readonly Span[]): TimedWord[] {
  return words.map((word, index) => {
    const previousEnd = words[index - 1]?.end ?? 0;
    const nextStart = words[index + 1]?.start ?? Infinity;
    let { start, end } = word;
    const onset = speech.find(([from, to]) => to > word.start && from < word.end);
    if (onset && onset[0] > start && onset[0] < word.end && onset[0] - previousEnd >= 0.15 && !/^[mnñ]/.test(plain(word.text))) start = onset[0];
    const tail = speech.find(([from, to]) => from <= word.end && to > word.end);
    if (tail) end = Math.max(end, Math.min(tail[1], word.end + 0.25, nextStart));
    return { text: word.text, start, end };
  });
}

function fft(real: Float64Array, imag: Float64Array): void {
  const size = real.length;
  for (let index = 1, swap = 0; index < size; index += 1) {
    let bit = size >> 1;
    for (; swap & bit; bit >>= 1) swap ^= bit;
    swap ^= bit;
    if (index < swap) {
      [real[index], real[swap]] = [real[swap] ?? 0, real[index] ?? 0];
      [imag[index], imag[swap]] = [imag[swap] ?? 0, imag[index] ?? 0];
    }
  }
  for (let length = 2; length <= size; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    for (let start = 0; start < size; start += length) {
      for (let offset = 0; offset < length / 2; offset += 1) {
        const cos = Math.cos(angle * offset);
        const sin = Math.sin(angle * offset);
        const a = start + offset;
        const b = a + length / 2;
        const re = (real[b] ?? 0) * cos - (imag[b] ?? 0) * sin;
        const im = (real[b] ?? 0) * sin + (imag[b] ?? 0) * cos;
        real[b] = (real[a] ?? 0) - re;
        imag[b] = (imag[a] ?? 0) - im;
        real[a] = (real[a] ?? 0) + re;
        imag[a] = (imag[a] ?? 0) + im;
      }
    }
  }
}

const HOP = 512;
const WINDOW = 1024;

/** Onset strength per hop: spectral flux, and the same flux below 150 Hz where the kick lives. */
function onsets(samples: Float32Array, rate: number): { all: Float64Array; kick: Float64Array } {
  const frames = Math.max(0, Math.floor((samples.length - WINDOW) / HOP));
  const all = new Float64Array(frames);
  const kick = new Float64Array(frames);
  const kickBins = Math.max(2, Math.round((150 * WINDOW) / rate));
  let previous = new Float64Array(WINDOW / 2);
  const real = new Float64Array(WINDOW);
  const imag = new Float64Array(WINDOW);
  for (let frame = 0; frame < frames; frame += 1) {
    for (let index = 0; index < WINDOW; index += 1) {
      real[index] = (samples[frame * HOP + index] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * index) / WINDOW));
      imag[index] = 0;
    }
    fft(real, imag);
    const current = new Float64Array(WINDOW / 2);
    for (let bin = 1; bin < WINDOW / 2; bin += 1) {
      current[bin] = Math.log1p(100 * Math.hypot(real[bin] ?? 0, imag[bin] ?? 0));
      const rise = Math.max(0, (current[bin] ?? 0) - (previous[bin] ?? 0));
      all[frame] = (all[frame] ?? 0) + (bin <= kickBins ? 3 * rise : rise);
      if (bin <= kickBins) kick[frame] = (kick[frame] ?? 0) + rise;
    }
    previous = current;
  }
  const normalize = (values: Float64Array) => {
    const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
    const deviation = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, values.length)) || 1;
    return values.map((value) => Math.max(0, value - mean) / deviation);
  };
  return { all: normalize(all), kick: normalize(kick) };
}

/** The beat period in hops, from the autocorrelation of the smoothed onsets weighted toward 120 BPM. */
function tempoLag(onset: Float64Array, framesPerSecond: number): number {
  const kernel = [0.25, 0.5, 1, 0.5, 0.25];
  const smooth = onset.map((_, index) => kernel.reduce((sum, weight, offset) => sum + weight * (onset[index + offset - 2] ?? 0), 0));
  const scores = new Map<number, number>();
  const minLag = Math.floor((60 * framesPerSecond) / 200);
  const maxLag = Math.ceil((60 * framesPerSecond) / 60);
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let sum = 0;
    for (let index = 0; index + lag < smooth.length; index += 1) sum += (smooth[index] ?? 0) * (smooth[index + lag] ?? 0);
    const bpm = (60 * framesPerSecond) / lag;
    scores.set(lag, (sum / Math.max(1, smooth.length - lag)) * Math.exp(-0.5 * Math.log2(bpm / 120) ** 2));
  }
  let best = minLag;
  for (const [lag, score] of scores) if (score > (scores.get(best) ?? 0)) best = lag;
  const before = scores.get(best - 1) ?? 0;
  const at = scores.get(best) ?? 0;
  const after = scores.get(best + 1) ?? 0;
  const curve = before - 2 * at + after;
  return curve < 0 ? best + (0.5 * (before - after)) / curve : best;
}

/** Beats by dynamic programming over the onset strength, kept close to the period (Ellis, 2007). */
function trackBeats(onset: Float64Array, period: number): number[] {
  const score = Float64Array.from(onset);
  const back = new Int32Array(onset.length).fill(-1);
  for (let frame = 0; frame < onset.length; frame += 1) {
    let best = -Infinity;
    for (let previous = frame - Math.round(2 * period); previous <= frame - Math.round(period / 2); previous += 1) {
      if (previous < 0) continue;
      const value = (score[previous] ?? 0) - 100 * Math.log((frame - previous) / period) ** 2;
      if (value > best) {
        best = value;
        back[frame] = previous;
      }
    }
    if (best > -Infinity) score[frame] = (onset[frame] ?? 0) + best;
  }
  let last = Math.max(0, onset.length - Math.ceil(period));
  for (let frame = last; frame < onset.length; frame += 1) if ((score[frame] ?? 0) > (score[last] ?? 0)) last = frame;
  const beats: number[] = [];
  for (let frame = last; frame >= 0; frame = back[frame] ?? -1) beats.unshift(frame);
  const firstSound = onset.findIndex((value) => value > 0.5);
  return beats.filter((frame) => frame >= firstSound - period / 2);
}

export interface MusicShape {
  bpm: number;
  /** On the kick, in seconds of the track. */
  beats: number[];
  /** Where the energy jumps after a quieter stretch, on a beat. */
  drops: number[];
  sections: { start: number; end: number; label: "baja" | "media" | "alta" }[];
}

/** Tempo, beats measured on the kick, drops and energy sections of mono music. */
export function analyzeMusic(samples: Float32Array, rate: number): MusicShape {
  const framesPerSecond = rate / HOP;
  const { all, kick } = onsets(samples, rate);
  const lag = tempoLag(all, framesPerSecond);
  const beats = trackBeats(all, lag).map((frame) => {
    let best = frame;
    for (let near = frame - 2; near <= frame + 2; near += 1) if ((kick[near] ?? 0) > (kick[best] ?? 0)) best = near;
    return Math.round(((kick[best] ?? 0) > 0.5 ? best : frame) * (HOP / rate) * 1000) / 1000;
  });
  const half = Math.round(rate / 2);
  const energy = frameLevels(samples, half);
  const jumps: { at: number; jump: number }[] = [];
  for (let index = 4; index + 4 <= energy.length; index += 1) {
    const before = energy.slice(index - 4, index).reduce((sum, value) => sum + value, 0) / 4;
    const after = energy.slice(index, index + 4).reduce((sum, value) => sum + value, 0) / 4;
    if (after - before >= 6) jumps.push({ at: index / 2, jump: after - before });
  }
  const drops = jumps
    .filter((candidate) => jumps.every((other) => Math.abs(other.at - candidate.at) > 4 || other.jump <= candidate.jump))
    .sort((a, b) => b.jump - a.jump)
    .slice(0, 3)
    .map((candidate) => beats.reduce((nearest, beat) => (Math.abs(beat - candidate.at) < Math.abs(nearest - candidate.at) ? beat : nearest), candidate.at))
    .sort((a, b) => a - b);
  const blocks = frameLevels(samples, rate * 4);
  const low = percentile(blocks, 0.33);
  const high = percentile(blocks, 0.67);
  const sections: MusicShape["sections"] = [];
  blocks.forEach((level, index) => {
    const label = level >= high ? "alta" : level <= low ? "baja" : "media";
    const last = sections.at(-1);
    if (last?.label === label) last.end = (index + 1) * 4;
    else sections.push({ start: index * 4, end: (index + 1) * 4, label });
  });
  return { bpm: Math.round(((60 * framesPerSecond) / lag) * 10) / 10, beats, drops, sections };
}

/**
 * Gain per sample for music under a voice: `levelDb` in the pauses and `underDb` while someone
 * speaks, with ramps of about a quarter second so it never jumps.
 */
export function duckingGains(seconds: number, speech: readonly Span[], levelDb: number, underDb: number): Float32Array {
  const blocks = Math.ceil(seconds * 100) + 1;
  const target = new Float64Array(blocks).fill(levelDb);
  for (const [from, to] of speech) for (let block = Math.max(0, Math.floor((from - 0.15) * 100)); block < Math.min(blocks, Math.ceil((to + 0.3) * 100)); block += 1) target[block] = underDb;
  const smooth = new Float64Array(blocks);
  const reach = 12;
  for (let block = 0; block < blocks; block += 1) {
    let sum = 0;
    let count = 0;
    for (let near = block - reach; near <= block + reach; near += 1) {
      if (near < 0 || near >= blocks) continue;
      sum += target[near] ?? levelDb;
      count += 1;
    }
    smooth[block] = sum / count;
  }
  const gains = new Float32Array(Math.round(seconds * MIX_RATE));
  for (let index = 0; index < gains.length; index += 1) {
    const position = (index / MIX_RATE) * 100;
    const block = Math.floor(position);
    const fraction = position - block;
    gains[index] = dbToGain((smooth[block] ?? levelDb) * (1 - fraction) + (smooth[block + 1] ?? smooth[block] ?? levelDb) * fraction);
  }
  return gains;
}

/** Level of the speech parts only, in dBFS, so quiet pauses do not skew how loud a clip sounds. */
export function speechLevelDb(stereo: Float32Array, speech: readonly Span[]): number {
  let sum = 0;
  let count = 0;
  for (const [from, to] of speech) {
    for (let index = Math.max(0, Math.floor(from * MIX_RATE) * 2); index < Math.min(stereo.length, Math.ceil(to * MIX_RATE) * 2); index += 1) {
      sum += (stereo[index] ?? 0) ** 2;
      count += 1;
    }
  }
  return count ? 10 * Math.log10(sum / count + 1e-12) : -120;
}

export function rmsDb(stereo: Float32Array): number {
  let sum = 0;
  for (const value of stereo) sum += value ** 2;
  return 10 * Math.log10(sum / Math.max(1, stereo.length) + 1e-12);
}

/** Adds `source` (interleaved stereo) into `target` from second `at`, with a fixed or per-sample gain. */
export function mixInto(target: Float32Array, source: Float32Array, at: number, gain: number | Float32Array = 1): void {
  const offset = Math.round(at * MIX_RATE) * 2;
  for (let index = 0; index < source.length; index += 1) {
    const position = offset + index;
    if (position < 0 || position >= target.length) continue;
    const factor = typeof gain === "number" ? gain : (gain[index >> 1] ?? 0);
    target[position] = (target[position] ?? 0) + (source[index] ?? 0) * factor;
  }
}

/** Short fades at both ends, so a cut between unrelated sounds never clicks. */
export function fadeEdges(stereo: Float32Array, seconds = 0.008, start = true, end = true): void {
  const frames = Math.min(Math.round(seconds * MIX_RATE), stereo.length / 4);
  for (let frame = 0; frame < frames; frame += 1) {
    const gain = frame / frames;
    for (let channel = 0; channel < 2; channel += 1) {
      if (start) stereo[frame * 2 + channel] = (stereo[frame * 2 + channel] ?? 0) * gain;
      if (end) stereo[stereo.length - 2 - frame * 2 + channel] = (stereo[stereo.length - 2 - frame * 2 + channel] ?? 0) * gain;
    }
  }
}

export const SFX_KINDS = ["whoosh", "swoosh-down", "pop", "impact", "riser", "click", "ding"] as const;
export type SfxKind = (typeof SFX_KINDS)[number];

function noise(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return ((state >>> 0) / 4294967296) * 2 - 1;
  };
}

/** A sound effect made by code, as interleaved stereo; `variant` changes it slightly so repeats do not sound identical. */
export function synthesizeSfx(kind: SfxKind, variant = 0): Float32Array {
  const random = noise(7919 * (variant + 1) + kind.length);
  const seconds = { whoosh: 0.45, "swoosh-down": 0.45, pop: 0.09, impact: 0.7, riser: 1.2, click: 0.02, ding: 0.9 }[kind];
  const length = Math.round(seconds * MIX_RATE);
  const out = new Float32Array(length * 2);
  const detune = 1 + ((variant % 5) - 2) * 0.03;
  let low = 0;
  let phase = 0;
  for (let index = 0; index < length; index += 1) {
    const t = index / MIX_RATE;
    const progress = index / length;
    let value: number;
    if (kind === "whoosh" || kind === "swoosh-down" || kind === "riser") {
      const sweep = kind === "swoosh-down" ? 1 - progress : progress;
      const cutoff = (kind === "riser" ? 0.02 + 0.25 * sweep : 0.03 + 0.3 * Math.sin(Math.PI * sweep)) * detune;
      low += cutoff * (random() - low);
      const envelope = kind === "riser" ? progress ** 2 : Math.sin(Math.PI * progress) ** 2;
      value = low * envelope * 2.2;
      if (kind === "riser") {
        phase += (2 * Math.PI * (200 + 900 * progress ** 2) * detune) / MIX_RATE;
        value += 0.25 * Math.sin(phase) * envelope;
      }
    } else if (kind === "pop") {
      phase += (2 * Math.PI * (700 - 400 * progress) * detune) / MIX_RATE;
      value = Math.sin(phase) * (1 - progress) ** 2 * 0.8;
    } else if (kind === "impact") {
      phase += (2 * Math.PI * (70 - 30 * progress) * detune) / MIX_RATE;
      value = Math.sin(phase) * Math.exp(-5 * t) * 0.9 + (t < 0.03 ? random() * (1 - t / 0.03) * 0.5 : 0);
    } else if (kind === "click") {
      value = random() * (1 - progress) * 0.7;
    } else {
      const tone = 1320 * detune;
      value = (Math.sin(2 * Math.PI * tone * t) + 0.4 * Math.sin(2 * Math.PI * tone * 2.01 * t)) * Math.exp(-4.5 * t) * 0.35;
    }
    out[index * 2] = value;
    out[index * 2 + 1] = value;
  }
  const peak = out.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  return peak > 0.9 ? out.map((value) => (value * 0.9) / peak) : out;
}
