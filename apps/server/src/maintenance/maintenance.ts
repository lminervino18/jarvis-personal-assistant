import { lstat, readdir, realpath, rm } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import type { Db } from "../db/database.js";
import { NOTIFICATION_TITLE } from "../push/notification.js";
import { Outbox } from "../worker/outbox.js";
import type { DiskUsage } from "../worker/disk-watch.js";
import { RULES, type RetentionPolicy, type RetentionRule, type Unknown } from "./retention.js";

const MAX_RUN_MS = 15 * 60_000;
const BATCH = 20;
const PAUSE_MS = 100;
const KEEP_RUNS = 60;
const MAX_LISTED = 300;
/** The daily run may start this many hours after its hour, if the worker was down at that moment. */
const START_WINDOW_HOURS = 3;
const GB = 1024 ** 3;

export type RunMode = "dry-run" | "run";

export interface MaintenanceSummary {
  mode: RunMode;
  diskBefore: { usedPercent: number; freeGb: number };
  diskAfter?: { usedPercent: number; freeGb: number };
  categories: Record<string, { items: number; bytes: number; skipped: number; errors: number }>;
  items: { category: string; path: string; reason: string; bytes: number }[];
  unknown: Unknown[];
  errors: string[];
  /** Items left for the next run because the time limit was reached. */
  pending: number;
  host?: string;
  durationMs: number;
}

export interface MaintenanceDeps {
  db: Db;
  workDb?: Db;
  dataDir: string;
  workDir?: string;
  policy: RetentionPolicy;
  timezone: string;
  disk: () => DiskUsage;
  /** Cleans Docker images, the build cache and the publish spool on the host; answers what it did. */
  host?: (dryRun: boolean) => Promise<string>;
  rules?: readonly RetentionRule[];
  log: { info(data: object, message: string): void; warn(data: object, message: string): void };
  now?: () => Date;
  pause?: (ms: number) => Promise<void>;
}

/** Date and hour in a time zone, the way the owner's clock shows them. */
export function localClock(now: Date, timezone: string): { date: string; hour: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) };
}

async function sizeOf(path: string): Promise<number> {
  const info = await lstat(path).catch(() => undefined);
  if (!info) return 0;
  if (!info.isDirectory()) return info.size;
  let total = 0;
  for (const name of await readdir(path).catch(() => [] as string[])) total += await sizeOf(join(path, name));
  return total;
}

/**
 * Deletes `path` only if it resolves strictly inside `root`, is not the root itself and is not a
 * symbolic link; nothing inside is followed. Answers the bytes it freed (or would free).
 */
export async function safeRemove(root: string, path: string, dryRun: boolean): Promise<number> {
  if (!root || root === sep || !path || path === sep) throw new Error("ruta vacía o raíz");
  const realRoot = await realpath(root);
  if (realRoot === sep) throw new Error("la carpeta permitida resuelve a la raíz");
  const info = await lstat(path);
  if (info.isSymbolicLink()) throw new Error("es un enlace simbólico");
  const target = await realpath(path);
  if (target === realRoot || !target.startsWith(realRoot + sep)) throw new Error("queda fuera de su carpeta permitida");
  const bytes = await sizeOf(target);
  if (!dryRun) await rm(target, { recursive: true, force: true });
  return bytes;
}

const percentOf = (usage: DiskUsage) => ({ usedPercent: Math.round(usage.ratio * 100), freeGb: Math.round((usage.freeBytes / GB) * 10) / 10 });

/**
 * The daily cleanup: every rule proposes expired artifacts, each is checked again and removed in
 * small batches, Docker and the publish spool are trimmed on the host, and what happened is kept
 * in `maintenance_runs`. It never touches databases, attachments, memory or active work.
 */
export class Maintenance {
  private running = false;
  private readonly now: () => Date;
  private readonly pause: (ms: number) => Promise<void>;

  constructor(private readonly deps: MaintenanceDeps) {
    this.now = deps.now ?? (() => new Date());
    this.pause = deps.pause ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    deps.db.prepare("UPDATE maintenance_runs SET status = 'failed', error = 'interrumpida por un reinicio del worker', finished_at = ? WHERE status = 'running'").run(this.now().toISOString());
  }

  /** Asks for a run outside the schedule; the next tick starts it. */
  request(mode: RunMode): number {
    const now = this.now();
    const result = this.deps.db
      .prepare("INSERT INTO maintenance_runs (trigger, mode, local_date, status, requested_at) VALUES ('manual', ?, ?, 'requested', ?)")
      .run(mode, localClock(now, this.deps.timezone).date, now.toISOString());
    return Number(result.lastInsertRowid);
  }

  /** Called on every worker cycle: starts a requested run, or the daily one at its hour. Never waits for it. */
  tick(): Promise<void> | undefined {
    if (this.running) return undefined;
    const now = this.now();
    const requested = this.deps.db.prepare("SELECT id, mode FROM maintenance_runs WHERE status = 'requested' ORDER BY id LIMIT 1").get() as { id: number; mode: RunMode } | undefined;
    if (requested) return this.execute(requested.id, requested.mode);
    if (!this.deps.policy.enabled) return undefined;
    const clock = localClock(now, this.deps.timezone);
    if (clock.hour < this.deps.policy.hour || clock.hour >= this.deps.policy.hour + START_WINDOW_HOURS) return undefined;
    const done = this.deps.db.prepare("SELECT 1 FROM maintenance_runs WHERE trigger = 'schedule' AND local_date = ?").get(clock.date);
    if (done) return undefined;
    const id = Number(
      this.deps.db.prepare("INSERT INTO maintenance_runs (trigger, mode, local_date, status, requested_at) VALUES ('schedule', 'run', ?, 'requested', ?)").run(clock.date, now.toISOString()).lastInsertRowid,
    );
    return this.execute(id, "run");
  }

  /** The next scheduled start, as an ISO instant. */
  nextRun(): string {
    const now = this.now();
    const clock = localClock(now, this.deps.timezone);
    const doneToday = this.deps.db.prepare("SELECT 1 FROM maintenance_runs WHERE trigger = 'schedule' AND local_date = ?").get(clock.date);
    for (let hours = 0; hours <= 48; hours += 1) {
      const candidate = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000 + hours * 3_600_000);
      const at = localClock(candidate, this.deps.timezone);
      if (at.hour === this.deps.policy.hour && candidate > now && !(doneToday && at.date === clock.date)) return candidate.toISOString();
    }
    return "";
  }

  private async execute(id: number, mode: RunMode): Promise<void> {
    this.running = true;
    const { db, log } = this.deps;
    const started = this.now();
    const claimed = db.prepare("UPDATE maintenance_runs SET status = 'running', started_at = ? WHERE id = ? AND status = 'requested'").run(started.toISOString(), id);
    if (claimed.changes === 0) {
      this.running = false;
      return;
    }
    const dryRun = mode === "dry-run";
    const summary: MaintenanceSummary = { mode, diskBefore: percentOf(this.deps.disk()), categories: {}, items: [], unknown: [], errors: [], pending: 0, durationMs: 0 };
    try {
      await this.clean(summary, dryRun, started);
      if (this.deps.host) {
        try {
          summary.host = await this.deps.host(dryRun);
        } catch (error) {
          summary.errors.push(`host: ${error instanceof Error ? error.message.slice(0, 300) : "error"}`);
        }
      }
      summary.diskAfter = percentOf(this.deps.disk());
      summary.durationMs = this.now().getTime() - started.getTime();
      const status = summary.errors.length ? "partial" : "done";
      db.prepare("UPDATE maintenance_runs SET status = ?, summary_json = ?, finished_at = ? WHERE id = ?").run(status, JSON.stringify(summary), this.now().toISOString(), id);
      const freed = Object.values(summary.categories).reduce((sum, category) => sum + category.bytes, 0);
      log.info({ id, mode, status, items: summary.items.length, freedMb: Math.round(freed / 1048576), pending: summary.pending, errors: summary.errors.length }, "maintenance finished");
    } catch (error) {
      const message = error instanceof Error ? error.message.slice(0, 400) : "error";
      db.prepare("UPDATE maintenance_runs SET status = 'failed', error = ?, summary_json = ?, finished_at = ? WHERE id = ?").run(message, JSON.stringify(summary), this.now().toISOString(), id);
      log.warn({ id, err: message }, "maintenance failed");
    } finally {
      db.prepare("DELETE FROM maintenance_runs WHERE id NOT IN (SELECT id FROM maintenance_runs ORDER BY id DESC LIMIT ?)").run(KEEP_RUNS);
      this.alertOnRepeatedFailures();
      this.running = false;
    }
  }

  private async clean(summary: MaintenanceSummary, dryRun: boolean, started: Date): Promise<void> {
    const context = { db: this.deps.db, ...(this.deps.workDb ? { workDb: this.deps.workDb } : {}), dataDir: this.deps.dataDir, ...(this.deps.workDir ? { workDir: this.deps.workDir } : {}), policy: this.deps.policy, now: started };
    for (const rule of this.deps.rules ?? RULES) {
      const tally = (summary.categories[rule.category] ??= { items: 0, bytes: 0, skipped: 0, errors: 0 });
      let found: Awaited<ReturnType<RetentionRule["scan"]>>;
      try {
        found = await rule.scan(context);
      } catch (error) {
        tally.errors += 1;
        summary.errors.push(`${rule.category}: ${error instanceof Error ? error.message.slice(0, 200) : "error"}`);
        continue;
      }
      summary.unknown.push(...found.unknown);
      for (const [index, candidate] of found.candidates.entries()) {
        if (this.now().getTime() - started.getTime() > MAX_RUN_MS) {
          summary.pending += found.candidates.length - index;
          break;
        }
        if (!candidate.stillExpired()) {
          tally.skipped += 1;
          continue;
        }
        try {
          const bytes = await safeRemove(candidate.root, candidate.path, dryRun);
          tally.items += 1;
          tally.bytes += bytes;
          if (summary.items.length < MAX_LISTED) summary.items.push({ category: rule.category, path: this.shown(candidate.path), reason: candidate.reason, bytes });
        } catch (error) {
          tally.errors += 1;
          summary.errors.push(`${this.shown(candidate.path)}: ${error instanceof Error ? error.message.slice(0, 200) : "error"}`);
        }
        if ((index + 1) % BATCH === 0) await this.pause(PAUSE_MS);
      }
    }
  }

  private shown(path: string): string {
    if (this.deps.workDir && path.startsWith(this.deps.workDir)) return join("work", relative(this.deps.workDir, path));
    return join("data", relative(this.deps.dataDir, path));
  }

  /** Two scheduled runs in a row that did not finish cleanly reach the owner once; a normal day stays silent. */
  private alertOnRepeatedFailures(): void {
    const last = this.deps.db.prepare("SELECT status, error, summary_json, local_date FROM maintenance_runs WHERE trigger = 'schedule' AND status NOT IN ('requested', 'running') ORDER BY id DESC LIMIT 2").all() as { status: string; error: string | null; summary_json: string | null; local_date: string }[];
    if (last.length < 2 || last.some((run) => run.status === "done")) return;
    const latest = last[0] as (typeof last)[number];
    const detail = latest.error ?? (JSON.parse(latest.summary_json ?? "{}") as Partial<MaintenanceSummary>).errors?.[0] ?? "sin detalle";
    const now = this.now();
    const key = `maintenance:${latest.local_date}`;
    new Outbox(this.deps.db).enqueue({ kind: "push", dedupeKey: `${key}:push`, payload: { title: NOTIFICATION_TITLE, category: "server", body: "La limpieza diaria del servidor falló dos veces seguidas.", tag: "maintenance", url: "/" } }, now);
    new Outbox(this.deps.db).enqueue({ kind: "chat_message", dedupeKey: `${key}:chat`, payload: { text: `La limpieza diaria del servidor no terminó bien dos días seguidos (${detail}). No se borró nada importante; revisalo con Construir o en docs/maintenance.md.`, cards: [] } }, now);
  }
}
