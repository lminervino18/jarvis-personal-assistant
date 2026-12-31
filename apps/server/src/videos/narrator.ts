import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { wordsFromCharacters, type TimedWord } from "@jarvis/video/timeline";
import { DEFAULT_ROBOTIC_INTENSITY } from "../voice/engine-tts.js";
import { elevenLabsFailure } from "../voice/elevenlabs-tts.js";
import { decodeWav, encodeWav, toBytes, toSamples } from "../voice/pcm.js";
import { RoboticEffect } from "../voice/robotic-effect.js";
import { sanitizeForSpeech } from "../voice/sanitizer.js";
import { shownWords, speechText, type PronunciationRule, type SpokenLine } from "./speech-line.js";

const SAMPLE_RATE = 24000;
const SEED = 1234;

export interface NarratorSettings {
  apiKey: string;
  voiceId: string;
  model: string;
  languageCode: string;
  effectIntensity: number;
  /** How the voice acts; the models take different values, so each caller picks the ones its model understands. */
  voiceSettings?: VoiceSettings;
  /** Words this voice has to say differently from how they are written. */
  pronunciations?: readonly PronunciationRule[];
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface VoiceSettings {
  stability?: number;
  similarity_boost?: number;
  style?: number;
  speed?: number;
  use_speaker_boost?: boolean;
}

/** The settings that make a narrator sound like a person telling something: lively, not read out. v3 only takes 0, 0.5 or 1 as stability, and v4 has no style or speed. */
export function expressiveSettings(model: string, stability = 0.5): VoiceSettings {
  if (/v4/.test(model)) return { stability, similarity_boost: 0.75 };
  if (/v3/.test(model)) return { stability: 0.5, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true };
  return { stability: 0.38, similarity_boost: 0.8, style: 0.45, speed: 1.04, use_speaker_boost: true };
}

/** One narrated stretch, stored as a WAV with the real time of every word. */
export interface Narration {
  /** File name inside the cache directory. */
  file: string;
  path: string;
  durationMs: number;
  words: TimedWord[];
  characters: number;
  cached: boolean;
  /** For a stretch cut from a longer take: where it starts inside that take. */
  takeStartMs?: number;
}

/** JARVIS's ElevenLabs voice from the environment (same voice, model and effect as calls), or nothing when it is not configured. */
export function narratorFromEnv(env: NodeJS.ProcessEnv, cacheDir: string, model?: string): Narrator | undefined {
  if (!env.ELEVENLABS_API_KEY || !env.ELEVENLABS_VOICE_ID) return undefined;
  const intensity = Number(env.VOICE_ROBOTIC_INTENSITY ?? DEFAULT_ROBOTIC_INTENSITY);
  return new Narrator(
    {
      apiKey: env.ELEVENLABS_API_KEY,
      voiceId: env.ELEVENLABS_VOICE_ID,
      model: model || env.ELEVENLABS_MODEL || "eleven_flash_v2_5",
      languageCode: env.VOICE_LANGUAGE || "es",
      effectIntensity: Number.isFinite(intensity) ? Math.min(Math.max(intensity, 0), 1) : DEFAULT_ROBOTIC_INTENSITY,
    },
    cacheDir,
  );
}

/** Only Flash, Turbo, v3 and v4 take a language code; Multilingual v2 detects it and refuses the field. */
function acceptsLanguageCode(model: string): boolean {
  return /flash|turbo|v3|v4/.test(model);
}

interface Alignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}

interface TimestampsResponse {
  audio_base64?: string;
  alignment?: Alignment | null;
}

/**
 * JARVIS's own voice for videos: the ElevenLabs voice of the calls through the with-timestamps
 * endpoint, with the same robotic touch. Audio is cached by text, voice, model and settings, so
 * a change of pictures or colors never pays for the narration again.
 */
export class Narrator {
  constructor(
    private readonly settings: NarratorSettings,
    private readonly cacheDir: string,
  ) {}

  get voiceId(): string {
    return this.settings.voiceId;
  }

  async narrate(text: string, signal?: AbortSignal): Promise<Narration> {
    const speech = sanitizeForSpeech(text);
    if (!speech) throw new Error("nothing to narrate");
    return this.take(speech, signal);
  }

  /**
   * Narrates several stretches in one take, so the tone, the speed and the breathing run through the
   * whole piece, and cuts the take back into one stretch per text at the silences between them.
   * Each stretch comes tight: it starts just before its first word and ends just after its last.
   */
  async narrateScript(lines: readonly SpokenLine[], options: { take?: number; signal?: AbortSignal } = {}): Promise<Narration[]> {
    const parts = lines.map((line) => speechText(line, this.settings.pronunciations ?? [], this.settings.model));
    if (parts.some((part) => part.shown.length === 0)) throw new Error("nothing to narrate");
    const whole = await this.take(parts.map((part) => part.said).join(" "), options.signal, SEED + (options.take ?? 0));
    const wholeWords = shownWords(whole.words, parts);
    const counts = parts.map((part) => part.shown.length);
    const samples = toSamples(readWavBytes(whole.path));
    const bounds = sliceBounds(wholeWords, counts, (samples.length / SAMPLE_RATE) * 1000, quietSpans(samples, SAMPLE_RATE));
    return parts.map((part, index) => {
      const { fromMs, toMs } = bounds[index]!;
      const key = createHash("sha256").update(`${basename(whole.file)}:${index}:${fromMs}:${toMs}:soft`).digest("hex").slice(0, 32);
      const file = `${key}.wav`;
      const path = join(this.cacheDir, file);
      const piece = softened(samples.slice(Math.round((fromMs / 1000) * SAMPLE_RATE), Math.round((toMs / 1000) * SAMPLE_RATE)));
      writeFileSync(path, encodeWav(toBytes(piece), SAMPLE_RATE), { mode: 0o600 });
      return { file, path, durationMs: Math.round((piece.length / SAMPLE_RATE) * 1000), words: ownWords(bounds[index]!), characters: part.said.length, cached: whole.cached, takeStartMs: fromMs };
    });
  }

  private async take(speech: string, signal?: AbortSignal, seed = SEED): Promise<Narration> {
    const key = this.key(speech, seed);
    const file = `${key}.wav`;
    const path = join(this.cacheDir, file);
    const metaPath = join(this.cacheDir, `${key}.json`);
    if (existsSync(path) && existsSync(metaPath)) {
      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { durationMs: number; words: TimedWord[] };
      return { file, path, ...meta, characters: speech.length, cached: true };
    }
    const response = await this.request(speech, signal, seed);
    const alignment = response.alignment;
    if (!response.audio_base64 || !alignment?.characters.length) throw new Error("elevenlabs returned no audio or alignment");
    const samples = new RoboticEffect(SAMPLE_RATE, this.settings.effectIntensity).process(toSamples(Buffer.from(response.audio_base64, "base64")));
    const durationMs = Math.round((samples.length / SAMPLE_RATE) * 1000);
    const words = wordsFromCharacters(alignment.characters, alignment.character_start_times_seconds, alignment.character_end_times_seconds);
    mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
    writeFileSync(path, encodeWav(toBytes(samples), SAMPLE_RATE), { mode: 0o600 });
    writeFileSync(metaPath, JSON.stringify({ durationMs, words }), { mode: 0o600 });
    return { file, path, durationMs, words, characters: speech.length, cached: false };
  }

  private key(speech: string, seed: number): string {
    const { voiceId, model, languageCode, effectIntensity, voiceSettings } = this.settings;
    return createHash("sha256").update(JSON.stringify({ speech, voiceId, model, languageCode, effectIntensity, voiceSettings, seed, rate: SAMPLE_RATE })).digest("hex").slice(0, 32);
  }

  private async request(text: string, signal: AbortSignal | undefined, seed: number): Promise<TimestampsResponse> {
    const { apiKey, voiceId, model, languageCode, voiceSettings, baseUrl = "https://api.elevenlabs.io", timeoutMs = 60_000 } = this.settings;
    const url = `${baseUrl}/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps?output_format=pcm_${SAMPLE_RATE}`;
    const signals = [AbortSignal.timeout(timeoutMs), ...(signal ? [signal] : [])];
    const response = await (this.settings.fetch ?? fetch)(url, {
      method: "POST",
      headers: { "xi-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({ text, model_id: model, ...(acceptsLanguageCode(model) ? { language_code: languageCode } : {}), ...(voiceSettings ? { voice_settings: voiceSettings } : {}), seed }),
      signal: AbortSignal.any(signals),
    });
    if (!response.ok) throw await elevenLabsFailure(response, "elevenlabs with-timestamps failed");
    return (await response.json()) as TimestampsResponse;
  }
}

function readWavBytes(path: string): Uint8Array {
  return decodeWav(new Uint8Array(readFileSync(path))).pcm;
}

const LEAD_MS = 70;
const TAIL_MS = 140;

interface Slice {
  fromMs: number;
  toMs: number;
  words: TimedWord[];
}

/** A stretch of a take where nobody speaks. */
export interface Quiet {
  fromMs: number;
  toMs: number;
}

const QUIET_FRAME_MS = 10;
const QUIET_BELOW_DB = 30;
const MIN_QUIET_MS = 60;

/** The silences that are really in the sound, against how loud this voice speaks. */
export function quietSpans(samples: Int16Array, sampleRate: number): Quiet[] {
  const size = Math.round((sampleRate * QUIET_FRAME_MS) / 1000);
  const levels = Array.from({ length: Math.floor(samples.length / size) }, (_, frame) => {
    let sum = 0;
    for (let i = frame * size; i < (frame + 1) * size; i += 1) sum += samples[i]! ** 2;
    return Math.sqrt(sum / size);
  });
  const loud = levels.toSorted((a, b) => a - b)[Math.floor(levels.length * 0.9)] ?? 0;
  const limit = loud * 10 ** (-QUIET_BELOW_DB / 20);
  const spans: Quiet[] = [];
  let from: number | undefined;
  for (let frame = 0; frame <= levels.length; frame += 1) {
    if (frame < levels.length && levels[frame]! < limit) from ??= frame;
    else if (from !== undefined) {
      if ((frame - from) * QUIET_FRAME_MS >= MIN_QUIET_MS) spans.push({ fromMs: from * QUIET_FRAME_MS, toMs: frame * QUIET_FRAME_MS });
      from = undefined;
    }
  }
  return spans;
}

const MAX_DRIFT_MS = 300;

/** The silence that separates two words: the one at, or closest to, where their reported times say it is. */
function silenceAt(quiet: readonly Quiet[], atMs: number): Quiet | undefined {
  const away = (span: Quiet) => Math.max(span.fromMs - atMs, atMs - span.toMs, 0);
  return quiet.filter((span) => away(span) <= MAX_DRIFT_MS).toSorted((a, b) => away(a) - away(b))[0];
}

/**
 * Where each stretch of a take starts and ends: in the real silence between its words and the next ones, because the reported times
 * drift enough to cut a syllable. Without a silence there, around its own words and never past the middle between two stretches.
 */
export function sliceBounds(words: readonly TimedWord[], counts: readonly number[], totalMs: number, quiet: readonly Quiet[] = []): Slice[] {
  const cuts: { endMs: number; startMs: number }[] = [];
  let at = 0;
  for (const count of counts.slice(0, -1)) {
    at += count;
    const last = words[at - 1]!;
    const next = words[at]!;
    const between = (last.endMs + next.startMs) / 2;
    const silence = silenceAt(quiet, between);
    const middle = silence ? (silence.fromMs + silence.toMs) / 2 : between;
    cuts.push({ endMs: Math.min(middle, (silence?.fromMs ?? last.endMs) + TAIL_MS), startMs: Math.max(middle, (silence?.toMs ?? next.startMs) - LEAD_MS) });
  }
  const opening = quiet[0]?.fromMs === 0 ? quiet[0].toMs : quiet.length > 0 ? 0 : Infinity;
  const ending = quiet.at(-1);
  const heardUntil = ending && ending.toMs >= totalMs - QUIET_FRAME_MS * 2 ? ending.fromMs : quiet.length > 0 ? totalMs : 0;
  const starts = [Math.max(0, Math.min(words[0]!.startMs, opening) - LEAD_MS), ...cuts.map((cut) => cut.startMs)];
  const ends = [...cuts.map((cut) => cut.endMs), Math.min(totalMs, Math.max(words.at(-1)!.endMs, heardUntil) + TAIL_MS)];
  at = 0;
  return counts.map((count, index) => {
    const own = words.slice(at, at + count);
    at += count;
    return { fromMs: Math.round(starts[index]!), toMs: Math.round(ends[index]!), words: own };
  });
}

const MIN_WORD_MS = 20;

/** The words of a stretch in its own time, inside it even when their reported times fall a little out. */
function ownWords({ fromMs, toMs, words }: Slice): TimedWord[] {
  const length = toMs - fromMs;
  return words.map((word) => {
    const startMs = Math.min(Math.max(0, word.startMs - fromMs), length - MIN_WORD_MS);
    return { ...word, startMs, endMs: Math.min(length, Math.max(startMs + MIN_WORD_MS, word.endMs - fromMs)) };
  });
}

const FADE_MS = 5;

/** Softens both ends of a cut so it never clicks. */
function softened(piece: Int16Array): Int16Array {
  const length = Math.min(Math.round((SAMPLE_RATE * FADE_MS) / 1000), piece.length >> 1);
  for (let i = 0; i < length; i += 1) {
    piece[i] = Math.round((piece[i]! * i) / length);
    piece[piece.length - 1 - i] = Math.round((piece[piece.length - 1 - i]! * i) / length);
  }
  return piece;
}
