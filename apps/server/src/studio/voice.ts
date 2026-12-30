import { join } from "node:path";
import type { StudioVoice } from "@jarvis/contracts";
import { DEFAULT_ROBOTIC_INTENSITY } from "../voice/engine-tts.js";
import { SpeechUnavailableError } from "../voice/types.js";
import { Narrator, expressiveSettings, type Narration } from "../videos/narrator.js";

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
  engine: string;
  /** For a stretch cut from one take of the whole script: where it starts inside that take. */
  takeStartMs?: number;
}

export interface VoiceEngine {
  id: string;
  narrate(text: string, signal?: AbortSignal): Promise<StudioNarration>;
  /** Records all the texts of a video in one take and hands back one stretch per text, so the whole piece sounds like one person telling it. */
  narrateScript(texts: readonly string[], signal?: AbortSignal): Promise<StudioNarration[]>;
}

const FALLBACK_MODEL = "eleven_v3";

function studioNarration(narration: Narration, engine: string): StudioNarration {
  return {
    path: narration.path,
    durationMs: narration.durationMs,
    words: narration.words.map((word) => ({ text: word.text, fromMs: word.startMs, toMs: word.endMs })),
    characters: narration.characters,
    cached: narration.cached,
    engine,
    ...(narration.takeStartMs !== undefined ? { takeStartMs: narration.takeStartMs } : {}),
  };
}

/** ElevenLabs through the Narrator: exact word times, cached by text and voice. The first narrator is the one to prefer; the next ones take over when it fails for a reason other than credits or the key. */
export class ElevenVoice implements VoiceEngine {
  readonly id: string;

  constructor(
    private readonly narrators: Narrator[],
    kind: "natural" | "jarvis",
  ) {
    this.id = `elevenlabs-${kind}`;
  }

  async narrate(text: string, signal?: AbortSignal): Promise<StudioNarration> {
    return studioNarration(await this.first((narrator) => narrator.narrate(text, signal)), this.id);
  }

  async narrateScript(texts: readonly string[], signal?: AbortSignal): Promise<StudioNarration[]> {
    const takes = await this.first((narrator) => narrator.narrateScript(texts, signal));
    return takes.map((take) => studioNarration(take, this.id));
  }

  private async first<T>(run: (narrator: Narrator) => Promise<T>): Promise<T> {
    let failure: unknown;
    for (const narrator of this.narrators) {
      try {
        return await run(narrator);
      } catch (error) {
        if (error instanceof SpeechUnavailableError || (error instanceof Error && error.name === "AbortError")) throw error;
        failure = error;
      }
    }
    throw failure;
  }
}

export interface VoiceSettings {
  elevenLabs?: { apiKey: string; voiceId: string | undefined; model: string; fallbackModel?: string; languageCode: string; roboticIntensity: number };
}

export function voiceSettingsFromEnv(env: NodeJS.ProcessEnv): VoiceSettings {
  const intensity = Number(env.VOICE_ROBOTIC_INTENSITY ?? DEFAULT_ROBOTIC_INTENSITY);
  const voiceId = env.STUDIO_VOICE_ID || env.ELEVENLABS_VOICE_ID;
  return {
    ...(env.ELEVENLABS_API_KEY
      ? { elevenLabs: { apiKey: env.ELEVENLABS_API_KEY, voiceId, model: env.STUDIO_VOICE_MODEL || "eleven_multilingual_v2", fallbackModel: FALLBACK_MODEL, languageCode: env.VOICE_LANGUAGE || "es", roboticIntensity: Number.isFinite(intensity) ? Math.min(Math.max(intensity, 0), 1) : DEFAULT_ROBOTIC_INTENSITY } }
      : {}),
  };
}

/** The voices this server can narrate with: ElevenLabs, plain or with JARVIS's effect. */
export class StudioVoices {
  constructor(
    private readonly settings: VoiceSettings,
    private readonly cacheDir: string,
  ) {}

  choose(voice: StudioVoice, voiceId?: string): VoiceEngine | undefined {
    const settings = this.settings.elevenLabs;
    const id = voiceId ?? settings?.voiceId;
    if (voice === "none" || !settings || !id) return undefined;
    const narrator = (model: string) => new Narrator({ apiKey: settings.apiKey, voiceId: id, model, languageCode: settings.languageCode, effectIntensity: voice === "jarvis" ? settings.roboticIntensity : 0, voiceSettings: expressiveSettings(model) }, join(this.cacheDir, voice));
    const models = [settings.model, ...(settings.fallbackModel && settings.fallbackModel !== settings.model ? [settings.fallbackModel] : [])];
    return new ElevenVoice(models.map(narrator), voice);
  }
}
