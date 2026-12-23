import { join } from "node:path";
import type { StudioVoice } from "@jarvis/contracts";
import { DEFAULT_ROBOTIC_INTENSITY } from "../voice/engine-tts.js";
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
  engine: string;
}

export interface VoiceEngine {
  id: string;
  narrate(text: string, signal?: AbortSignal): Promise<StudioNarration>;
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
      engine: this.id,
    };
  }
}

export interface VoiceSettings {
  elevenLabs?: { apiKey: string; voiceId: string | undefined; model: string; languageCode: string; roboticIntensity: number };
}

export function voiceSettingsFromEnv(env: NodeJS.ProcessEnv): VoiceSettings {
  const intensity = Number(env.VOICE_ROBOTIC_INTENSITY ?? DEFAULT_ROBOTIC_INTENSITY);
  const voiceId = env.STUDIO_VOICE_ID || env.ELEVENLABS_VOICE_ID;
  return {
    ...(env.ELEVENLABS_API_KEY
      ? { elevenLabs: { apiKey: env.ELEVENLABS_API_KEY, voiceId, model: env.ELEVENLABS_MODEL || "eleven_flash_v2_5", languageCode: env.VOICE_LANGUAGE || "es", roboticIntensity: Number.isFinite(intensity) ? Math.min(Math.max(intensity, 0), 1) : DEFAULT_ROBOTIC_INTENSITY } }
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
    return new ElevenVoice(
      new Narrator({ apiKey: settings.apiKey, voiceId: id, model: settings.model, languageCode: settings.languageCode, effectIntensity: voice === "jarvis" ? settings.roboticIntensity : 0 }, join(this.cacheDir, voice)),
      voice,
    );
  }
}
