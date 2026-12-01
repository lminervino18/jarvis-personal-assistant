import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { TranscribedWords } from "../voice/openai-stt.js";
import { analyzeMusic, detectSpeech, noiseFloorDb, refineWords, wordPitches, type Span, type TimedWord } from "./audio.js";
import type { Asset, FacePoint } from "./material.js";
import { detectFaces, detectMotion, lowQuality, pcm, probe, speechCopy, type FaceSample, type MotionSample, type Run } from "./media.js";

/** Longer recordings are not transcribed: a match or a party is mostly noise. */
const MAX_TRANSCRIBED_SECONDS = 20 * 60;
const ACCENT_PROMPT = "Transcripción en español rioplatense, con voseo: vos, tenés, mirá, che, re, posta.";

export interface WordTranscriber {
  transcribeWords(file: { data: Uint8Array; mediaType: string; fileName: string }, prompt?: string, signal?: AbortSignal): Promise<TranscribedWords>;
}

export interface AnalyzeDeps {
  run: Run;
  transcriber?: WordTranscriber;
  /** A private folder for temporary files. */
  scratch: string;
}

function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

const overlaps = (word: TimedWord, speech: readonly Span[]) => speech.some(([from, to]) => word.end > from - 0.25 && word.start < to + 0.25);

/** Words squeezed into a few hundredths of a second each, three or more in a row: the recognizer inventing over noise. */
function squeezed(words: readonly TimedWord[], index: number): boolean {
  const short = (at: number) => {
    const word = words[at];
    return word !== undefined && word.end - word.start < 0.06;
  };
  return short(index) && ((short(index - 1) && short(index - 2)) || (short(index - 1) && short(index + 1)) || (short(index + 1) && short(index + 2)));
}

/**
 * Keeps the words said over detected speech; text the recognizer writes over noise or music,
 * like «Gracias por ver el video», is dropped and noted.
 */
export function trustedWords(transcribed: TranscribedWords, speech: readonly Span[]): { words: TimedWord[]; dropped: string[] } {
  const doubtful = transcribed.segments.filter((segment) => (segment.noSpeech > 0.6 && segment.logprob < -0.8) || segment.logprob < -1.2);
  const dropped: string[] = [];
  const words = transcribed.words.filter((word, index) => {
    const invented = !overlaps(word, speech) || squeezed(transcribed.words, index) || doubtful.some((segment) => word.start >= segment.start - 0.05 && word.end <= segment.end + 0.05);
    if (invented) dropped.push(word.text);
    return !invented;
  });
  return { words, dropped };
}

/**
 * The loudest moments, at least `apart` seconds from each other, measured over windows of `window`
 * seconds; only moments clearly above the usual level count.
 */
export function loudMoments(samples: Float32Array, rate: number, count: number, window = 1, apart = 20): number[] {
  const size = Math.max(1, Math.round(rate * window));
  const levels: { at: number; level: number }[] = [];
  for (let start = 0; start + size <= samples.length; start += size) {
    let sum = 0;
    for (let index = start; index < start + size; index += 1) sum += (samples[index] ?? 0) ** 2;
    levels.push({ at: Math.round((start / rate) * 100) / 100, level: 10 * Math.log10(sum / size + 1e-12) });
  }
  const usual = [...levels].sort((a, b) => a.level - b.level)[Math.floor(levels.length / 2)]?.level ?? -120;
  const picked: number[] = [];
  for (const candidate of levels.sort((a, b) => b.level - a.level)) {
    if (candidate.level < usual + 6) break;
    if (picked.every((at) => Math.abs(at - candidate.at) >= apart)) picked.push(candidate.at);
    if (picked.length >= count) break;
  }
  return picked.sort((a, b) => a - b);
}

function vocalSpans(words: readonly TimedWord[]): Span[] {
  const spans: Span[] = [];
  for (const word of words) {
    const last = spans.at(-1);
    if (last && word.start - last[1] < 1.5) last[1] = word.end;
    else spans.push([word.start, word.end]);
  }
  return spans;
}

/** What one file of the material is and what it says: kind, size, speech, words and music. */
export async function analyzeAsset(deps: AnalyzeDeps, input: { id: string; name: string; file: string; sha256: string }): Promise<Asset> {
  const probed = await probe(deps.run, input.file);
  if (!probed) throw new Error(`«${input.name}» no es un video, un audio ni una foto que pueda leer.`);
  const flags: string[] = [];
  const quality = lowQuality(probed);
  if (probed.variableFps) flags.push("cuadros por segundo variables (se pasa a fijo)");
  if (probed.hdr) flags.push("HDR (se pasa a SDR)");
  const asset: Asset = {
    id: input.id,
    kind: probed.kind,
    name: input.name,
    file: input.file,
    sha256: input.sha256,
    duration: probed.kind === "image" ? 3600 : probed.duration,
    width: probed.width,
    height: probed.height,
    rotation: probed.rotation,
    ...(probed.fps ? { fps: probed.fps } : {}),
    variableFps: probed.variableFps,
    ...(probed.codec ? { codec: probed.codec } : {}),
    hdr: probed.hdr,
    hasAudio: probed.hasAudio,
    ...(probed.bitrate ? { bitrate: probed.bitrate } : {}),
    ...(quality ? { lowQuality: quality } : {}),
    words: [],
    speech: [],
    faces: [],
    flags,
  };
  if (!probed.hasAudio || probed.kind === "image") return asset;

  const band = await pcm(deps.run, input.file, deps.scratch, { rate: 16_000, channels: 1, filters: "highpass=f=250,lowpass=f=7900" });
  asset.speech = detectSpeech(band, 16_000);
  asset.noiseFloorDb = Math.round(noiseFloorDb(band, 16_000));
  if (probed.kind === "video" && probed.duration <= MAX_TRANSCRIBED_SECONDS) asset.peaks = loudMoments(band, 16_000, 3, 0.25, 2);

  if (deps.transcriber && probed.duration <= MAX_TRANSCRIBED_SECONDS && (asset.speech.length || probed.kind === "audio")) {
    const copy = join(deps.scratch, `${input.id}-speech.ogg`);
    try {
      await speechCopy(deps.run, input.file, copy);
      const transcribed = await deps.transcriber.transcribeWords({ data: readFileSync(copy), mediaType: "audio/ogg", fileName: `${input.id}.ogg` }, ACCENT_PROMPT);
      const { words, dropped } = trustedWords(transcribed, asset.speech);
      asset.words = probed.kind === "audio" ? words : refineWords(words, asset.speech);
      if (probed.kind === "video" && asset.words.length) {
        const voice = await pcm(deps.run, input.file, deps.scratch, { rate: 8_000, channels: 1, filters: "highpass=f=60,lowpass=f=900" });
        const pitches = wordPitches(voice, 8_000, asset.words);
        asset.words = asset.words.map((word, index) => (pitches[index] ? { ...word, f0: pitches[index] } : word));
      }
      if (dropped.length) flags.push(`descarté ${dropped.length} palabras que la transcripción inventó sobre ruido o música («${dropped.slice(0, 6).join(" ")}»)`);
    } catch (error) {
      flags.push(`no se pudo transcribir: ${error instanceof Error ? error.message.slice(0, 120) : "error"}`);
    } finally {
      rmSync(copy, { force: true });
    }
  } else if (probed.duration > MAX_TRANSCRIBED_SECONDS) {
    const low = await pcm(deps.run, input.file, deps.scratch, { rate: 4_000, channels: 1 });
    asset.peaks = loudMoments(low, 4_000, 12);
    flags.push(`largo, sin transcribir; los momentos con más sonido están en ${asset.peaks.map(clock).join(", ")}`);
  }

  if (probed.kind === "audio") {
    const mono = await pcm(deps.run, input.file, deps.scratch, { rate: 22_050, channels: 1 });
    asset.music = { ...analyzeMusic(mono, 22_050), vocals: vocalSpans(asset.words) };
  }
  return asset;
}

/**
 * The main face of each moment, followed smoothly: the biggest confident face, preferring the one
 * near the previous position, gaps under a second filled, and a 1.5 s moving average so the
 * framing glides instead of shaking.
 */
export function faceTrack(samples: readonly FaceSample[]): FacePoint[] {
  const picked: FacePoint[] = [];
  let previous: FacePoint | undefined;
  for (const sample of samples) {
    const candidates = sample.faces
      .filter((face) => face[4] >= 0.75 && face[2] * face[3] >= 0.002)
      .map(([x, y, w, h, score]) => ({ t: sample.t, x: x + w / 2, y: y + h / 2, w, h, weight: w * h * score }));
    if (!candidates.length) continue;
    const best = candidates.sort((a, b) => {
      const distance = (face: { x: number; y: number }) => (previous ? Math.hypot(face.x - previous.x, face.y - previous.y) : 0);
      return b.weight / (1 + 4 * distance(b)) - a.weight / (1 + 4 * distance(a));
    })[0];
    if (!best) continue;
    previous = { t: best.t, x: best.x, y: best.y, w: best.w, h: best.h };
    picked.push(previous);
  }
  return picked.map((face) => {
    const near = picked.filter((other) => Math.abs(other.t - face.t) <= 0.75);
    const mean = (read: (point: FacePoint) => number) => near.reduce((sum, point) => sum + read(point), 0) / near.length;
    return { t: face.t, x: mean((point) => point.x), y: mean((point) => point.y), w: mean((point) => point.w), h: mean((point) => point.h) };
  });
}

/** Faces for the stretches the plan uses, merged into the asset's track. */
export async function trackFaces(asset: Asset, stretches: readonly Span[], script: string, model: string): Promise<FacePoint[]> {
  const merged: Span[] = [];
  for (const [from, to] of [...stretches].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  const samples: FaceSample[] = [];
  for (const [from, to] of merged) samples.push(...(await detectFaces({ file: asset.file, from: Math.max(0, from - 1), to: Math.min(asset.duration, to + 1), width: asset.width, height: asset.height }, script, model)));
  return faceTrack(samples);
}

/** Where the play is, smoothed over 1.5 s so the camera glides after it; moments with no movement keep the last place. */
export function motionTrack(samples: readonly MotionSample[]): FacePoint[] {
  const moving = samples.filter((sample): sample is MotionSample & { x: number; y: number } => sample.x !== undefined && sample.y !== undefined);
  return moving.map((sample) => {
    const near = moving.filter((other) => Math.abs(other.t - sample.t) <= 0.75);
    const weight = near.reduce((sum, point) => sum + point.amount, 0) || 1;
    const mean = (read: (point: MotionSample & { x: number; y: number }) => number) => near.reduce((sum, point) => sum + read(point) * point.amount, 0) / weight;
    return { t: sample.t, x: mean((point) => point.x), y: mean((point) => point.y), w: 0, h: 0 };
  });
}

/** The movement in the stretches of an asset that action clips use. */
export async function trackMotion(asset: Asset, stretches: readonly Span[], script: string): Promise<FacePoint[]> {
  const samples: MotionSample[] = [];
  for (const [from, to] of stretches) samples.push(...(await detectMotion({ file: asset.file, from: Math.max(0, from - 1), to: Math.min(asset.duration, to + 1), width: asset.width, height: asset.height }, script)));
  return motionTrack(samples.sort((a, b) => a.t - b.t));
}
