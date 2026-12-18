import { pcmDurationMs } from "./pcm.js";
import type { SpeechCapture, TranscriptResult } from "./types.js";

/**
 * How long the server waits for the phone's text before transcribing the audio itself: at a pause the
 * phone answers in about 150 ms (finalize plus its 120 ms wait), at the end it may take up to 800 ms.
 */
const PAUSE_WAIT_MS = 500;
const END_WAIT_MS = 1000;
/** Slack between the audio the phone says a text covers and what the server received, in ms. */
const COVERAGE_SLACK_MS = 60;
const PROVIDER = "iphone";

/**
 * A capture the phone transcribes: the text comes in `audio.transcript` messages at every pause and
 * at the end, and the audio keeps arriving too. The server's own capture holds that audio and only
 * transcribes it when the phone's text is late.
 */
export class DeviceCapture implements SpeechCapture {
  private bytes = 0;
  private final?: string;
  private waiters: { final: boolean; needMs: number; resolve: (text: string) => void }[] = [];

  constructor(
    private readonly fallback: SpeechCapture,
    private readonly sampleRate: number,
    private readonly waits = { pauseMs: PAUSE_WAIT_MS, endMs: END_WAIT_MS },
  ) {}

  /**
   * Takes the phone's text: a pause's answers the oldest peek it covers, so a late text for an earlier
   * pause is ignored; the final one answers everything still waiting.
   */
  hear(text: string, audioMs: number, final: boolean): void {
    const words = text.trim();
    if (final) {
      this.final = words;
      const waiting = this.waiters;
      this.waiters = [];
      for (const waiter of waiting) waiter.resolve(words);
      return;
    }
    const peek = this.waiters.find((waiter) => !waiter.final && audioMs + COVERAGE_SLACK_MS >= waiter.needMs);
    if (!peek) return;
    this.waiters = this.waiters.filter((waiter) => waiter !== peek);
    peek.resolve(words);
  }

  push(pcm: Uint8Array): void {
    this.bytes += pcm.byteLength;
    this.fallback.push(pcm);
  }

  peek(): Promise<TranscriptResult> {
    if (this.final !== undefined) return Promise.resolve(this.result(this.final, 0));
    return this.wait(false, () => (this.fallback.peek ? this.fallback.peek() : this.fallback.finish()));
  }

  finish(): Promise<TranscriptResult> {
    if (this.final !== undefined) return Promise.resolve(this.result(this.final, 0));
    return this.wait(true, () => this.fallback.finish());
  }

  cancel(): void {
    this.waiters = [];
    this.fallback.cancel();
  }

  private wait(final: boolean, fallback: () => Promise<TranscriptResult>): Promise<TranscriptResult> {
    const startedAt = performance.now();
    return new Promise<TranscriptResult>((resolve, reject) => {
      const waiter = {
        final,
        needMs: pcmDurationMs(this.bytes, this.sampleRate),
        resolve: (text: string) => {
          clearTimeout(timer);
          resolve(this.result(text, performance.now() - startedAt));
        },
      };
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((candidate) => candidate !== waiter);
        fallback().then(resolve, reject);
      }, final ? this.waits.endMs : this.waits.pauseMs);
      this.waiters.push(waiter);
    });
  }

  private result(text: string, latencyMs: number): TranscriptResult {
    return { text, provider: PROVIDER, latencyMs, audioMs: pcmDurationMs(this.bytes, this.sampleRate) };
  }
}
