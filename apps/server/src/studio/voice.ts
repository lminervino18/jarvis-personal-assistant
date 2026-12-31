import { join } from "node:path";
import type { StudioVoice, VoiceProfile } from "@jarvis/contracts";
import { DEFAULT_ROBOTIC_INTENSITY } from "../voice/engine-tts.js";
import { SpeechUnavailableError } from "../voice/types.js";
import { Narrator, expressiveSettings, type Narration } from "../videos/narrator.js";
import type { PronunciationRule, SpokenLine } from "../videos/speech-line.js";
import { VOICE_PROFILES } from "./voice-direction.js";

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
  /** The model that recorded it, which may be the fallback. */
  model?: string;
  /** For a stretch cut from one take of the whole script: where it starts inside that take. */
  takeStartMs?: number;
}

export interface VoiceEngine {
  id: string;
  voiceId: string;
  model: string;
  /** Records all the texts of a video in one take and hands back one stretch per text, so the whole piece sounds like one person telling it. */
  narrateScript(lines: readonly SpokenLine[], options?: { take?: number; signal?: AbortSignal }): Promise<StudioNarration[]>;
}

export const STUDIO_MODEL = "eleven_v4";
const FALLBACK_MODEL = "eleven_v3";
/** Julieta, the voice the owner chose for every video (2026-12-31). */
export const STUDIO_NATURAL_VOICE = "YLtqUTaEXb7a9MAYuJu4";

function studioNarration(narration: Narration, engine: string, model: string): StudioNarration {
  return {
    path: narration.path,
    durationMs: narration.durationMs,
    words: narration.words.map((word) => ({ text: word.text, fromMs: word.startMs, toMs: word.endMs })),
    characters: narration.characters,
    cached: narration.cached,
    engine,
    model,
    ...(narration.takeStartMs !== undefined ? { takeStartMs: narration.takeStartMs } : {}),
  };
}

/** ElevenLabs through the Narrator: exact word times, cached by text and voice. The first narrator is the one to prefer; the next ones take over when it fails for a reason other than credits or the key. */
export class ElevenVoice implements VoiceEngine {
  readonly id: string;
  readonly model: string;

  constructor(
    private readonly narrators: { model: string; narrator: Narrator }[],
    kind: "natural" | "jarvis",
    readonly voiceId: string,
  ) {
    this.id = `elevenlabs-${kind}`;
    this.model = narrators[0]!.model;
  }

  async narrateScript(lines: readonly SpokenLine[], options: { take?: number; signal?: AbortSignal } = {}): Promise<StudioNarration[]> {
    let failure: unknown;
    for (const { model, narrator } of this.narrators) {
      try {
        const takes = await narrator.narrateScript(lines, options);
        return takes.map((take) => studioNarration(take, this.id, model));
      } catch (error) {
        if (error instanceof SpeechUnavailableError || (error instanceof Error && error.name === "AbortError")) throw error;
        failure = error;
      }
    }
    throw failure;
  }
}

export interface VoiceSettings {
  elevenLabs?: { apiKey: string; voiceId: string | undefined; naturalVoiceId?: string; model: string; fallbackModel?: string; languageCode: string; roboticIntensity: number };
}

export function voiceSettingsFromEnv(env: NodeJS.ProcessEnv): VoiceSettings {
  const intensity = Number(env.VOICE_ROBOTIC_INTENSITY ?? DEFAULT_ROBOTIC_INTENSITY);
  return {
    ...(env.ELEVENLABS_API_KEY
      ? { elevenLabs: { apiKey: env.ELEVENLABS_API_KEY, voiceId: env.ELEVENLABS_VOICE_ID, naturalVoiceId: env.STUDIO_VOICE_ID || STUDIO_NATURAL_VOICE, model: env.STUDIO_VOICE_MODEL || STUDIO_MODEL, fallbackModel: FALLBACK_MODEL, languageCode: env.VOICE_LANGUAGE || "es", roboticIntensity: Number.isFinite(intensity) ? Math.min(Math.max(intensity, 0), 1) : DEFAULT_ROBOTIC_INTENSITY } }
      : {}),
  };
}

/** The voices this server can narrate with: ElevenLabs, plain or with JARVIS's effect. */
export class StudioVoices {
  constructor(
    private readonly settings: VoiceSettings,
    private readonly cacheDir: string,
  ) {}

  choose(voice: StudioVoice, voiceId?: string, how: { profile?: VoiceProfile; pronunciations?: readonly PronunciationRule[] } = {}): VoiceEngine | undefined {
    const settings = this.settings.elevenLabs;
    const id = voiceId ?? (voice === "natural" ? (settings?.naturalVoiceId ?? settings?.voiceId) : settings?.voiceId);
    if (voice === "none" || !settings || !id) return undefined;
    const narrator = (model: string) => new Narrator({ apiKey: settings.apiKey, voiceId: id, model, languageCode: settings.languageCode, effectIntensity: voice === "jarvis" ? settings.roboticIntensity : 0, voiceSettings: expressiveSettings(model, VOICE_PROFILES[how.profile ?? "conversacional"].stability), ...(how.pronunciations?.length ? { pronunciations: how.pronunciations } : {}) }, join(this.cacheDir, voice));
    const models = [settings.model, ...(settings.fallbackModel && settings.fallbackModel !== settings.model ? [settings.fallbackModel] : [])];
    return new ElevenVoice(models.map((model) => ({ model, narrator: narrator(model) })), voice, id);
  }
}
