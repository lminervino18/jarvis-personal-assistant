import { expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { PendingTurnStore } from "./pending-turn-store.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const input = { id: "turn-1", conversationId: "conversation", text: "Continuá con el proyecto", inputMode: "text" as const, replyMode: "text" as const, attachments: ["attachment-1"], skipConfirmations: false, delivery: { kind: "whatsapp" as const, chatJid: "123@s.whatsapp.net" } };

it("keeps a failed request durably queued and recovers it after a process lease expires", () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const now = new Date("2026-12-03T10:00:00Z");
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("conversation", now.toISOString(), now.toISOString());
    const queue = new PendingTurnStore(db);
    expect(queue.enqueue(input, 30_000, "quota_exceeded", now)).toBe("queued");
    expect(queue.counts()).toEqual({ queued: 1, running: 0, blocked: 0 });
    expect(queue.claimDue(now)).toBeUndefined();
    const claimed = queue.claimDue(new Date(now.getTime() + 31_000));
    expect(claimed).toMatchObject({ id: "turn-1", text: input.text, attachments: input.attachments, delivery: input.delivery });
    expect(queue.status(input.id)).toBe("running");
    expect(queue.counts()).toEqual({ queued: 0, running: 1, blocked: 0 });
    const restarted = new PendingTurnStore(db);
    restarted.reconcile(new Date(now.getTime() + 11 * 60_000));
    expect(restarted.status(input.id)).toBe("queued");
    restarted.finish(input.id);
    expect(restarted.status(input.id)).toBeUndefined();
  } finally { db.close(); }
});

it("blocks automatic replay when a tool effect has an uncertain journal record", () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const now = new Date();
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("conversation", now.toISOString(), now.toISOString());
    db.prepare("INSERT INTO tool_executions (idempotency_key, tool, turn_id, result_json, created_at) VALUES (?, ?, ?, ?, ?)").run("key", "memory_update", input.id, '{"inProgress":true}', now.toISOString());
    const queue = new PendingTurnStore(db);
    expect(queue.enqueue(input, undefined, "quota_exceeded", now)).toBe("blocked");
    expect(queue.claimDue(new Date(now.getTime() + 120_000))).toBeUndefined();
  } finally { db.close(); }
});

it("blocks a queued retry if an effect becomes uncertain before its lease", () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const now = new Date();
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("conversation", now.toISOString(), now.toISOString());
    const queue = new PendingTurnStore(db);
    queue.enqueue(input, 10_000, "quota_exceeded", now);
    db.prepare("INSERT INTO tool_executions (idempotency_key, tool, turn_id, result_json, created_at) VALUES (?, ?, ?, ?, ?)").run("later", "memory_update", input.id, '{"inProgress":true}', now.toISOString());
    queue.reconcile(new Date(now.getTime() + 11_000));
    expect(queue.status(input.id)).toBe("blocked");
  } finally { db.close(); }
});

it("claims the next safe request when the oldest one has an uncertain effect", () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const now = new Date();
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("conversation", now.toISOString(), now.toISOString());
    const queue = new PendingTurnStore(db);
    queue.enqueue(input, 10_000, "quota_exceeded", now);
    queue.enqueue({ ...input, id: "turn-2" }, 10_000, "quota_exceeded", new Date(now.getTime() + 1));
    db.prepare("INSERT INTO tool_executions (idempotency_key, tool, turn_id, result_json, created_at) VALUES (?, ?, ?, ?, ?)").run("uncertain", "memory_update", input.id, '{"inProgress":true}', now.toISOString());
    expect(queue.claimDue(new Date(now.getTime() + 20_000))?.id).toBe("turn-2");
    expect(queue.status(input.id)).toBe("blocked");
  } finally { db.close(); }
});

it("retains a completed turn for post-crash delivery instead of replaying the model", () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const now = new Date("2026-12-03T10:00:00Z");
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("conversation", now.toISOString(), now.toISOString());
    db.prepare("INSERT INTO turns (id, conversation_id, input_mode, reply_mode, status, started_at) VALUES (?, ?, 'text', 'text', 'completed', ?)").run(input.id, "conversation", now.toISOString());
    const queue = new PendingTurnStore(db);
    queue.enqueue(input, 10_000, "quota_exceeded", now);
    expect(queue.claimDue(new Date(now.getTime() + 11_000))?.id).toBe(input.id);
    queue.reconcile(new Date(now.getTime() + 12_000));
    expect(queue.status(input.id)).toBe("queued");
    expect(queue.claimDue(new Date(now.getTime() + 12_000))?.id).toBe(input.id);
  } finally { db.close(); }
});

it("does not expire a completed answer awaiting WhatsApp delivery", () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const now = new Date("2026-12-03T10:00:00Z");
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("conversation", now.toISOString(), now.toISOString());
    const queue = new PendingTurnStore(db);
    queue.enqueue(input, 10_000, "quota_exceeded", now);
    db.prepare("INSERT INTO turns (id, conversation_id, input_mode, reply_mode, status, started_at) VALUES (?, ?, 'text', 'text', 'completed', ?)").run(input.id, "conversation", now.toISOString());
    const afterTtl = new Date(now.getTime() + 7 * 60 * 60_000);
    expect(queue.reconcile(afterTtl)).toEqual([]);
    expect(queue.status(input.id)).toBe("queued");
    expect(queue.claimDue(afterTtl)?.id).toBe(input.id);
  } finally { db.close(); }
});

it("marks stale instructions for review and reports expiration once", () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const now = new Date("2026-12-03T10:00:00Z");
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("conversation", now.toISOString(), now.toISOString());
    const queue = new PendingTurnStore(db);
    queue.enqueue(input, undefined, "quota_exceeded", now);
    const expired = queue.reconcile(new Date(now.getTime() + 7 * 60 * 60_000));
    expect(expired).toHaveLength(1);
    expect(expired[0]?.delivery).toEqual(input.delivery);
    expect(queue.status(input.id)).toBe("blocked");
    expect(queue.reconcile(new Date(now.getTime() + 8 * 60 * 60_000))).toEqual([]);
  } finally { db.close(); }
});

it("survives closing and reopening the SQLite database", () => {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-pending-turn-"));
  const path = join(dir, "jarvis.db");
  try {
    const now = new Date();
    const first = openMigratedDatabase(path);
    first.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("conversation", now.toISOString(), now.toISOString());
    new PendingTurnStore(first).enqueue(input, 10_000, "quota_exceeded", now);
    first.close();
    const restarted = openMigratedDatabase(path);
    try {
      const queue = new PendingTurnStore(restarted);
      expect(queue.status(input.id)).toBe("queued");
      expect(queue.claimDue(new Date(now.getTime() + 11_000))?.text).toBe(input.text);
    } finally { restarted.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
