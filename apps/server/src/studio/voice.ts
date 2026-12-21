import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { StudioVoice } from "@jarvis/contracts";
import { DEFAULT_ROBOTIC_INTENSITY } from "../voice/engine-tts.js";
import { decodeWav, toSamples } from "../voice/pcm.js";
import { sanitizeForSpeech } from "../voice/sanitizer.js";
import { Narrator } from "../videos/narrator.js";

export interface SpokenWord {
  text: string;
  fromMs: number;
  toMs: number;
}

/** One narrated stretch stored as a mono WAV, with the time of every word. */
export interface StudioNarration {
  path: string;
  durationMs: number;
  words: SpokenWord[];
  characters: number;
  cached: boolean;
  /** Where the word times come from: measured by the voice service or estimated from the audio. */
  alignment: "provider" | "estimated";
  engine: string;
}

export interface VoiceEngine {
  id: string;
  narrate(text: string, signal?: AbortSignal): Promise<StudioNarration>;
}

const FRAME_MS = 10;

/**
 * Places the words of a text over a recording that has no word times: the stretches where there is
 * sound are found from the energy, and each word gets a share of them proportional to its length.
 */
export function estimateWords(samples: Int16Array, sampleRate: number, text: string): SpokenWord[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const frame = Math.max(1, Math.round((sampleRate * FRAME_MS) / 1000));
  const frames = Math.floor(samples.length / frame);
  const rms = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    let sum = 0;
    for (let j = 0; j < frame; j++) {
      const v = samples[i * frame + j]! / 32768;
      sum += v * v;
    }
    rms[i] = Math.sqrt(sum / frame);
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const threshold = Math.max(loud * 0.07, 0.002);
  const active = Array.from(rms, (value) => value > threshold);
  const bridge = 12;
  let gap = 0;
  let last = -1;
  for (let i = 0; i < frames; i++) {
    if (active[i]) {
      if (last >= 0 && gap > 0 && gap <= bridge) for (let k = last + 1; k < i; k++) active[k] = true;
      last = i;
      gap = 0;
    } else gap++;
  }
  const spans: { start: number; end: number }[] = [];
  for (let i = 0; i < frames; i++) {
    if (!active[i]) continue;
    const start = i;
    while (i < frames && active[i]) i++;
    spans.push({ start, end: i });
  }
  if (spans.length === 0) return tokens.map((word, index) => ({ text: word, fromMs: index * 250, toMs: index * 250 + 240 }));
  const total = spans.reduce((sum, span) => sum + (span.end - span.start), 0);
  const weights = tokens.map((word) => Math.max(1, word.replace(/[^\p{L}\p{N}]/gu, "").length));
  const weightTotal = weights.reduce((a, b) => a + b, 0);
  const toFrame = (activeFrame: number, start: boolean): number => {
    let rest = activeFrame;
    for (const span of spans) {
      const length = span.end - span.start;
      if (start ? rest < length : rest <= length) return span.start + rest;
      rest -= length;
    }
    return spans[spans.length - 1]!.end;
  };
  let acc = 0;
  return tokens.map((word, index) => {
    const from = toFrame((acc / weightTotal) * total, true);
    acc += weights[index]!;
    const to = toFrame((acc / weightTotal) * total, false);
    return { text: word, fromMs: from * FRAME_MS, toMs: Math.max(to, from + 1) * FRAME_MS };
  });
}

function cacheKey(parts: unknown): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

/** ElevenLabs through the Narrator: exact word times, cached by text and voice. */
export class ElevenVoice implements VoiceEngine {
  readonly id: string;

  constructor(
    private readonly narrator: Narrator,
    kind: "natural" | "jarvis",
  ) {
    this.id = `elevenlabs-${kind}`;
  }

  async narrate(text: string, signal?: AbortSignal): Promise<StudioNarration> {
    const narration = await this.narrator.narrate(text, signal);
    return {
      path: narration.path,
      durationMs: narration.durationMs,
      words: narration.words.map((word) => ({ text: word.text, fromMs: word.startMs, toMs: word.endMs })),
      characters: narration.characters,
      cached: narration.cached,
      alignment: "provider",
      engine: this.id,
    };
  }
}

export interface PiperVoiceOptions {
  baseUrl: string;
  cacheDir: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

/** The free Mexican Spanish voice of the Piper service; word times are estimated from the audio. */
export class PiperVoice implements VoiceEngine {
  readonly id = "piper";

  constructor(private readonly options: PiperVoiceOptions) {}

  async narrate(text: string, signal?: AbortSignal): Promise<StudioNarration> {
    const speech = sanitizeForSpeech(text);
    if (!speech) throw new Error("nothing to narrate");
    const key = cacheKey({ speech, engine: this.id, version: 2 });
    const path = join(this.options.cacheDir, `${key}.wav`);
    const metaPath = join(this.options.cacheDir, `${key}.json`);
    if (existsSync(path) && existsSync(metaPath)) {
      const meta = JSON.parse(readFileSync(metaPath, "utf8")) as { durationMs: number; words: SpokenWord[] };
      return { path, ...meta, characters: speech.length, cached: true, alignment: "estimated", engine: this.id };
    }
    const signals = [AbortSignal.timeout(this.options.timeoutMs ?? 60_000), ...(signal ? [signal] : [])];
    const response = await (this.options.fetch ?? fetch)(`${this.options.baseUrl}/synthesize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: speech }),
      signal: AbortSignal.any(signals),
    });
    if (!response.ok) throw new Error(`piper synthesis failed with status ${response.status}`);
    const data = new Uint8Array(await response.arrayBuffer());
    const wav = decodeWav(data);
    const samples = toSamples(wav.pcm);
    const durationMs = Math.round((samples.length / wav.sampleRate) * 1000);
    const words = estimateWords(samples, wav.sampleRate, speech);
    mkdirSync(this.options.cacheDir, { recursive: true, mode: 0o700 });
    writeFileSync(path, data, { mode: 0o600 });
    writeFileSync(metaPath, JSON.stringify({ durationMs, words }), { mode: 0o600 });
    return { path, durationMs, words, characters: speech.length, cached: false, alignment: "estimated", engine: this.id };
  }
}

export interface VoiceSettings {
  elevenLabs?: { apiKey: string; voiceId: string; model: string; languageCode: string; roboticIntensity: number };
  piperUrl?: string;
}

export function voiceSettingsFromEnv(env: NodeJS.ProcessEnv): VoiceSettings {
  const intensity = Number(env.VOICE_ROBOTIC_INTENSITY ?? DEFAULT_ROBOTIC_INTENSITY);
  const voiceId = env.STUDIO_VOICE_ID || env.ELEVENLABS_VOICE_ID;
  return {
    ...(env.ELEVENLABS_API_KEY && voiceId
      ? { elevenLabs: { apiKey: env.ELEVENLABS_API_KEY, voiceId, model: env.ELEVENLABS_MODEL || "eleven_flash_v2_5", languageCode: env.VOICE_LANGUAGE || "es", roboticIntensity: Number.isFinite(intensity) ? Math.min(Math.max(intensity, 0), 1) : DEFAULT_ROBOTIC_INTENSITY } }
      : {}),
    ...(env.PIPER_URL ? { piperUrl: env.PIPER_URL } : {}),
  };
}

export interface ChosenVoice {
  engine: VoiceEngine;
  /** Why the chosen voice is not the one requested, for the card. */
  note?: string;
}

/** The engines this server can speak with; ElevenLabs first, Piper as the free fallback. */
export class StudioVoices {
  constructor(
    private readonly settings: VoiceSettings,
    private readonly cacheDir: string,
  ) {}

  available(): string[] {
    return [...(this.settings.elevenLabs ? ["natural", "jarvis"] : []), ...(this.settings.piperUrl ? ["piper"] : [])];
  }

  choose(voice: StudioVoice): ChosenVoice | undefined {
    if (voice === "none") return undefined;
    const eleven = (kind: "natural" | "jarvis"): VoiceEngine | undefined => {
      const settings = this.settings.elevenLabs;
      if (!settings) return undefined;
      return new ElevenVoice(
        new Narrator({ apiKey: settings.apiKey, voiceId: settings.voiceId, model: settings.model, languageCode: settings.languageCode, effectIntensity: kind === "jarvis" ? settings.roboticIntensity : 0 }, join(this.cacheDir, kind)),
        kind,
      );
    };
    const piper = (): VoiceEngine | undefined => (this.settings.piperUrl ? new PiperVoice({ baseUrl: this.settings.piperUrl, cacheDir: join(this.cacheDir, "piper") }) : undefined);
    const wanted = voice === "piper" ? piper() : eleven(voice);
    if (wanted) return { engine: wanted };
    const fallback = piper() ?? eleven("natural");
    if (!fallback) return undefined;
    return { engine: fallback, note: `La voz «${voice}» no está disponible en este servidor: se usó ${fallback.id === "piper" ? "Piper (voz mexicana gratuita)" : "la voz natural"}.` };
  }

  /** Piper, for when ElevenLabs runs out of credits in the middle of a video. */
  fallback(): VoiceEngine | undefined {
    return this.settings.piperUrl ? new PiperVoice({ baseUrl: this.settings.piperUrl, cacheDir: join(this.cacheDir, "piper") }) : undefined;
  }
}
