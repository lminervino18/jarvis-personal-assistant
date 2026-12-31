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
    const bounds = sliceBounds(wholeWords, counts, samples.length / SAMPLE_RATE * 1000);
    return parts.map((part, index) => {
      const { fromMs, toMs, words } = bounds[index]!;
      const key = createHash("sha256").update(`${basename(whole.file)}:${index}:${fromMs}:${toMs}`).digest("hex").slice(0, 32);
      const file = `${key}.wav`;
      const path = join(this.cacheDir, file);
      const piece = samples.slice(Math.round((fromMs / 1000) * SAMPLE_RATE), Math.round((toMs / 1000) * SAMPLE_RATE));
      writeFileSync(path, encodeWav(toBytes(piece), SAMPLE_RATE), { mode: 0o600 });
      return { file, path, durationMs: Math.round((piece.length / SAMPLE_RATE) * 1000), words: words.map((word) => ({ ...word, startMs: word.startMs - fromMs, endMs: word.endMs - fromMs })), characters: part.said.length, cached: whole.cached, takeStartMs: fromMs };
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

/** Where each stretch of a take starts and ends: around its own words, never past the middle of the silence next to another. */
export function sliceBounds(words: readonly TimedWord[], counts: readonly number[], totalMs: number): Slice[] {
  const result: Slice[] = [];
  let at = 0;
  for (const count of counts) {
    const own = words.slice(at, at + count);
    const before = words[at - 1];
    const after = words[at + count];
    at += count;
    const first = own[0]!;
    const last = own[own.length - 1]!;
    const fromMs = Math.max(0, before ? Math.max((before.endMs + first.startMs) / 2, first.startMs - LEAD_MS) : first.startMs - LEAD_MS);
    const toMs = Math.min(totalMs, after ? Math.min((last.endMs + after.startMs) / 2, last.endMs + TAIL_MS) : last.endMs + TAIL_MS);
    result.push({ fromMs: Math.round(fromMs), toMs: Math.round(toMs), words: own });
  }
  return result;
}
