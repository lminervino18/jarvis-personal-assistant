import type { AudioFormat } from "@jarvis/contracts";
import type { AckLibrary } from "./acknowledgment.js";
import { QueuedReplySpeaker, type SpeechEngine } from "./reply-speaker.js";
import { SpeechUnavailableError, type ReplySpeaker, type SpeakerOptions, type TextToSpeechService } from "./types.js";
import { VoiceHealth, type VoiceAvailability, type VoiceProbe } from "./voice-health.js";

export const DEFAULT_ROBOTIC_INTENSITY = 0.15;

export interface EngineTtsOptions {
  provider: string;
  engine: SpeechEngine;
  effectIntensity?: number;
  acks?: AckLibrary;
  /** The provider's own check of whether it can speak, such as its remaining credits. */
  probe?: VoiceProbe;
}

/** Adapts a sentence-level SpeechEngine to the TextToSpeechService contract. */
export class EngineTextToSpeech implements TextToSpeechService {
  readonly provider: string;
  private readonly engine: SpeechEngine;
  private readonly effectIntensity: number;
  readonly acks: AckLibrary | undefined;
  private readonly health: VoiceHealth;

  constructor(options: EngineTtsOptions) {
    this.provider = options.provider;
    this.engine = options.engine;
    this.effectIntensity = options.effectIntensity ?? DEFAULT_ROBOTIC_INTENSITY;
    this.acks = options.acks;
    this.health = new VoiceHealth(options.probe);
  }

  check(): Promise<VoiceAvailability> {
    return this.health.check();
  }

  available(): boolean {
    return true;
  }

  chooseOutputFormat(clientFormats: readonly AudioFormat[]): AudioFormat | null {
    const native = this.engine.sampleRate;
    const ranked = [...clientFormats].sort((a, b) => distance(a.sampleRate, native) - distance(b.sampleRate, native));
    return ranked[0] ?? null;
  }

  createSpeaker(options: SpeakerOptions): ReplySpeaker {
    return new QueuedReplySpeaker({
      engine: this.engine,
      output: options.output,
      sink: options.sink,
      signal: options.signal,
      effectIntensity: this.effectIntensity,
      ...(this.acks ? { acks: this.acks } : {}),
      onReplyAudio: () => this.health.spoke(),
      onFailure: (error) => {
        if (error instanceof SpeechUnavailableError) this.health.failed(error.message);
        options.onFailure?.(error);
      },
    });
  }
}

function distance(rate: number, native: number): number {
  return rate >= native ? rate - native : (native - rate) * 2;
}
