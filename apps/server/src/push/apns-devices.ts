import { randomUUID } from "node:crypto";
import type { Db } from "../db/database.js";

export type ApnsEnvironment = "sandbox" | "production";

export interface ApnsDeviceInput {
  token: string;
  environment: ApnsEnvironment;
  appVersion?: string;
}

export interface StoredApnsDevice {
  id: string;
  token: string;
  environment: ApnsEnvironment;
}

/** Devices where the native iPhone app asked Apple for notifications. */
export class ApnsDeviceStore {
  constructor(private readonly db: Db) {}

  /** Stores the token, or refreshes it when the app registers again. Returns whether the token was new. */
  save(device: ApnsDeviceInput, now = new Date()): boolean {
    const known = this.db.prepare("SELECT 1 FROM apns_devices WHERE token = ?").get(device.token) !== undefined;
    this.db
      .prepare(
        `INSERT INTO apns_devices (id, token, environment, app_version, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(token) DO UPDATE SET environment = excluded.environment, app_version = excluded.app_version, failure_count = 0`,
      )
      .run(randomUUID(), device.token, device.environment, device.appVersion ?? null, now.toISOString());
    return !known;
  }

  list(): StoredApnsDevice[] {
    return this.db.prepare("SELECT id, token, environment FROM apns_devices ORDER BY created_at, id").all() as StoredApnsDevice[];
  }

  remove(id: string): void {
    this.db.prepare("DELETE FROM apns_devices WHERE id = ?").run(id);
  }

  recordSuccess(id: string, now: Date): void {
    this.db.prepare("UPDATE apns_devices SET last_success_at = ?, failure_count = 0 WHERE id = ?").run(now.toISOString(), id);
  }

  recordFailure(id: string): void {
    this.db.prepare("UPDATE apns_devices SET failure_count = failure_count + 1 WHERE id = ?").run(id);
  }
}
