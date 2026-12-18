const CHECK_MS = 250;

/**
 * One watch over Construir for the whole server, instead of one poll per open screen: a single cheap
 * version check (a few indexed maxima) while at least one client listens, and each listener is
 * called only when something moved, to push its own difference.
 */
export class BuildWatch {
  private readonly listeners = new Set<() => void>();
  private timer: NodeJS.Timeout | undefined;
  private seen: string | undefined;
  /** How many checks ran and how many found a change, to measure what the watch costs. */
  readonly stats = { checks: 0, changes: 0 };

  constructor(
    private readonly version: () => string,
    private readonly intervalMs = CHECK_MS,
  ) {}

  /** Calls `listener` whenever Construir changes; answers how to stop. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (!this.timer) {
      this.seen = this.read();
      this.timer = setInterval(() => this.check(), this.intervalMs);
      this.timer.unref();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      clearInterval(this.timer);
      this.timer = undefined;
    };
  }

  check(): void {
    this.stats.checks += 1;
    const current = this.read();
    if (current === undefined || current === this.seen) return;
    this.seen = current;
    this.stats.changes += 1;
    for (const listener of [...this.listeners]) listener();
  }

  private read(): string | undefined {
    try {
      return this.version();
    } catch {
      return undefined;
    }
  }
}
