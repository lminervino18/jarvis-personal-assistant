import { expect, it } from "vitest";
import { openMigratedDatabase } from "../db/database.js";
import { providerCheckpoint } from "./provider-checkpoint.js";

it("transfers only verified effects from the interrupted turn", () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const now = new Date().toISOString();
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES (?, ?, ?)").run("conversation", now, now);
    db.prepare("INSERT INTO tool_executions (idempotency_key, tool, turn_id, result_json, created_at) VALUES (?, ?, ?, ?, ?)").run("key", "memory_update", "current", '{"ok":true}', now);
    db.prepare("INSERT INTO tool_executions (idempotency_key, tool, turn_id, result_json, created_at) VALUES (?, ?, ?, ?, ?)").run("other-key", "memory_update", "other", '{"secret":"other-turn"}', now);
    expect(providerCheckpoint(db, "current")).toContain("memory_update");
    expect(providerCheckpoint(db, "current")).not.toContain("other-turn");
    expect(providerCheckpoint(db, "missing")).toBeUndefined();
  } finally { db.close(); }
});

it("refuses a failover checkpoint that would omit completed effects", () => {
  const db = openMigratedDatabase(":memory:");
  try {
    const now = new Date().toISOString();
    const insert = db.prepare("INSERT INTO tool_executions (idempotency_key, tool, turn_id, result_json, created_at) VALUES (?, ?, ?, ?, ?)");
    for (let index = 0; index < 31; index++) insert.run(`effect-${index}`, "memory_update", "overflow", '{"ok":true}', now);
    expect(providerCheckpoint(db, "overflow")).toBeUndefined();
    for (let index = 0; index < 11; index++) insert.run(`large-${index}`, "memory_update", "large", JSON.stringify({ content: "x".repeat(2_000) }), now);
    expect(providerCheckpoint(db, "large")).toBeUndefined();
  } finally { db.close(); }
});
