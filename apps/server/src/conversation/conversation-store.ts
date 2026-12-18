import { randomUUID } from "node:crypto";
import { Card, type HistoryItem, type ReplyMode, type TurnStatus } from "@jarvis/contracts";
import type { Db } from "../db/database.js";

export interface ConversationRow {
  id: string;
  title: string | null;
  claude_session_id: string | null;
  session_turns: number;
  summary: string | null;
  summary_through_rid: number;
  updated_at: string;
}

interface MessageRow {
  id: string;
  turn_id: string | null;
  role: "user" | "assistant" | "system";
  content: string;
  cards_json: string;
  interrupted: number;
  created_at: string;
  rid: number;
}

export interface PendingMessage {
  rid: number;
  role: "user" | "assistant";
  text: string;
}

export interface TurnUsage {
  inputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
}

const SEED_MAX_MESSAGES = 60;
const SEED_MESSAGE_CHARS = 400;
const SEED_RECENT_MESSAGES = 4;
const SEED_RECENT_CHARS = 2500;

/** Shortens a message keeping its start and, above all, its end, where the open question usually is. */
function clipMiddle(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ");
  if (clean.length <= max) return clean;
  const head = Math.floor(max * 0.4);
  return `${clean.slice(0, head)} … ${clean.slice(clean.length - (max - head))}`;
}

/** A turn a restart cut, with the owner's message that opened it when there is one. */
export interface InterruptedTurn {
  id: string;
  conversationId: string;
  inputMode: ReplyMode;
  replyMode: ReplyMode;
  startedAt: string;
  channel: string | null;
  tainted: boolean;
  ownerText?: string;
  attachments: boolean;
  latest: boolean;
}

export interface TurnMetrics {
  sttMs?: number;
  firstTextMs?: number;
  firstAudioMs?: number;
  ackMs?: number;
  endpointReason?: string;
  endpointMs?: number;
  cancelReason?: string;
  heardMs?: number;
}

function parseCards(raw: string): Card[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) return [];
  return parsed.flatMap((item) => {
    const card = Card.safeParse(item);
    return card.success ? [card.data] : [];
  });
}

function toHistoryItem(row: MessageRow): HistoryItem {
  return {
    id: row.id,
    turnId: row.turn_id,
    role: row.role,
    text: row.content,
    at: row.created_at,
    interrupted: row.interrupted === 1,
    cards: parseCards(row.cards_json),
  };
}

/** Durable conversation state. The database, not Claude's session files, is the source of truth. */
export class ConversationStore {
  constructor(private readonly db: Db) {}

  create(now = new Date()): ConversationRow {
    const id = randomUUID();
    const at = now.toISOString();
    this.db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run(id, at, at);
    return this.get(id) as ConversationRow;
  }

  get(id: string): ConversationRow | undefined {
    return this.db.prepare("SELECT * FROM conversations WHERE id = ?").get(id) as ConversationRow | undefined;
  }

  /** The conversation the owner talks in: the app, the voice and the device, never a side channel. */
  latestActive(): ConversationRow | undefined {
    return this.db
      .prepare("SELECT * FROM conversations WHERE status = 'active' AND channel IS NULL ORDER BY updated_at DESC LIMIT 1")
      .get() as ConversationRow | undefined;
  }

  /** The owner's open conversations, the latest active first; never a side channel. */
  recentActive(limit: number): ConversationRow[] {
    return this.db
      .prepare("SELECT * FROM conversations WHERE status = 'active' AND channel IS NULL ORDER BY updated_at DESC LIMIT ?")
      .all(limit) as ConversationRow[];
  }

  /** The owner's conversation with this id while it is open, else the latest active one, else a new one. */
  ownerConversation(requestedId?: string): ConversationRow {
    const requested = requestedId
      ? (this.db.prepare("SELECT * FROM conversations WHERE id = ? AND status = 'active' AND channel IS NULL").get(requestedId) as ConversationRow | undefined)
      : undefined;
    return requested ?? this.latestActive() ?? this.create();
  }

  /** A conversation of its own for a side channel (WhatsApp), so what happens there never shows up in the owner's chat. */
  forChannel(channel: string, now = new Date()): ConversationRow {
    const existing = this.db.prepare("SELECT * FROM conversations WHERE channel = ? ORDER BY created_at LIMIT 1").get(channel) as ConversationRow | undefined;
    if (existing) return existing;
    const id = randomUUID();
    const at = now.toISOString();
    this.db.prepare("INSERT INTO conversations (id, channel, created_at, updated_at) VALUES (?, ?, ?, ?)").run(id, channel, at, at);
    return this.get(id) as ConversationRow;
  }

  resolveOrCreate(requestedId?: string): ConversationRow {
    return (requestedId && this.get(requestedId)) || this.latestActive() || this.create();
  }

  setSession(conversationId: string, sessionId: string | null, sessionTurns: number): void {
    this.db
      .prepare("UPDATE conversations SET claude_session_id = ?, session_turns = ?, updated_at = ? WHERE id = ?")
      .run(sessionId, sessionTurns, new Date().toISOString(), conversationId);
  }

  setSummary(conversationId: string, summary: string, throughRid: number): void {
    this.db
      .prepare("UPDATE conversations SET summary = ?, summary_through_rid = ? WHERE id = ?")
      .run(summary, throughRid, conversationId);
  }

  lastModelTurnEndedAt(conversationId: string): Date | undefined {
    const row = this.db
      .prepare("SELECT MAX(ended_at) AS at FROM turns WHERE conversation_id = ? AND claude_session_id IS NOT NULL")
      .get(conversationId) as { at: string | null };
    return row.at ? new Date(row.at) : undefined;
  }

  /** Owner and assistant messages not yet covered by the conversation summary, oldest first. */
  unsummarized(conversationId: string, excludeTurnId?: string): PendingMessage[] {
    const rows = this.db
      .prepare(
        `SELECT rid, role, content FROM messages
         WHERE conversation_id = ? AND rid > ? AND role != 'system' AND TRIM(content) != '' AND (? IS NULL OR turn_id IS NOT ?)
         ORDER BY rid`,
      )
      .all(
        conversationId,
        this.get(conversationId)?.summary_through_rid ?? 0,
        excludeTurnId ?? null,
        excludeTurnId ?? null,
      ) as { rid: number; role: "user" | "assistant"; content: string }[];
    return rows.map((row) => ({ rid: row.rid, role: row.role, text: row.content }));
  }

  recentOwnerRequests(conversationId: string, turnId: string, since: Date): string[] {
    const rows = this.db.prepare(`SELECT content FROM messages
      WHERE conversation_id = ? AND role = 'user' AND owner_authenticated = 1 AND created_at >= ?
        AND rid < COALESCE((SELECT MIN(rid) FROM messages WHERE conversation_id = ? AND turn_id = ?), 9223372036854775807)
      ORDER BY rid DESC LIMIT 8`).all(conversationId, since.toISOString(), conversationId, turnId) as { content: string }[];
    return rows.reverse().map(({ content }) => content);
  }

  /** The owner's own messages, newest first, from any chat and any date, that contain this text. */
  ownerMessagesWith(text: string): { content: string; createdAt: string }[] {
    return this.db.prepare(`SELECT content, created_at AS createdAt FROM messages
      WHERE role = 'user' AND owner_authenticated = 1 AND instr(content, ?) > 0
      ORDER BY rid DESC LIMIT 20`).all(text) as { content: string; createdAt: string }[];
  }

  lastAssistantReply(conversationId: string, turnId: string): string | undefined {
    const text = this.db.prepare(`SELECT content FROM messages
      WHERE conversation_id = ? AND role = 'assistant' AND turn_id IS NOT ?
        AND rid < COALESCE((SELECT MIN(rid) FROM messages WHERE conversation_id = ? AND turn_id = ?), 9223372036854775807)
      ORDER BY rid DESC LIMIT 1`).pluck().get(conversationId, turnId, conversationId, turnId) as string | undefined;
    return text?.slice(0, 1500);
  }

  authenticatedTurnText(conversationId: string, turnId: string): string | undefined {
    return this.db.prepare(`SELECT content FROM messages
      WHERE conversation_id = ? AND turn_id = ? AND role = 'user' AND owner_authenticated = 1
      ORDER BY rid LIMIT 1`).pluck().get(conversationId, turnId) as string | undefined;
  }

  setTitleIfEmpty(conversationId: string, title: string): void {
    this.db.prepare("UPDATE conversations SET title = ? WHERE id = ? AND title IS NULL").run(title.slice(0, 80), conversationId);
  }

  startTurn(input: { id: string; conversationId: string; inputMode: ReplyMode; replyMode: ReplyMode; sttMs?: number; thirdParty?: boolean }): void {
    this.db
      .prepare(
        `INSERT INTO turns (id, conversation_id, input_mode, reply_mode, status, started_at, stt_ms, tainted)
         VALUES (?, ?, ?, ?, 'running', ?, ?, ?)`,
      )
      .run(input.id, input.conversationId, input.inputMode, input.replyMode, new Date().toISOString(), input.sttMs ?? null, input.thirdParty ? 1 : 0);
  }

  /** Turns still running that started before `before`, outside the retry queue: a restart cut them. */
  interruptedTurns(before: Date): InterruptedTurn[] {
    const rows = this.db.prepare(`SELECT t.id, t.conversation_id, t.input_mode, t.reply_mode, t.started_at, t.tainted, c.channel, m.content, m.cards_json,
        NOT EXISTS (SELECT 1 FROM turns later WHERE later.conversation_id = t.conversation_id AND later.started_at > t.started_at) AS latest
      FROM turns t JOIN conversations c ON c.id = t.conversation_id
      LEFT JOIN messages m ON m.rid = (SELECT rid FROM messages WHERE turn_id = t.id AND role = 'user' AND owner_authenticated = 1 ORDER BY rid LIMIT 1)
      WHERE t.status = 'running' AND t.ended_at IS NULL AND t.started_at < ? AND t.id NOT IN (SELECT id FROM pending_ai_turns)
      ORDER BY t.started_at`).all(before.toISOString()) as {
        id: string; conversation_id: string; input_mode: ReplyMode; reply_mode: ReplyMode; started_at: string; tainted: number;
        channel: string | null; content: string | null; cards_json: string | null; latest: number;
      }[];
    return rows.map((row) => ({
      id: row.id, conversationId: row.conversation_id, inputMode: row.input_mode, replyMode: row.reply_mode, startedAt: row.started_at,
      channel: row.channel, tainted: row.tainted === 1, ...(row.content === null ? {} : { ownerText: row.content }),
      attachments: row.cards_json !== null && parseCards(row.cards_json).length > 0, latest: row.latest === 1,
    }));
  }

  /** Reopen a durable turn after provider failure or a crash before finishTurn. */
  restartPendingTurn(turnId: string): boolean {
    return this.db.prepare("UPDATE turns SET status = 'running', error_code = NULL, ended_at = NULL WHERE id = ? AND status IN ('failed', 'running')").run(turnId).changes === 1;
  }

  finishTurn(
    turnId: string,
    outcome: { status: TurnStatus; errorCode?: string; sessionId?: string; tainted: boolean; usedTools: boolean; usage?: TurnUsage },
    metrics: TurnMetrics,
  ): void {
    this.db
      .prepare(
        `UPDATE turns SET status = ?, error_code = ?, claude_session_id = ?, tainted = ?, used_tools = ?, ended_at = ?,
           first_text_ms = ?, first_audio_ms = ?, input_tokens = ?, cache_read_tokens = ?, cache_creation_tokens = ?, output_tokens = ?,
           ack_ms = ?, endpoint_reason = ?, endpoint_ms = ?, cancel_reason = ?, heard_ms = ?
         WHERE id = ?`,
      )
      .run(
        outcome.status,
        outcome.errorCode ?? null,
        outcome.sessionId ?? null,
        outcome.tainted ? 1 : 0,
        outcome.usedTools ? 1 : 0,
        new Date().toISOString(),
        metrics.firstTextMs ?? null,
        metrics.firstAudioMs ?? null,
        outcome.usage?.inputTokens ?? null,
        outcome.usage?.cacheReadTokens ?? null,
        outcome.usage?.cacheCreationTokens ?? null,
        outcome.usage?.outputTokens ?? null,
        metrics.ackMs ?? null,
        metrics.endpointReason ?? null,
        metrics.endpointMs ?? null,
        metrics.cancelReason ?? null,
        metrics.heardMs ?? null,
        turnId,
      );
  }

  wasTainted(turnId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM turns WHERE id = ? AND tainted = 1").get(turnId);
  }

  getTurn(turnId: string): { conversationId: string; status: TurnStatus } | undefined {
    const row = this.db.prepare("SELECT conversation_id, status FROM turns WHERE id = ?").get(turnId) as
      | { conversation_id: string; status: TurnStatus }
      | undefined;
    return row ? { conversationId: row.conversation_id, status: row.status } : undefined;
  }

  turnMessages(turnId: string): HistoryItem[] {
    return (this.db.prepare("SELECT * FROM messages WHERE turn_id = ? ORDER BY rid").all(turnId) as MessageRow[]).map(toHistoryItem);
  }

  markInterrupted(messageId: string): void {
    this.db.prepare("UPDATE messages SET interrupted = 1 WHERE id = ?").run(messageId);
  }

  recordClientMetrics(turnId: string, firstAudioMs?: number, firstTextMs?: number): void {
    this.db
      .prepare(
        "UPDATE turns SET client_first_audio_ms = COALESCE(?, client_first_audio_ms), client_first_text_ms = COALESCE(?, client_first_text_ms) WHERE id = ?",
      )
      .run(firstAudioMs ?? null, firstTextMs ?? null, turnId);
  }

  appendMessage(input: {
    conversationId: string;
    turnId: string | null;
    role: "user" | "assistant" | "system";
    content: string;
    ownerAuthenticated?: boolean;
    cards?: Card[];
    interrupted?: boolean;
  }): HistoryItem {
    const id = randomUUID();
    const at = new Date().toISOString();
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO messages (id, conversation_id, turn_id, role, content, cards_json, interrupted, created_at, owner_authenticated)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.conversationId,
          input.turnId,
          input.role,
          input.content,
          JSON.stringify(input.cards ?? []),
          input.interrupted ? 1 : 0,
          at,
          input.role === "user" && input.ownerAuthenticated ? 1 : 0,
        );
      this.db.prepare("UPDATE conversations SET updated_at = ? WHERE id = ?").run(at, input.conversationId);
    })();
    return { id, turnId: input.turnId, role: input.role, text: input.content, at, interrupted: input.interrupted ?? false, cards: input.cards ?? [] };
  }

  history(conversationId: string, limit: number, beforeMessageId?: string): { items: HistoryItem[]; hasMore: boolean } {
    const before = beforeMessageId
      ? (this.db.prepare("SELECT rid FROM messages WHERE id = ?").get(beforeMessageId) as { rid: number } | undefined)?.rid
      : undefined;
    const rows = this.db
      .prepare(
        `SELECT * FROM messages WHERE conversation_id = ? AND (? IS NULL OR rid < ?) ORDER BY rid DESC LIMIT ?`,
      )
      .all(conversationId, before ?? null, before ?? null, limit + 1) as MessageRow[];
    const hasMore = rows.length > limit;
    return { items: rows.slice(0, limit).reverse().map(toHistoryItem), hasMore };
  }

  /** The summary plus the messages it does not cover, rendered as plain text to seed a fresh Claude session. */
  seedContext(conversationId: string, ownerName: string, excludeTurnId?: string): string | undefined {
    const messages = this.unsummarized(conversationId, excludeTurnId).slice(-SEED_MAX_MESSAGES);
    const lines = messages.map((message, index) => {
      const limit = index >= messages.length - SEED_RECENT_MESSAGES ? SEED_RECENT_CHARS : SEED_MESSAGE_CHARS;
      return `${message.role === "user" ? ownerName : "J.A.R.V.IS"}: ${clipMiddle(message.text, limit)}`;
    });
    const summary = this.get(conversationId)?.summary;
    const parts = [summary ? `Resumen previo: ${summary}` : "", ...lines].filter(Boolean);
    return parts.length ? parts.join("\n") : undefined;
  }
}
