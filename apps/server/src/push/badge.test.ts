import { describe, expect, it } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { countPendingApprovals } from "./badge.js";

const NOW = new Date("2026-12-11T15:00:00.000Z");

describe("pending approvals badge", () => {
  it("counts approvals that hold a task", () => {
    expect(countPendingApprovals(undefined)).toBe(0);

    const workDb = openMigratedDatabase(":memory:", workMigrations);
    const task = workDb.prepare("INSERT INTO tasks (id, ref, title, request, status, budget_usd, created_at, updated_at) VALUES (?, ?, 't', 'r', ?, 1, ?, ?)");
    const approval = workDb.prepare("INSERT INTO task_approvals (id, task_id, kind, description, status, requested_at) VALUES (?, ?, 'publish', 'd', 'pending', ?)");
    task.run("waiting", 1, "awaiting_owner", NOW.toISOString(), NOW.toISOString());
    task.run("gone", 2, "cancelled", NOW.toISOString(), NOW.toISOString());
    approval.run("a1", "waiting", NOW.toISOString());
    approval.run("a2", "gone", NOW.toISOString());
    expect(countPendingApprovals(workDb)).toBe(1);
  });
});
