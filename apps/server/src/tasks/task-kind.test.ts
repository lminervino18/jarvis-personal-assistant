import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { migrate, openDatabase, openMigratedDatabase, workMigrations } from "../db/database.js";
import { TaskService } from "./task-service.js";
import { TaskStore } from "./task-store.js";
import { WorkLayout } from "./workspace.js";

const NOW = new Date("2026-12-19T12:00:00Z");
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function service() {
  const workDir = mkdtempSync(join(tmpdir(), "jarvis-task-kind-"));
  dirs.push(workDir);
  mkdirSync(join(workDir, "projects", "jarvis"), { recursive: true });
  writeFileSync(join(workDir, "projects", "jarvis", "CONTEXT.md"), "JARVIS\n");
  const store = new TaskStore(openMigratedDatabase(":memory:", workMigrations));
  return { store, service: new TaskService(store, new WorkLayout(workDir), { defaultBudgetUsd: 5, maxAttachmentBytes: 1024 }) };
}

describe("what kind of task each creator makes", () => {
  it("makes what the owner asks in the chat a deliverable, and a change to JARVIS itself or a demo the caller marks internal", () => {
    const { store, service: tasks } = service();
    const created = (input: Parameters<TaskService["create"]>[0]) => {
      const outcome = tasks.create(input, NOW);
      if (!outcome.ok) throw new Error(outcome.message);
      return outcome.task;
    };
    expect(created({ title: "Reel del viaje", request: "Armame un reel del viaje" }).kind).toBe("deliverable");
    expect(created({ title: "Landing", request: "Una landing", target: { kind: "new", name: "landing" } }).kind).toBe("deliverable");
    expect(created({ title: "Arreglar la agenda de JARVIS", request: "x", project: "jarvis" }).kind).toBe("internal");
    expect(created({ title: "Demo", request: "x", kind: "internal" }).kind).toBe("internal");
    expect(store.listDeliverables(10).map((task) => task.title).sort()).toEqual(["Landing", "Reel del viaje"]);
  });

  it("leaves archived deliverables out of the list", () => {
    const { store } = service();
    const kept = store.create({ title: "Informe", request: "x", kind: "deliverable", budgetUsd: 5 }, NOW);
    const archived = store.create({ title: "Viejo", request: "x", kind: "deliverable", budgetUsd: 5 }, NOW);
    store.create({ title: "fix(web): a button", request: "x", source: "build-chat", project: "jarvis", kind: "internal", budgetUsd: 0 }, NOW);
    store.archive(archived.id, NOW);
    expect(store.listDeliverables(10).map((task) => task.id)).toEqual([kept.id]);
  });
});

describe("work migration 13", () => {
  it("marks Construir's publications, JARVIS builds and the synthetic demo internal, keeps the rest as deliverables and deletes nothing", () => {
    const db = openDatabase(":memory:");
    migrate(db, workMigrations.slice(0, 12));
    const insert = db.prepare(
      "INSERT INTO tasks (id, ref, title, request, project, source, status, phase, budget_usd, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, ?, ?, 'plan', 5, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')",
    );
    const rows: [string, string | null, string, string][] = [
      ["construir-jarvis", "jarvis", "build-chat", "ready"],
      ["construir-repo", "owner-test-repo", "build-chat", "accepted"],
      ["old-build", "jarvis", "build", "awaiting_owner"],
      ["demo-1", "facturacion-demo", "manual", "ready"],
      ["demo-2", "facturacion-demo", "manual", "failed"],
      ["asked-no-project", null, "manual", "awaiting_owner"],
      ["asked-on-repo", "owner-site", "manual", "running"],
      ["company-ticket", null, "company", "queued"],
    ];
    rows.forEach(([id, project, source, status], index) => insert.run(id, index + 1, id, project, source, status));

    migrate(db, workMigrations);
    const kinds = Object.fromEntries((db.prepare("SELECT id, kind FROM tasks").all() as { id: string; kind: string }[]).map((row) => [row.id, row.kind]));
    expect(kinds).toEqual({
      "construir-jarvis": "internal",
      "construir-repo": "internal",
      "old-build": "internal",
      "demo-1": "internal",
      "demo-2": "internal",
      "asked-no-project": "deliverable",
      "asked-on-repo": "deliverable",
      "company-ticket": "deliverable",
    });
    expect(new TaskStore(db).listDeliverables(10).map((task) => task.id).sort()).toEqual(["asked-no-project", "asked-on-repo", "company-ticket"]);
    expect(() => db.prepare("UPDATE tasks SET kind = 'other' WHERE id = 'demo-1'").run()).toThrow(/CHECK/);
  });
});
