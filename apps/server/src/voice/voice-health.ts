/** Whether JARVIS's voice can speak now and, when it cannot, why, in words for the owner. */
export interface VoiceAvailability {
  available: boolean;
  reason?: string;
}

/** Asks the provider itself; undefined when it cannot tell (no such endpoint, a key that may not read it). */
export type VoiceProbe = (signal: AbortSignal) => Promise<VoiceAvailability | undefined>;

const AVAILABLE_TTL_MS = 60_000;
const UNAVAILABLE_TTL_MS = 15_000;
const PROBE_TIMEOUT_MS = 3_000;

/**
 * The voice as last seen. A refusal only the owner can fix (no credits, a rejected key) is remembered
 * until the voice speaks again or the provider's own check says it is back. Checks are cached, so
 * opening a call costs at most one request to the provider.
 */
export class VoiceHealth {
  private failure: string | undefined;
  private checked: { at: number; result: VoiceAvailability } | undefined;
  private pending: Promise<VoiceAvailability> | undefined;

  constructor(
    private readonly probe?: VoiceProbe,
    private readonly now: () => number = Date.now,
  ) {}

  /** The provider refused for a reason only the owner can fix. */
  failed(reason: string): void {
    this.failure = reason;
    this.checked = undefined;
  }

  /** The provider produced a reply's audio. */
  spoke(): void {
    this.failure = undefined;
    if (this.checked && !this.checked.result.available) this.checked = undefined;
  }

  check(): Promise<VoiceAvailability> {
    const checked = this.checked;
    if (checked && this.now() - checked.at < (checked.result.available ? AVAILABLE_TTL_MS : UNAVAILABLE_TTL_MS)) return Promise.resolve(checked.result);
    this.pending ??= this.ask().finally(() => (this.pending = undefined));
    return this.pending;
  }

  private async ask(): Promise<VoiceAvailability> {
    const probed = this.probe ? await this.probe(AbortSignal.timeout(PROBE_TIMEOUT_MS)).catch(() => undefined) : undefined;
    if (probed?.available) this.failure = undefined;
    const result = probed ?? (this.failure ? { available: false, reason: this.failure } : { available: true });
    this.checked = { at: this.now(), result };
    return result;
  }
}
