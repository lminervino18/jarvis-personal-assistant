import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectsView } from "@jarvis/contracts";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { BUILD_CHAT_SOURCE } from "../publisher/spool.js";
import { registerProjectRoutes } from "./project-routes.js";
import { TaskService } from "./task-service.js";
import { TaskStore } from "./task-store.js";
import { WorkLayout } from "./workspace.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NOW = new Date("2026-12-18T15:00:00Z");
const owner = { "x-owner": "yes" };

async function setup() {
  const workDir = mkdtempSync(join(tmpdir(), "jarvis-project-routes-"));
  dirs.push(workDir);
  const store = new TaskStore(openMigratedDatabase(join(workDir, "work.db"), workMigrations));
  const service = new TaskService(store, new WorkLayout(workDir), { defaultBudgetUsd: 5, maxAttachmentBytes: 1024 });
  const app = Fastify();
  registerProjectRoutes(app, { requireOwner: (request) => request.headers["x-owner"] === "yes" }, { service, store });
  await app.ready();
  const task = store.create({ title: "Informe de ventas", request: "un pedido sintético", budgetUsd: 5 }, NOW);
  const list = async () => (await app.inject({ method: "GET", url: "/api/projects", headers: owner })).json<ProjectsView>();
  const act = (id: string, action: string) => app.inject({ method: "POST", url: `/api/projects/tasks/${id}/${action}`, headers: owner });
  return { app, store, task, list, act };
}

describe("project routes", () => {
  it("answers only the owner", async () => {
    const { app, task } = await setup();
    expect((await app.inject({ method: "GET", url: "/api/projects" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: `/api/projects/tasks/${task.id}/stop` })).statusCode).toBe(401);
  });

  it("lists delegated tasks but not Construir's own publications or archived tasks, and answers 304 while nothing changed", async () => {
    const { app, store, task, list } = await setup();
    store.create({ title: "Publicación de Construir", request: "x", project: "jarvis", source: BUILD_CHAT_SOURCE, budgetUsd: 0 }, NOW);
    const archived = store.create({ title: "Vieja", request: "x", budgetUsd: 5 }, NOW);
    store.archive(archived.id, NOW);
    const view = await list();
    expect(view).toMatchObject({ runnerOnline: false, projects: [{ title: "Informe de ventas", state: "pending" }] });
    expect(view.projects).toHaveLength(1);

    const first = await app.inject({ method: "GET", url: "/api/projects", headers: owner });
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    const again = await app.inject({ method: "GET", url: "/api/projects", headers: { ...owner, "if-none-match": String(first.headers.etag) } });
    expect(again.statusCode).toBe(304);
    store.addEvent(task.id, "feedback", "Pedido del dueño agendado para la próxima iteración.", false, NOW);
    expect((await app.inject({ method: "GET", url: "/api/projects", headers: { ...owner, "if-none-match": String(first.headers.etag) } })).statusCode).toBe(200);
  });

  it("stops a queued task and resumes it", async () => {
    const { store, task, list, act } = await setup();
    expect((await act(task.id, "stop")).statusCode).toBe(200);
    expect(store.require(task.id).paused).toBe(true);
    expect((await list()).projects[0]).toMatchObject({ state: "blocked", blocker: { kind: "paused" }, actions: ["resume"] });
    expect((await act(task.id, "stop")).statusCode).toBe(409);
    expect((await act(task.id, "resume")).statusCode).toBe(200);
    expect(store.require(task.id).paused).toBe(false);
  });

  it("refuses an action the project does not offer and leaves the task alone", async () => {
    const { store, task, act } = await setup();
    const response = await act(task.id, "retry");
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: "not_allowed" });
    expect(store.require(task.id)).toMatchObject({ status: "queued", phase: "plan", paused: false });
    expect((await act(task.id, "delete")).statusCode).toBe(400);
    expect((await act("00000000-0000-4000-8000-000000000000", "stop")).statusCode).toBe(404);
  });

  it("retries a failed task from the phase that failed, keeping the plan and what was already done", async () => {
    const { store, task, act } = await setup();
    const spec = { goal: "x", deliverables: [], acceptanceCriteria: [{ id: "C1", text: "x", verification: "x" }], assumptions: [], blockingQuestions: [], externalEffects: [] };
    store.update(task.id, { status: "failed", phase: "review", iteration: 1, spec, blocker: { kind: "error", message: "timeout: tiempo" }, finishedAt: NOW.toISOString() }, NOW);
    expect((await act(task.id, "retry")).statusCode).toBe(200);
    expect(store.require(task.id)).toMatchObject({ status: "queued", phase: "review", iteration: 1, spec, blocker: undefined });
  });

  it("puts a task blocked by an error back in the queue at the same phase", async () => {
    const { store, task, act } = await setup();
    store.update(task.id, { status: "awaiting_owner", phase: "execute", blocker: { kind: "error", message: "El agente agotó los turnos permitidos sin terminar." } }, NOW);
    expect((await act(task.id, "retry")).statusCode).toBe(200);
    expect(store.require(task.id)).toMatchObject({ status: "queued", phase: "execute" });
  });
});
