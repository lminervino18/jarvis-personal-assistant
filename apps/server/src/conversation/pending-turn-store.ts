import type { ReplyMode } from "@jarvis/contracts";
import type { Db } from "../db/database.js";

export interface PendingTurn {
  id: string;
  conversationId: string;
  text: string;
  inputMode: ReplyMode;
  replyMode: ReplyMode;
  attachments: string[];
  thirdParty?: boolean;
  phoneShareText?: string;
  delivery?: { kind: "whatsapp"; chatJid: string };
  attempts: number;
}

const TTL_MS = 6 * 60 * 60_000;
const LEASE_MS = 10 * 60_000;

interface Row {
  id: string; conversation_id: string; text: string; input_mode: ReplyMode; reply_mode: ReplyMode;
  attachments_json: string; phone_share_text: string | null; third_party: number; delivery_json: string | null; attempts: number;
}

const unpack = (row: Row): PendingTurn => ({
  id: row.id, conversationId: row.conversation_id, text: row.text,
  inputMode: row.input_mode, replyMode: row.reply_mode,
  attachments: JSON.parse(row.attachments_json) as string[],
  ...(row.third_party ? { thirdParty: true, phoneShareText: row.phone_share_text ?? undefined } : {}),
  ...(row.delivery_json ? { delivery: JSON.parse(row.delivery_json) as PendingTurn["delivery"] } : {}),
  attempts: row.attempts,
});

/** Durable inbox for turns paused only by provider capacity/auth/availability. */
export class PendingTurnStore {
  constructor(private readonly db: Db) {}

  hasUncertainEffect(turnId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM tool_executions WHERE turn_id = ? AND result_json = '{\"inProgress\":true}' LIMIT 1").get(turnId);
  }

  enqueue(input: Omit<PendingTurn, "attempts">, retryAfterMs: number | undefined, reason: string, now = new Date()): "queued" | "blocked" {
    const existing = this.status(input.id);
    if (existing === "blocked") return "blocked";
    const uncertain = this.hasUncertainEffect(input.id);
    const status = uncertain ? "blocked" : "queued";
    const at = now.toISOString();
    const retry = new Date(now.getTime() + Math.max(10_000, retryAfterMs ?? 60_000)).toISOString();
    const expires = new Date(now.getTime() + TTL_MS).toISOString();
    this.db.prepare(`INSERT INTO pending_ai_turns
      (id, conversation_id, text, input_mode, reply_mode, attachments_json, third_party, phone_share_text, delivery_json, created_at, next_attempt_at, expires_at, status, last_error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET next_attempt_at=excluded.next_attempt_at, status=excluded.status, lease_until=NULL,
        attempts=pending_ai_turns.attempts+1, last_error=excluded.last_error`)
      .run(input.id, input.conversationId, input.text, input.inputMode, input.replyMode, JSON.stringify(input.attachments), input.thirdParty ? 1 : 0, input.phoneShareText ?? null, input.delivery ? JSON.stringify(input.delivery) : null, at, retry, expires, status, reason.slice(0, 100));
    return status;
  }

  status(id: string): "queued" | "running" | "blocked" | undefined {
    return (this.db.prepare("SELECT status FROM pending_ai_turns WHERE id = ?").get(id) as { status: "queued" | "running" | "blocked" } | undefined)?.status;
  }

  counts(): { queued: number; running: number; blocked: number } {
    const rows = this.db.prepare("SELECT status, count(*) AS count FROM pending_ai_turns GROUP BY status").all() as { status: "queued" | "running" | "blocked"; count: number }[];
    const counts = { queued: 0, running: 0, blocked: 0 };
    for (const row of rows) counts[row.status] = row.count;
    return counts;
  }

  /** Reclaim a lease only after checking for completed turns and uncertain external effects. */
  reconcile(now = new Date()): PendingTurn[] {
    // A completed model turn may still need a WhatsApp outbox delivery. Keep its
    // durable row until that delivery is enqueued with a stable id.
    this.db.prepare("UPDATE pending_ai_turns SET status = 'queued', next_attempt_at = ?, lease_until = NULL WHERE status = 'running' AND id IN (SELECT id FROM turns WHERE status = 'completed')").run(now.toISOString());
    const stale = this.db.prepare("SELECT id FROM pending_ai_turns WHERE status = 'running' AND lease_until <= ?").all(now.toISOString()) as { id: string }[];
    for (const row of stale) this.db.prepare("UPDATE pending_ai_turns SET status = ?, lease_until = NULL, next_attempt_at = ? WHERE id = ?")
      .run(this.hasUncertainEffect(row.id) ? "blocked" : "queued", now.toISOString(), row.id);
    const uncertainQueued = this.db.prepare("SELECT id FROM pending_ai_turns WHERE status = 'queued' AND id IN (SELECT turn_id FROM tool_executions WHERE result_json = '{\"inProgress\":true}')").all() as { id: string }[];
    for (const row of uncertainQueued) this.block(row.id, "uncertain external effect");
    // The TTL protects against executing stale instructions, not against
    // delivering an answer that has already finished. Keep completed turns
    // retryable until their outbox delivery succeeds.
    const expired = this.db.prepare("SELECT * FROM pending_ai_turns WHERE status = 'queued' AND expires_at <= ? AND id NOT IN (SELECT id FROM turns WHERE status = 'completed')").all(now.toISOString()) as Row[];
    this.db.prepare("UPDATE pending_ai_turns SET status = 'blocked', last_error = 'expired' WHERE status = 'queued' AND expires_at <= ? AND id NOT IN (SELECT id FROM turns WHERE status = 'completed')").run(now.toISOString());
    return expired.map(unpack);
  }

  claimDue(now = new Date()): PendingTurn | undefined {
    return this.db.transaction(() => {
      for (;;) {
        const row = this.db.prepare("SELECT * FROM pending_ai_turns WHERE status = 'queued' AND next_attempt_at <= ? AND (expires_at > ? OR id IN (SELECT id FROM turns WHERE status = 'completed')) ORDER BY next_attempt_at, created_at LIMIT 1").get(now.toISOString(), now.toISOString()) as Row | undefined;
        if (!row) return undefined;
        if (this.hasUncertainEffect(row.id)) { this.block(row.id, "uncertain external effect"); continue; }
        const claimed = this.db.prepare("UPDATE pending_ai_turns SET status = 'running', lease_until = ? WHERE id = ? AND status = 'queued'")
          .run(new Date(now.getTime() + LEASE_MS).toISOString(), row.id);
        if (claimed.changes) return unpack(row);
      }
    }).immediate();
  }

  finish(id: string): void { this.db.prepare("DELETE FROM pending_ai_turns WHERE id = ?").run(id); }
  defer(id: string, delayMs: number, now = new Date()): void { this.db.prepare("UPDATE pending_ai_turns SET status = 'queued', next_attempt_at = ?, lease_until = NULL WHERE id = ? AND status = 'running'").run(new Date(now.getTime() + delayMs).toISOString(), id); }
  block(id: string, reason: string): void { this.db.prepare("UPDATE pending_ai_turns SET status = 'blocked', lease_until = NULL, last_error = ? WHERE id = ?").run(reason.slice(0, 100), id); }
}
