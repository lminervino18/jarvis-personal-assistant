const SENTENCE_END = /[.!?…]["»)\]]*\s+|\n+/g;

/**
 * Keeps the last finished sentence of the reply back until the next one starts, so what the model says
 * just before calling a tool («Necesito leer el chat…») can still be thrown away instead of spoken.
 * A real answer loses only the time the model takes to write the first word of its next sentence.
 */
export class NarrationGuard {
  private held = "";

  constructor(private readonly say: (text: string) => void) {}

  push(text: string): void {
    this.held += text;
    const ends = [...this.held.matchAll(SENTENCE_END)].filter((end) => (end.index ?? 0) + end[0].length < this.held.length);
    const safe = ends.at(-1);
    if (!safe) return;
    const cut = (safe.index ?? 0) + safe[0].length;
    this.say(this.held.slice(0, cut));
    this.held = this.held.slice(cut);
  }

  drop(): void {
    this.held = "";
  }

  flush(): void {
    if (this.held) this.say(this.held);
    this.held = "";
  }
}
