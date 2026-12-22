import type { AudioFormat } from "@jarvis/contracts";
import type { RecordingSink } from "./recording-vault.js";
import { concatBytes, encodeWav, pcmDurationMs, resample, toBytes, toSamples } from "./pcm.js";
import type { SpeechCapture, SpeechToTextService, TranscriptResult } from "./types.js";

const UPLOAD_SAMPLE_RATE = 16000;
const PROMPT_ECHO_WORDS = 5;

function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[^\p{L}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Whisper sometimes answers near-silent audio with its own prompt; that is not something the owner said. */
function repeatsPrompt(transcript: string, prompt: string): boolean {
  const head = words(prompt).slice(0, PROMPT_ECHO_WORDS).join(" ");
  return head.length > 0 && words(transcript).join(" ").includes(head);
}
const MIN_AUDIO_MS = 150;
const MAX_ATTEMPTS = 2;
const PARTIALS_PAUSE_MS = 60_000;
const RETRY_DELAY_MS = 600;
const MAX_TIMEOUT_MS = 120_000;

/** Why the provider refused, as its own short code (`insufficient_quota`, `rate_limit_exceeded`...), never any text it echoes. */
async function refusalReason(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { code?: unknown; type?: unknown } };
    const reason = [body.error?.code, body.error?.type].find((value): value is string => typeof value === "string" && /^[\w.-]{1,60}$/.test(value));
    return reason ? ` (${reason})` : "";
  } catch {
    return "";
  }
}

class TranscriptionError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}
const DEFAULT_TIMEOUT_MS = 20_000;
const FILE_TIMEOUT_MS = 60_000;
const SEGMENTS_TIMEOUT_MS = 5 * 60_000;

export interface OpenAiSttOptions {
  provider: string;
  baseUrl: string;
  model: string;
  apiKey?: string;
  language?: string;
  prompt?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  /** Seconds of audio the provider just transcribed, for whoever keeps the monthly count. */
  onAudio?: (seconds: number) => void;
  /** Another provider for dictation and voice notes when this one fails, such as Groq running out of its rate limit. */
  fallback?: OpenAiSttOptions;
  /** Keeps a recording no provider could transcribe, so it is never lost. */
  recordings?: RecordingSink;
}

/**
 * File-based transcription against an OpenAI-compatible `/audio/transcriptions` endpoint
 * (OpenAI, Groq, or a local faster-whisper server). The audio so far is uploaded as one WAV at each
 * pause (to judge whether the owner finished) and when the turn ends; there are no partial transcripts.
 */
export interface TranscribedWords {
  words: { text: string; start: number; end: number }[];
  segments: { start: number; end: number; text: string; noSpeech: number; logprob: number }[];
}

export class OpenAiCompatibleStt implements SpeechToTextService {
  readonly provider: string;

  private readonly fallback: OpenAiCompatibleStt | undefined;

  constructor(private readonly options: OpenAiSttOptions) {
    this.provider = options.provider;
    this.fallback = options.fallback ? new OpenAiCompatibleStt(options.fallback) : undefined;
  }

  private limitedUntil = 0;

  /** A live partial: while the provider says it is overloaded the partials wait, so they do not eat what the final transcript needs. */
  private async partial<T>(run: () => Promise<T>): Promise<T> {
    if (Date.now() < this.limitedUntil) throw new TranscriptionError(`${this.provider} transcription paused after status 429`, 429);
    try {
      return await run();
    } catch (error) {
      if (error instanceof TranscriptionError && error.status === 429) this.limitedUntil = Date.now() + PARTIALS_PAUSE_MS;
      throw error;
    }
  }

  private async orFallback<T>(signal: AbortSignal | undefined, run: (stt: OpenAiCompatibleStt) => Promise<T>): Promise<T> {
    try {
      return await run(this);
    } catch (error) {
      const refusedForTheAudio = error instanceof TranscriptionError && error.status < 500 && ![401, 402, 403, 429].includes(error.status);
      if (!this.fallback || signal?.aborted || refusedForTheAudio) throw error;
      return run(this.fallback);
    }
  }

  available(): boolean {
    return true;
  }

  private names = "";

  /**
   * Names the owner often says (his contacts), added to the hint so Whisper spells them right. It
   * only biases spelling; it is never an instruction and never replaces what was heard.
   */
  setNames(names: readonly string[]): void {
    const unique = [...new Set(names.map((name) => name.trim()).filter((name) => /^[\p{L}][\p{L} '.-]{1,30}$/u.test(name)))].slice(0, 25);
    this.names = unique.length ? ` Nombres: ${unique.join(", ")}.` : "";
    this.fallback?.setNames(names);
  }

  private get prompt(): string | undefined {
    return this.options.prompt ? `${this.options.prompt}${this.names}`.slice(0, 600) : undefined;
  }

  startCapture(options: { turnId: string; format: AudioFormat; signal: AbortSignal }): SpeechCapture {
    const chunks: Uint8Array[] = [];
    return {
      push: (pcm) => chunks.push(pcm.slice()),
      peek: () => this.partial(() => this.transcribeOnce(concatBytes(chunks), options.format, options.signal)),
      peekFrom: (startByte) => this.partial(() => this.transcribeOnce(concatBytes(chunks).subarray(startByte - (startByte % 2)), options.format, options.signal)),
      finish: async () => {
        const pcm = concatBytes(chunks);
        try {
          const result = await this.transcribe(pcm, options.format, options.signal);
          this.options.recordings?.settle(pcm);
          return result;
        } catch (error) {
          if (!options.signal.aborted) this.options.recordings?.save(pcm, options.format.sampleRate);
          throw error;
        }
      },
      cancel: () => {
        chunks.length = 0;
      },
    };
  }

  private transcribe(pcm: Uint8Array, format: AudioFormat, signal: AbortSignal): Promise<TranscriptResult> {
    return this.orFallback(signal, (stt) => stt.transcribeOnce(pcm, format, signal));
  }

  private async transcribeOnce(pcm: Uint8Array, format: AudioFormat, signal: AbortSignal): Promise<TranscriptResult> {
    const audioMs = pcmDurationMs(pcm.byteLength, format.sampleRate);
    if (audioMs < MIN_AUDIO_MS) return { text: "", provider: this.provider, latencyMs: 0, audioMs };
    const startedAt = performance.now();
    const timeoutMs = this.options.timeoutMs ?? Math.min(DEFAULT_TIMEOUT_MS + audioMs / 2, MAX_TIMEOUT_MS);
    const body = await this.withRetries(signal, async () => {
      const response = await (this.options.fetch ?? fetch)(`${this.options.baseUrl}/audio/transcriptions`, {
        method: "POST",
        headers: this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {},
        body: this.buildForm(pcm, format),
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
      });
      if (!response.ok) throw new TranscriptionError(`${this.provider} transcription failed with status ${response.status}${await refusalReason(response)}`, response.status);
      return (await response.json()) as { text?: unknown };
    });
    if (typeof body.text !== "string") throw new Error(`${this.provider} returned no transcript`);
    this.options.onAudio?.(audioMs / 1000);
    const text = this.prompt && repeatsPrompt(body.text, this.prompt) ? "" : body.text.trim();
    return { text, provider: this.provider, latencyMs: performance.now() - startedAt, audioMs };
  }

  private async withRetries<T>(signal: AbortSignal, attempt: () => Promise<T>): Promise<T> {
    for (let tried = 1; ; tried++) {
      try {
        return await attempt();
      } catch (error) {
        const transient = !(error instanceof TranscriptionError) || error.status === 429 || error.status >= 500;
        if (signal.aborted || !transient || tried >= MAX_ATTEMPTS) throw error;
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * tried));
      }
    }
  }

  transcribeFile(file: { data: Uint8Array; mediaType: string; fileName: string }, signal?: AbortSignal): Promise<string> {
    return this.orFallback(signal, (stt) => stt.transcribeFileOnce(file, signal));
  }

  private async transcribeFileOnce(file: { data: Uint8Array; mediaType: string; fileName: string }, signal?: AbortSignal): Promise<string> {
    const form = new FormData();
    form.set("file", new Blob([file.data], { type: file.mediaType }), file.fileName);
    form.set("model", this.options.model);
    form.set("response_format", "json");
    form.set("temperature", "0");
    if (this.options.language) form.set("language", this.options.language);
    const timeout = AbortSignal.timeout(this.options.timeoutMs ?? FILE_TIMEOUT_MS);
    const response = await (this.options.fetch ?? fetch)(`${this.options.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {},
      body: form,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new TranscriptionError(`${this.provider} transcription failed with status ${response.status}${await refusalReason(response)}`, response.status);
    const body = (await response.json()) as { text?: unknown };
    if (typeof body.text !== "string") throw new Error(`${this.provider} returned no transcript`);
    return body.text.trim();
  }

  /** A recording transcribed with when each phrase is said, in seconds from the start. */
  async transcribeSegments(file: { data: Uint8Array; mediaType: string; fileName: string }, signal?: AbortSignal): Promise<{ start: number; end: number; text: string }[]> {
    const form = new FormData();
    form.set("file", new Blob([file.data], { type: file.mediaType }), file.fileName);
    form.set("model", this.options.model);
    form.set("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "segment");
    form.set("temperature", "0");
    if (this.options.language) form.set("language", this.options.language);
    const timeout = AbortSignal.timeout(SEGMENTS_TIMEOUT_MS);
    const response = await (this.options.fetch ?? fetch)(`${this.options.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {},
      body: form,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error(`${this.provider} transcription failed with status ${response.status}`);
    const body = (await response.json()) as { segments?: { start?: unknown; end?: unknown; text?: unknown }[] };
    this.countSegments(body.segments);
    return (body.segments ?? []).flatMap((segment) =>
      typeof segment.start === "number" && typeof segment.end === "number" && typeof segment.text === "string" && segment.text.trim()
        ? [{ start: segment.start, end: segment.end, text: segment.text.trim() }]
        : [],
    );
  }

  /**
   * A recording transcribed word by word, with the phrases and how sure the recognizer was that
   * each one has speech, so text it invents over noise can be dropped. The prompt carries the accent.
   */
  async transcribeWords(file: { data: Uint8Array; mediaType: string; fileName: string }, prompt?: string, signal?: AbortSignal): Promise<TranscribedWords> {
    const form = new FormData();
    form.set("file", new Blob([file.data], { type: file.mediaType }), file.fileName);
    form.set("model", this.options.model);
    form.set("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "word");
    form.append("timestamp_granularities[]", "segment");
    form.set("temperature", "0");
    if (this.options.language) form.set("language", this.options.language);
    if (prompt) form.set("prompt", prompt);
    const timeout = AbortSignal.timeout(SEGMENTS_TIMEOUT_MS);
    const response = await (this.options.fetch ?? fetch)(`${this.options.baseUrl}/audio/transcriptions`, {
      method: "POST",
      headers: this.options.apiKey ? { authorization: `Bearer ${this.options.apiKey}` } : {},
      body: form,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) throw new Error(`${this.provider} transcription failed with status ${response.status}`);
    const body = (await response.json()) as {
      words?: { word?: unknown; start?: unknown; end?: unknown }[];
      segments?: { start?: unknown; end?: unknown; text?: unknown; no_speech_prob?: unknown; avg_logprob?: unknown }[];
    };
    this.countSegments(body.segments);
    const words = (body.words ?? []).flatMap((word) =>
      typeof word.word === "string" && typeof word.start === "number" && typeof word.end === "number" && word.word.trim() ? [{ text: word.word.trim(), start: word.start, end: word.end }] : [],
    );
    const segments = (body.segments ?? []).flatMap((segment) =>
      typeof segment.start === "number" && typeof segment.end === "number" && typeof segment.text === "string"
        ? [{ start: segment.start, end: segment.end, text: segment.text.trim(), noSpeech: typeof segment.no_speech_prob === "number" ? segment.no_speech_prob : 0, logprob: typeof segment.avg_logprob === "number" ? segment.avg_logprob : 0 }]
        : [],
    );
    return { words, segments };
  }

  private countSegments(segments: { end?: unknown }[] | undefined): void {
    const ends = (segments ?? []).flatMap((segment) => (typeof segment.end === "number" ? [segment.end] : []));
    if (ends.length) this.options.onAudio?.(Math.max(...ends));
  }

  private buildForm(pcm: Uint8Array, format: AudioFormat): FormData {
    const upload = format.sampleRate > UPLOAD_SAMPLE_RATE ? toBytes(resample(toSamples(pcm), format.sampleRate, UPLOAD_SAMPLE_RATE)) : pcm;
    const rate = Math.min(format.sampleRate, UPLOAD_SAMPLE_RATE);
    const form = new FormData();
    form.set("file", new Blob([encodeWav(upload, rate)], { type: "audio/wav" }), "turn.wav");
    form.set("model", this.options.model);
    form.set("response_format", "json");
    form.set("temperature", "0");
    if (this.options.language) form.set("language", this.options.language);
    if (this.prompt) form.set("prompt", this.prompt);
    return form;
  }
}
