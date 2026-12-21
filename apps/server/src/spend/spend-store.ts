import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";

export const SPEND_FILE = "spend.json";
export const SERVICES = ["server", "elevenlabs", "groq"] as const;
export type SpendService = (typeof SERVICES)[number];
/** Services that are free or not paid by the owner today, kept in sight in case that changes. */
export const WATCHED = ["github", "vercel", "cutpro", "openai", "cloudflare", "backups", "database", "apple", "domain"] as const;
export type WatchedService = (typeof WATCHED)[number];
export type AnyService = SpendService | WatchedService;
export const ALL_SERVICES = [...SERVICES, ...WATCHED] as const;

/** Groq bills each request at least this many seconds of audio. */
const GROQ_MIN_SECONDS = 10;
const GROQ_USD_PER_HOUR = { turbo: 0.04, full: 0.111 };

const Month = z.object({
  paid: z.partialRecord(z.enum(ALL_SERVICES), z.iso.datetime()).default({}),
});
const Stored = z.object({
  amounts: z.partialRecord(z.enum(ALL_SERVICES), z.number().nonnegative().max(100_000)).default({}),
  months: z.record(z.string(), Month).default({}),
});
export interface SpendMonth {
  groqSeconds: number;
  groqRequests: number;
  paid: Partial<Record<AnyService, string>>;
}

/** The month a date falls in, in the owner's time zone: «2026-12». */
export function monthKey(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit" }).formatToParts(date);
  return `${parts.find((part) => part.type === "year")?.value}-${parts.find((part) => part.type === "month")?.value}`;
}

/** Dollars Groq bills for the audio of a month, counting its 10-second minimum per request. */
export function groqCostUsd(seconds: number, model = "whisper-large-v3-turbo"): number {
  return (seconds / 3600) * (model.includes("turbo") ? GROQ_USD_PER_HOUR.turbo : GROQ_USD_PER_HOUR.full);
}

/**
 * What is paid for and what was paid each month: a small file next to the database that only the server writes.
 * Groq's audio goes to an append-only log beside it, so the server and the video worker can both add to it.
 */
export class SpendStore {
  constructor(
    private readonly path: string,
    private readonly timezone: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  month(key = monthKey(this.now(), this.timezone)): SpendMonth {
    const { paid } = this.read().months[key] ?? Month.parse({});
    return { paid, ...this.groqMonth(key) };
  }

  amount(service: AnyService): number | undefined {
    return this.read().amounts[service];
  }

  /** Counting must never break a transcription, so a log that cannot be written is only skipped. */
  recordGroqAudio(seconds: number): void {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    try {
      appendFileSync(this.groqLog, `${this.now().toISOString()} ${Math.max(seconds, GROQ_MIN_SECONDS).toFixed(2)}\n`, { mode: 0o600 });
    } catch {
      return;
    }
  }

  setPaid(service: AnyService, paid: boolean): void {
    this.change((stored, key) => {
      const month = stored.months[key] ?? Month.parse({});
      if (!paid) delete month.paid[service];
      else month.paid[service] ??= this.now().toISOString();
      stored.months[key] = month;
    });
  }

  setAmount(service: AnyService, usd: number | null): void {
    this.change((stored) => {
      if (usd === null) delete stored.amounts[service];
      else stored.amounts[service] = Math.round(usd * 100) / 100;
    });
  }

  private change(apply: (stored: z.infer<typeof Stored>, key: string) => void): void {
    const stored = this.read();
    apply(stored, monthKey(this.now(), this.timezone));
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(stored), { mode: 0o600 });
    renameSync(tmp, this.path);
  }

  private get groqLog(): string {
    return `${this.path}.groq.log`;
  }

  private groqMonth(key: string): { groqSeconds: number; groqRequests: number } {
    const month = { groqSeconds: 0, groqRequests: 0 };
    if (!existsSync(this.groqLog)) return month;
    for (const line of readFileSync(this.groqLog, "utf8").split("\n")) {
      const [at, seconds] = line.split(" ");
      const value = Number(seconds);
      if (!at || !Number.isFinite(value) || Number.isNaN(Date.parse(at)) || monthKey(new Date(at), this.timezone) !== key) continue;
      month.groqSeconds += value;
      month.groqRequests += 1;
    }
    return month;
  }

  /** A file that cannot be read is kept as `.bak` before anything new is written over it. */
  private read(): z.infer<typeof Stored> {
    if (!existsSync(this.path)) return Stored.parse({});
    try {
      const parsed = Stored.safeParse(JSON.parse(readFileSync(this.path, "utf8")));
      if (parsed.success) return parsed.data;
    } catch {
      // falls through to keep the damaged file
    }
    renameSync(this.path, `${this.path}.bak`);
    return Stored.parse({});
  }
}
