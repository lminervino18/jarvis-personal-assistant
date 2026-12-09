import { randomUUID } from "node:crypto";
import type { Db } from "../db/database.js";

export type LeadKind = "job" | "invitation" | "message";
export type LeadStatus = "new" | "proposed" | "skipped";
export type LeadLanguage = "en" | "es";

export interface Lead {
  id: string;
  source: string;
  kind: LeadKind;
  url: string | null;
  title: string;
  summary: string;
  /** The request as the client wrote it, trimmed; third-party text. */
  details: string;
  budget: string | null;
  language: LeadLanguage;
  score: number;
  reason: string;
  proposal: string | null;
  status: LeadStatus;
  foundAt: string;
}

export type NewLead = Omit<Lead, "id" | "proposal" | "status" | "foundAt"> & { dedupeKey: string };

interface LeadRow {
  id: string;
  source: string;
  kind: LeadKind;
  url: string | null;
  title: string;
  summary: string;
  details: string;
  budget: string | null;
  language: LeadLanguage;
  score: number;
  reason: string;
  proposal: string | null;
  status: LeadStatus;
  found_at: string;
}

function toLead(row: LeadRow): Lead {
  return {
    id: row.id,
    source: row.source,
    kind: row.kind,
    url: row.url,
    title: row.title,
    summary: row.summary,
    details: row.details,
    budget: row.budget,
    language: row.language,
    score: row.score,
    reason: row.reason,
    proposal: row.proposal,
    status: row.status,
    foundAt: row.found_at,
  };
}

/** Work requests found for the owner, which inputs were already read, and which days got a digest. */
export class LeadStore {
  constructor(private readonly db: Db) {}

  unseen(keys: readonly string[]): Set<string> {
    const seen = this.db.prepare("SELECT 1 FROM lead_inputs_seen WHERE key = ?");
    return new Set(keys.filter((key) => !seen.get(key)));
  }

  markSeen(keys: readonly string[], now: Date): void {
    const mark = this.db.prepare("INSERT OR IGNORE INTO lead_inputs_seen (key, seen_at) VALUES (?, ?)");
    this.db.transaction(() => { for (const key of keys) mark.run(key, now.toISOString()); })();
  }

  /** Stores a request unless the same one was already found; returns it only when it is new. */
  add(lead: NewLead, now: Date): Lead | undefined {
    const id = randomUUID();
    const at = now.toISOString();
    const inserted = this.db
      .prepare(
        `INSERT OR IGNORE INTO leads (id, source, kind, dedupe_key, url, title, summary, details, budget, language, score, reason, status, found_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`,
      )
      .run(id, lead.source, lead.kind, lead.dedupeKey, lead.url, lead.title, lead.summary, lead.details, lead.budget, lead.language, lead.score, lead.reason, at, at);
    return inserted.changes ? this.get(id) : undefined;
  }

  get(id: string): Lead | undefined {
    const row = this.db.prepare("SELECT * FROM leads WHERE id = ?").get(id) as LeadRow | undefined;
    return row ? toLead(row) : undefined;
  }

  /** Jobs not yet in a digest, found after `since`, best first. */
  pendingJobs(since: Date): Lead[] {
    const rows = this.db
      .prepare("SELECT * FROM leads WHERE status = 'new' AND kind = 'job' AND found_at >= ? ORDER BY score DESC, found_at DESC")
      .all(since.toISOString()) as LeadRow[];
    return rows.map(toLead);
  }

  propose(id: string, proposal: string, now: Date): void {
    this.db.prepare("UPDATE leads SET status = 'proposed', proposal = ?, updated_at = ? WHERE id = ?").run(proposal, now.toISOString(), id);
  }

  /** Leaves out of the digest every job still new; old ones would otherwise come back every day. */
  skipPending(now: Date): number {
    return this.db.prepare("UPDATE leads SET status = 'skipped', updated_at = ? WHERE status = 'new' AND kind = 'job'").run(now.toISOString()).changes;
  }

  /** Forgets inputs read long ago, which no source returns any more, and requests left out long ago. */
  prune(now: Date): void {
    const day = 24 * 3_600_000;
    this.db.prepare("DELETE FROM lead_inputs_seen WHERE seen_at < ?").run(new Date(now.getTime() - 30 * day).toISOString());
    this.db.prepare("DELETE FROM leads WHERE status = 'skipped' AND updated_at < ?").run(new Date(now.getTime() - 90 * day).toISOString());
  }

  digestSent(day: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM lead_digests WHERE day = ?").get(day));
  }

  recordDigest(day: string, proposals: number, now: Date): void {
    this.db.prepare("INSERT OR IGNORE INTO lead_digests (day, sent_at, proposals) VALUES (?, ?, ?)").run(day, now.toISOString(), proposals);
  }
}
