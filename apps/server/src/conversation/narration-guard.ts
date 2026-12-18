const SENTENCE_END = /[.!?…]["»)\]]*\s+|\n+/g;
const ENDS_SENTENCE = /[.!?…]["»)\]]*\s*$/;
/** How long the model may stay quiet after a finished sentence before it is spoken anyway. */
export const NARRATION_GRACE_MS = 250;

/**
 * Keeps the last finished sentence of the reply back until the next one starts, so what the model says
 * just before calling a tool («Necesito leer el chat…») can still be thrown away instead of spoken.
 * When the model goes quiet after a finished sentence for `graceMs`, the sentence is said anyway with
 * `settled` set, so a short answer starts before the model's stream ends. A tool announced later than
 * that can no longer take back what was said.
 */
export class NarrationGuard {
  private held = "";
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly say: (text: string, settled: boolean) => void,
    private readonly graceMs = NARRATION_GRACE_MS,
  ) {}

  push(text: string): void {
    clearTimeout(this.timer);
    this.held += text;
    const ends = [...this.held.matchAll(SENTENCE_END)].filter((end) => (end.index ?? 0) + end[0].length < this.held.length);
    const safe = ends.at(-1);
    if (safe) {
      const cut = (safe.index ?? 0) + safe[0].length;
      this.say(this.held.slice(0, cut), false);
      this.held = this.held.slice(cut);
    }
    if (ENDS_SENTENCE.test(this.held)) this.timer = setTimeout(() => this.release(), this.graceMs);
  }

  drop(): void {
    clearTimeout(this.timer);
    this.held = "";
  }

  flush(): void {
    clearTimeout(this.timer);
    if (this.held) this.say(this.held, false);
    this.held = "";
  }

  private release(): void {
    if (this.held) this.say(this.held, true);
    this.held = "";
  }
}
