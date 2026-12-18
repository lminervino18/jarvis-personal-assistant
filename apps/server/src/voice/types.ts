import type { AudioFormat } from "@jarvis/contracts";
import type { AckKind } from "./acknowledgment.js";
import type { VoiceAvailability } from "./voice-health.js";

/** The voice provider refused for a reason only the owner can fix, such as running out of credits; the message is worded for the owner. */
export class SpeechUnavailableError extends Error {}

export interface TranscriptResult {
  text: string;
  provider: string;
  /** Wall time from finish() until the final transcript was available. */
  latencyMs: number;
  audioMs: number;
}

/** One capture of the owner's speech for one turn. */
export interface SpeechCapture {
  push(pcm: Uint8Array): void;
  /** Transcribes what arrived so far without ending the capture (used at pauses to decide the end of turn). */
  peek?(): Promise<TranscriptResult>;
  /** Transcribes what arrived from byte `startByte` on, to follow a long recording without re-reading all of it. */
  peekFrom?(startByte: number): Promise<TranscriptResult>;
  finish(): Promise<TranscriptResult>;
  cancel(): void;
}

export interface SpeechToTextService {
  readonly provider: string;
  available(): boolean;
  startCapture(options: {
    turnId: string;
    format: AudioFormat;
    signal: AbortSignal;
    onPartial?: (text: string) => void;
  }): SpeechCapture;
}

/** Where synthesized audio goes: a WebSocket connection, a device, or a test buffer. */
export interface AudioSink {
  begin(format: AudioFormat, processed: boolean): void;
  /** What comes next is the reply itself, not an acknowledgment; called once, right before its first audio. */
  reply?(): void;
  /** Returns false when the transport is congested; wait for drain before writing more. */
  write(pcm: Uint8Array): boolean;
  waitForDrain(): Promise<void>;
  end(reason: "complete" | "cancelled" | "error"): void;
}

/** Speaks one assistant reply while its text streams in. */
export interface ReplySpeaker {
  textDelta(text: string): void;
  /** Called when the model starts a tool; text not yet spoken is provisional and dropped. */
  toolStarted(): void;
  /** Resolves when all speech was synthesized and written, or rejects on synthesis failure. */
  finish(): Promise<void>;
  cancel(): void;
  /** The text so far ends a sentence and the model paused: speak it now instead of waiting for more. */
  settle?(): void;
  /** performance.now() timestamp of the reply's first audio chunk written, if any; an acknowledgment does not count. */
  readonly firstAudioAt: number | undefined;
  /** Says a fixed phrase while the reply takes long, if nothing was heard yet; false when it did not. */
  acknowledge?(kind: AckKind): boolean;
  /** Milliseconds of audio sent so far. */
  readonly audioMs?: number;
}

export interface TextToSpeechService {
  readonly provider: string;
  available(): boolean;
  /** Picks the best output format among those the client can play, or null if none fits. */
  chooseOutputFormat(clientFormats: readonly AudioFormat[]): AudioFormat | null;
  /** Whether the voice can speak now, from its last failure and the provider's own check, cached briefly. */
  check(): Promise<VoiceAvailability>;
  /** `onFailure` hears a synthesis failure as soon as it happens, before `finish()` rejects with it. */
  createSpeaker(options: SpeakerOptions): ReplySpeaker;
}

export interface SpeakerOptions {
  turnId: string;
  output: AudioFormat;
  sink: AudioSink;
  signal: AbortSignal;
  onFailure?(error: unknown): void;
}

export const VOICE_NOT_CONFIGURED = "la voz no está configurada en el servidor";

export const unavailableStt: SpeechToTextService = {
  provider: "none",
  available: () => false,
  startCapture() {
    throw new Error("speech-to-text is not configured");
  },
};

export const unavailableTts: TextToSpeechService = {
  provider: "none",
  available: () => false,
  chooseOutputFormat: () => null,
  check: async () => ({ available: false, reason: VOICE_NOT_CONFIGURED }),
  createSpeaker() {
    throw new Error("text-to-speech is not configured");
  },
};
