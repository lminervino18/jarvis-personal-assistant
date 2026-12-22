import { z } from "zod";
import { AckLibrary } from "./acknowledgment.js";
import { DEFAULT_ROBOTIC_INTENSITY, EngineTextToSpeech } from "./engine-tts.js";
import { ElevenLabsEngine, elevenLabsQuota, isElevenLabsRate } from "./elevenlabs-tts.js";
import { FixtureSpeechEngine, FixtureStt } from "./fixture-providers.js";
import type { RecordingSink } from "./recording-vault.js";
import { OpenAiCompatibleStt, type OpenAiSttOptions } from "./openai-stt.js";
import { PiperEngine } from "./piper-tts.js";
import { unavailableStt, unavailableTts, type SpeechToTextService, type TextToSpeechService } from "./types.js";

const VoiceEnvSchema = z.object({
  STT_PROVIDER: z.enum(["none", "fixture", "groq", "openai", "faster-whisper"]).default("none"),
  STT_MODEL: z.string().optional(),
  STT_BASE_URL: z.string().optional(),
  VOICE_LANGUAGE: z.string().default("es"),
  GROQ_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  FASTER_WHISPER_URL: z.string().optional(),
  TTS_PROVIDER: z.enum(["none", "fixture", "elevenlabs", "piper"]).default("none"),
  ELEVENLABS_API_KEY: z.string().optional(),
  ELEVENLABS_VOICE_ID: z.string().optional(),
  ELEVENLABS_MODEL: z.string().optional(),
  ELEVENLABS_SAMPLE_RATE: z.coerce.number().int().default(24000),
  PIPER_URL: z.string().optional(),
  PIPER_SAMPLE_RATE: z.coerce.number().int().default(22050),
  VOICE_ROBOTIC_INTENSITY: z.coerce.number().min(0).max(1).default(DEFAULT_ROBOTIC_INTENSITY),
  VOICE_DEV_FALLBACK: z.enum(["0", "1"]).default("0"),
});

type VoiceEnv = z.infer<typeof VoiceEnvSchema>;

export interface VoiceServices {
  stt: SpeechToTextService;
  tts: TextToSpeechService;
  /** Speaks calls, and only calls, when `tts` has no credits; voice notes never use it. */
  callFallback?: TextToSpeechService;
  /** Development only: with JARVIS's voice out, clients may speak with their own system voice, labeled as a test voice. */
  testVoice: boolean;
  warnings: string[];
}

export interface VoiceServiceOptions {
  allowFixtures: boolean;
  /** Where the spoken acknowledgments are kept once synthesized; without it they are made again after a restart. */
  ackDir?: string;
  /** Seconds of audio sent to the speech-to-text provider, for the monthly spending count. */
  onSttAudio?: (provider: string, seconds: number) => void;
  /** Where a recording that could not be transcribed is kept until it can be. */
  recordings?: RecordingSink;
}

/** Builds the configured providers; anything missing its settings stays unavailable so the app remains text-only. */
export function createVoiceServices(env: NodeJS.ProcessEnv, options: VoiceServiceOptions): VoiceServices {
  const parsed = VoiceEnvSchema.parse(env);
  const warnings: string[] = [];
  const stt = buildStt(parsed, options, warnings);
  const tts = buildTts(parsed, options, warnings);
  const callFallback = buildCallFallback(parsed);
  const testVoice = buildTestVoice(parsed, options, warnings);
  return { stt, tts, ...(callFallback ? { callFallback } : {}), testVoice, warnings };
}

function buildCallFallback(env: VoiceEnv): TextToSpeechService | undefined {
  if (env.TTS_PROVIDER !== "elevenlabs" || !env.PIPER_URL) return undefined;
  const engine = new PiperEngine({ baseUrl: env.PIPER_URL, sampleRate: env.PIPER_SAMPLE_RATE });
  return new EngineTextToSpeech({ provider: "piper", engine, effectIntensity: env.VOICE_ROBOTIC_INTENSITY });
}

function buildTestVoice(env: VoiceEnv, options: VoiceServiceOptions, warnings: string[]): boolean {
  if (env.VOICE_DEV_FALLBACK !== "1") return false;
  if (!options.allowFixtures) return refuse("VOICE_DEV_FALLBACK=1 is not allowed in production", warnings, false);
  return true;
}

function buildStt(env: VoiceEnv, options: VoiceServiceOptions, warnings: string[]): SpeechToTextService {
  switch (env.STT_PROVIDER) {
    case "none":
      return unavailableStt;
    case "fixture":
      if (!options.allowFixtures) return refuse("STT_PROVIDER=fixture is not allowed in production", warnings, unavailableStt);
      return new FixtureStt({ transcript: "Hola, ¿me escuchás?" });
    case "groq":
      if (!env.GROQ_API_KEY) return refuse("STT_PROVIDER=groq needs GROQ_API_KEY", warnings, unavailableStt);
      return openAiStt(env, options, "groq", env.STT_BASE_URL ?? "https://api.groq.com/openai/v1", "whisper-large-v3-turbo", env.GROQ_API_KEY, env.OPENAI_API_KEY ? openAiSttOptions(env, options, "openai", "https://api.openai.com/v1", "gpt-4o-mini-transcribe", env.OPENAI_API_KEY, true) : undefined);
    case "openai":
      if (!env.OPENAI_API_KEY) return refuse("STT_PROVIDER=openai needs OPENAI_API_KEY", warnings, unavailableStt);
      return openAiStt(env, options, "openai", env.STT_BASE_URL ?? "https://api.openai.com/v1", "gpt-4o-mini-transcribe", env.OPENAI_API_KEY);
    case "faster-whisper":
      if (!env.FASTER_WHISPER_URL) return refuse("STT_PROVIDER=faster-whisper needs FASTER_WHISPER_URL", warnings, unavailableStt);
      return openAiStt(env, options, "faster-whisper", env.FASTER_WHISPER_URL, "whisper", undefined);
  }
}

/** Context for the recognizer: the owner's accent and the names Whisper tends to misspell. */
export const STT_VOCABULARY = "Charla con JARVIS en español rioplatense, con voseo, sobre WhatsApp, Gmail, Instagram, Drive, la agenda, recordatorios, Archivos, Construir, Tricount, videos y tareas.";

function openAiSttOptions(env: VoiceEnv, options: VoiceServiceOptions, provider: string, baseUrl: string, defaultModel: string, apiKey: string | undefined, ownModel = false): OpenAiSttOptions {
  const onAudio = options.onSttAudio ? (seconds: number) => options.onSttAudio?.(provider, seconds) : undefined;
  return { provider, baseUrl, apiKey, model: ownModel ? defaultModel : env.STT_MODEL ?? defaultModel, language: env.VOICE_LANGUAGE, prompt: STT_VOCABULARY, ...(onAudio ? { onAudio } : {}) };
}

function openAiStt(env: VoiceEnv, options: VoiceServiceOptions, provider: string, baseUrl: string, defaultModel: string, apiKey: string | undefined, fallback?: OpenAiSttOptions) {
  return new OpenAiCompatibleStt({ ...openAiSttOptions(env, options, provider, baseUrl, defaultModel, apiKey), ...(fallback ? { fallback } : {}), ...(options.recordings ? { recordings: options.recordings } : {}) });
}

function buildTts(env: VoiceEnv, options: VoiceServiceOptions, warnings: string[]): TextToSpeechService {
  const effectIntensity = env.VOICE_ROBOTIC_INTENSITY;
  switch (env.TTS_PROVIDER) {
    case "none":
      return unavailableTts;
    case "fixture":
      if (!options.allowFixtures) return refuse("TTS_PROVIDER=fixture is not allowed in production", warnings, unavailableTts);
      return new EngineTextToSpeech({ provider: "fixture", engine: new FixtureSpeechEngine(), effectIntensity, acks: new AckLibrary(new FixtureSpeechEngine(), undefined, "fixture") });
    case "elevenlabs": {
      if (!env.ELEVENLABS_API_KEY || !env.ELEVENLABS_VOICE_ID) {
        return refuse("TTS_PROVIDER=elevenlabs needs ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID", warnings, unavailableTts);
      }
      if (!isElevenLabsRate(env.ELEVENLABS_SAMPLE_RATE)) {
        return refuse("ELEVENLABS_SAMPLE_RATE must be 16000, 22050, 24000 or 44100", warnings, unavailableTts);
      }
      const engine = new ElevenLabsEngine({
        apiKey: env.ELEVENLABS_API_KEY,
        voiceId: env.ELEVENLABS_VOICE_ID,
        model: env.ELEVENLABS_MODEL,
        sampleRate: env.ELEVENLABS_SAMPLE_RATE,
        languageCode: env.VOICE_LANGUAGE,
      });
      const acks = new AckLibrary(engine, options.ackDir, [env.ELEVENLABS_VOICE_ID, env.ELEVENLABS_MODEL ?? "default", env.VOICE_LANGUAGE, env.ELEVENLABS_SAMPLE_RATE].join(":"));
      return new EngineTextToSpeech({ provider: "elevenlabs", engine, effectIntensity, acks, probe: elevenLabsQuota({ apiKey: env.ELEVENLABS_API_KEY }) });
    }
    case "piper": {
      if (!env.PIPER_URL) return refuse("TTS_PROVIDER=piper needs PIPER_URL", warnings, unavailableTts);
      const engine = new PiperEngine({ baseUrl: env.PIPER_URL, sampleRate: env.PIPER_SAMPLE_RATE });
      return new EngineTextToSpeech({ provider: "piper", engine, effectIntensity });
    }
  }
}

function refuse<T>(warning: string, warnings: string[], fallback: T): T {
  warnings.push(warning);
  return fallback;
}
