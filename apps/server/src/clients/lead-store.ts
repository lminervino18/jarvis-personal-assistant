import { randomUUID } from "node:crypto";
import type { Db } from "../db/database.js";

export type LeadKind = "job" | "invitation" | "message";
/** new and proposed are possible clients; sent to paid follow the work; lost and skipped are out of the board. */
export type LeadStatus = "new" | "proposed" | "sent" | "meeting" | "building" | "delivered" | "paid" | "lost" | "skipped";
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
  amountUsd: number | null;
  meetingEventId: string | null;
  paidAt: string | null;
  /** Where the request asks for applications by mail, checked against its own text. */
  contactEmail: string | null;
  emailedAt: string | null;
  repliedAt: string | null;
  /** Date of the newest client mail JARVIS already answered or passed on. */
  handledThrough: string | null;
  autoReplies: number;
  /** When JARVIS handed the conversation to the owner; from then on it stays out of it. */
  ownerNeededAt: string | null;
  foundAt: string;
  updatedAt: string;
}

export type NewLead = Omit<Lead, "id" | "proposal" | "status" | "amountUsd" | "meetingEventId" | "paidAt" | "contactEmail" | "emailedAt" | "repliedAt" | "handledThrough" | "autoReplies" | "ownerNeededAt" | "foundAt" | "updatedAt"> & {
  dedupeKey: string;
  contactEmail?: string | null;
};

/** A move on the board: the new status, and what goes with it. */
export interface LeadMove {
  status: Exclude<LeadStatus, "skipped">;
  amountUsd?: number;
  meetingEventId?: string;
}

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
  amount_usd: number | null;
  meeting_event_id: string | null;
  paid_at: string | null;
  contact_email: string | null;
  emailed_at: string | null;
  replied_at: string | null;
  handled_through: string | null;
  auto_replies: number;
  owner_needed_at: string | null;
  found_at: string;
  updated_at: string;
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
    amountUsd: row.amount_usd,
    meetingEventId: row.meeting_event_id,
    paidAt: row.paid_at,
    contactEmail: row.contact_email,
    emailedAt: row.emailed_at,
    repliedAt: row.replied_at,
    handledThrough: row.handled_through,
    autoReplies: row.auto_replies,
    ownerNeededAt: row.owner_needed_at,
    foundAt: row.found_at,
    updatedAt: row.updated_at,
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
        `INSERT OR IGNORE INTO leads (id, source, kind, dedupe_key, url, title, summary, details, budget, language, score, reason, contact_email, status, found_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`,
      )
      .run(id, lead.source, lead.kind, lead.dedupeKey, lead.url, lead.title, lead.summary, lead.details, lead.budget, lead.language, lead.score, lead.reason, lead.contactEmail ?? null, at, at);
    return inserted.changes ? this.get(id) : undefined;
  }

  get(id: string): Lead | undefined {
    const row = this.db.prepare("SELECT * FROM leads WHERE id = ?").get(id) as LeadRow | undefined;
    return row ? toLead(row) : undefined;
  }

  byDedupeKey(dedupeKey: string): Lead | undefined {
    const row = this.db.prepare("SELECT * FROM leads WHERE dedupe_key = ?").get(dedupeKey) as LeadRow | undefined;
    return row ? toLead(row) : undefined;
  }

  /**
   * A client wrote again in a conversation already on the board: the card takes the new message and, unless
   * the work is under way, goes back to the possible clients.
   */
  reopen(id: string, message: { summary: string; details: string }, now: Date): Lead | undefined {
    const at = now.toISOString();
    this.db
      .prepare(
        `UPDATE leads SET summary = @summary, details = @details, updated_at = @at,
           found_at = CASE WHEN status IN ('new', 'proposed', 'sent', 'lost') THEN @at ELSE found_at END,
           status = CASE WHEN status IN ('new', 'proposed', 'sent', 'lost') THEN 'new' ELSE status END
         WHERE id = @id AND status != 'skipped'`,
      )
      .run({ ...message, at, id });
    return this.get(id);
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

  /**
   * The board: proposals and client messages since `since`, and everything the owner is working on or was
   * paid for. Requests left out, lost, or never acted on before `since` are not on it.
   */
  board(since: Date): Lead[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM leads
         WHERE status IN ('sent', 'meeting', 'building', 'delivered', 'paid')
            OR (status = 'proposed' AND updated_at >= @since)
            OR (status = 'new' AND kind != 'job' AND found_at >= @since)
         ORDER BY updated_at DESC`,
      )
      .all({ since: since.toISOString() }) as LeadRow[];
    return rows.map(toLead);
  }

  setProposal(id: string, proposal: string, now: Date): Lead | undefined {
    this.db.prepare("UPDATE leads SET proposal = ?, updated_at = ? WHERE id = ? AND status != 'skipped'").run(proposal, now.toISOString(), id);
    return this.get(id);
  }

  /** Moves a request on the board, keeping an agreed amount; being paid records when, and leaving «paid» forgets it. */
  move(id: string, move: LeadMove, now: Date): Lead | undefined {
    const at = now.toISOString();
    const paid = move.status === "paid";
    this.db
      .prepare(
        `UPDATE leads SET status = @status, updated_at = @at,
           amount_usd = COALESCE(@amount, amount_usd),
           paid_at = CASE WHEN @paid THEN COALESCE(paid_at, @at) ELSE NULL END,
           meeting_event_id = COALESCE(@event, meeting_event_id)
         WHERE id = @id`,
      )
      .run({ id, status: move.status, at, paid: paid ? 1 : 0, amount: move.amountUsd ?? null, event: move.meetingEventId ?? null });
    return this.get(id);
  }

  /** Claims a request's application mail before it goes out, so it is sent once; false when it already was. */
  reserveEmail(id: string, now: Date): boolean {
    const at = now.toISOString();
    return this.db.prepare("UPDATE leads SET status = 'sent', emailed_at = ?, updated_at = ? WHERE id = ? AND emailed_at IS NULL AND contact_email IS NOT NULL").run(at, at, id).changes === 1;
  }

  /** Gives the claim back when the mail could not go out: the request is a proposal for the owner again. */
  releaseEmail(id: string, now: Date): void {
    this.db.prepare("UPDATE leads SET status = 'proposed', emailed_at = NULL, updated_at = ? WHERE id = ?").run(now.toISOString(), id);
  }

  /** Mail conversations JARVIS still runs: emailed after `since`, still open on the board, not handed to the owner. */
  conversations(since: Date): Lead[] {
    const rows = this.db
      .prepare("SELECT * FROM leads WHERE emailed_at >= ? AND contact_email IS NOT NULL AND owner_needed_at IS NULL AND status IN ('sent', 'meeting', 'building') ORDER BY emailed_at")
      .all(since.toISOString()) as LeadRow[];
    return rows.map(toLead);
  }

  /** Claims a client mail before it is answered, so it is handled once; false when another pass already did. */
  claimMessage(id: string, through: string, previous: string | null, now: Date): boolean {
    const at = now.toISOString();
    return this.db
      .prepare("UPDATE leads SET handled_through = ?, replied_at = COALESCE(replied_at, ?), updated_at = ? WHERE id = ? AND handled_through IS ?")
      .run(through, at, at, id, previous).changes === 1;
  }

  /** Gives a claimed mail back when it could not be handled, so the next pass tries again. */
  releaseMessage(id: string, previous: string | null): void {
    this.db.prepare("UPDATE leads SET handled_through = ? WHERE id = ?").run(previous, id);
  }

  countReply(id: string, now: Date): void {
    this.db.prepare("UPDATE leads SET auto_replies = auto_replies + 1, updated_at = ? WHERE id = ?").run(now.toISOString(), id);
  }

  /** Hands the conversation to the owner: JARVIS answers it no more. */
  needOwner(id: string, now: Date): void {
    this.db.prepare("UPDATE leads SET owner_needed_at = COALESCE(owner_needed_at, ?), updated_at = ? WHERE id = ?").run(now.toISOString(), now.toISOString(), id);
  }

  /** The agenda events that are meetings with a client. */
  meetingEventIds(): Set<string> {
    const rows = this.db.prepare("SELECT meeting_event_id AS id FROM leads WHERE meeting_event_id IS NOT NULL").all() as { id: string }[];
    return new Set(rows.map((row) => row.id));
  }

  /** What the owner was paid from `since` on, in whole dollars. */
  paidSince(since: Date): number {
    const row = this.db.prepare("SELECT COALESCE(SUM(amount_usd), 0) AS total FROM leads WHERE status = 'paid' AND paid_at >= ?").get(since.toISOString()) as { total: number };
    return row.total;
  }

  /** Forgets inputs read long ago, which no source returns any more, and requests nobody acted on in three months. */
  prune(now: Date): void {
    const day = 24 * 3_600_000;
    this.db.prepare("DELETE FROM lead_inputs_seen WHERE seen_at < ?").run(new Date(now.getTime() - 30 * day).toISOString());
    this.db.prepare("DELETE FROM leads WHERE status IN ('skipped', 'proposed', 'lost') AND updated_at < ?").run(new Date(now.getTime() - 90 * day).toISOString());
  }

  digestSent(day: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM lead_digests WHERE day = ?").get(day));
  }

  recordDigest(day: string, proposals: number, now: Date): void {
    this.db.prepare("INSERT OR IGNORE INTO lead_digests (day, sent_at, proposals) VALUES (?, ?, ?)").run(day, now.toISOString(), proposals);
  }
}
