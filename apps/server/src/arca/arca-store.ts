import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { ArcaLockTimeoutError, type ArcaLockOptions, type ArcaStore } from "facturas";
import type { Db } from "../db/database.js";

const LEASE_MS = 60_000;
const POLL_MS = 50;

/**
 * The SDK's durable store on the server database: WSAA tickets (the SDK encrypts them), the
 * reservations that keep a retry from issuing twice, and a lease lock that expires if the
 * process dies.
 */
export class SqliteArcaStore implements ArcaStore {
  constructor(
    private readonly db: Db,
    private readonly leaseMs = LEASE_MS,
  ) {}

  async get(key: string): Promise<string | null> {
    const value = this.db.prepare("SELECT value FROM arca_store WHERE key = ?").pluck().get(key) as string | undefined;
    return value ?? null;
  }

  async set(key: string, value: string): Promise<void> {
    this.db
      .prepare("INSERT INTO arca_store (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
      .run(key, value, new Date().toISOString());
  }

  async add(key: string, value: string): Promise<boolean> {
    return this.db.prepare("INSERT OR IGNORE INTO arca_store (key, value, updated_at) VALUES (?, ?, ?)").run(key, value, new Date().toISOString()).changes === 1;
  }

  async delete(key: string): Promise<void> {
    this.db.prepare("DELETE FROM arca_store WHERE key = ?").run(key);
  }

  async withLock<T>(key: string, fn: () => Promise<T>, options: ArcaLockOptions = {}): Promise<T> {
    const owner = randomUUID();
    const deadline = Date.now() + 2 * this.leaseMs;
    while (!this.acquire(key, owner)) {
      if (options.signal?.aborted) throw new ArcaLockTimeoutError("Stopped waiting for the ARCA lock.", { reason: "aborted" });
      if (Date.now() >= deadline) throw new ArcaLockTimeoutError("The ARCA lock stayed held.", { reason: "held" });
      await sleep(POLL_MS);
    }
    const renewal = setInterval(() => this.renew(key, owner), this.leaseMs / 3);
    renewal.unref();
    try {
      return await fn();
    } finally {
      clearInterval(renewal);
      this.db.prepare("DELETE FROM arca_locks WHERE key = ? AND owner = ?").run(key, owner);
    }
  }

  private acquire(key: string, owner: string): boolean {
    const now = Date.now();
    return (
      this.db
        .prepare(
          "INSERT INTO arca_locks (key, owner, expires_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET owner = excluded.owner, expires_at = excluded.expires_at WHERE arca_locks.expires_at <= ?",
        )
        .run(key, owner, now + this.leaseMs, now).changes === 1
    );
  }

  private renew(key: string, owner: string): void {
    this.db.prepare("UPDATE arca_locks SET expires_at = ? WHERE key = ? AND owner = ?").run(Date.now() + this.leaseMs, key, owner);
  }
}
