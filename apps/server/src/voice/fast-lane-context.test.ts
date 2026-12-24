import { describe, expect, it } from "vitest";
import { ConversationStore } from "../conversation/conversation-store.js";
import { openMigratedDatabase } from "../db/database.js";
import { fastLaneContext } from "./fast-lane-context.js";

describe("fast lane context", () => {
  it("only serves a turn spoken and answered by voice, never chat", () => {
    const db = openMigratedDatabase(":memory:");
    const store = new ConversationStore(db);
    const at = new Date().toISOString();
    db.prepare("INSERT INTO conversations (id, created_at, updated_at) VALUES ('c', ?, ?)").run(at, at);
    const turn = db.prepare("INSERT INTO turns (id, conversation_id, input_mode, reply_mode, status, started_at) VALUES (?, 'c', ?, ?, 'running', ?)");
    turn.run("call", "voice", "voice", at);
    turn.run("typed", "text", "voice", at);
    turn.run("read", "text", "text", at);
    const context = fastLaneContext(db, store, "Lorenzo");
    expect(context("c", "call")).toBe("");
    expect(context("c", "typed")).toBeUndefined();
    expect(context("c", "read")).toBeUndefined();
  });
});
