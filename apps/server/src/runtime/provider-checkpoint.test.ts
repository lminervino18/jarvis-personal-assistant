import { expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { providerCheckpoint } from "./provider-checkpoint.js";

it("transfers only verified effects and pending confirmations from the interrupted turn", () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const now = new Date().toISOString();
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("conversation", now, now);
    db.prepare("INSERT INTO tool_executions (idempotency_key, tool, turn_id, result_json, created_at) VALUES (?, ?, ?, ?, ?)").run("key", "memory_update", "current", '{"ok":true}', now);
    db.prepare("INSERT INTO tool_executions (idempotency_key, tool, turn_id, result_json, created_at) VALUES (?, ?, ?, ?, ?)").run("other-key", "memory_update", "other", '{"secret":"other-turn"}', now);
    db.prepare("INSERT INTO pending_actions (id, conversation_id, turn_id, tool, input_json, title, summary, details_json, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)").run("confirm-1", "conversation", "current", "whatsapp_send", "{}", "Enviar", "Mensaje pendiente", "[]", now, new Date(Date.now() + 60_000).toISOString());
    expect(providerCheckpoint(db, "current")).toContain("memory_update");
    expect(providerCheckpoint(db, "current")).toContain("confirm-1");
    expect(providerCheckpoint(db, "current")).not.toContain("other-turn");
    expect(providerCheckpoint(db, "missing")).toBeUndefined();
  } finally { db.close(); }
});
