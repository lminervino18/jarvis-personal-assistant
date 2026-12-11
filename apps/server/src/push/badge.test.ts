import { describe, expect, it } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { countPendingApprovals } from "./badge.js";

const NOW = new Date("2026-12-11T15:00:00.000Z");

describe("pending approvals badge", () => {
  it("counts open chat confirmations and approvals that hold a task", () => {
    const db = openMigratedDatabase(":memory:");
    db.prepare("INSERT INTO conversations (id, title, created_at, updated_at) VALUES ('c', 'c', ?, ?)").run(NOW.toISOString(), NOW.toISOString());
    const action = db.prepare(
      "INSERT INTO pending_actions (id, conversation_id, turn_id, tool, input_json, title, summary, details_json, status, created_at, expires_at) VALUES (?, 'c', 't', 'x', '{}', 't', 's', '{}', ?, ?, ?)",
    );
    action.run("open", "pending", NOW.toISOString(), "2026-12-11T16:00:00.000Z");
    action.run("expired", "pending", NOW.toISOString(), "2026-12-11T14:00:00.000Z");
    action.run("done", "executed", NOW.toISOString(), "2026-12-11T16:00:00.000Z");
    expect(countPendingApprovals(db, undefined, NOW)).toBe(1);

    const workDb = openMigratedDatabase(":memory:", workMigrations);
    const task = workDb.prepare("INSERT INTO tasks (id, ref, title, request, status, budget_usd, created_at, updated_at) VALUES (?, ?, 't', 'r', ?, 1, ?, ?)");
    const approval = workDb.prepare("INSERT INTO task_approvals (id, task_id, kind, description, status, requested_at) VALUES (?, ?, 'publish', 'd', 'pending', ?)");
    task.run("waiting", 1, "awaiting_owner", NOW.toISOString(), NOW.toISOString());
    task.run("gone", 2, "cancelled", NOW.toISOString(), NOW.toISOString());
    approval.run("a1", "waiting", NOW.toISOString());
    approval.run("a2", "gone", NOW.toISOString());
    expect(countPendingApprovals(db, workDb, NOW)).toBe(2);
  });
});
