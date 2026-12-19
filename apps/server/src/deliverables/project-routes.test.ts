import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectsView } from "@jarvis/contracts";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import { BUILD_CHAT_SOURCE } from "../publisher/spool.js";
import { TaskService } from "../tasks/task-service.js";
import { TaskStore } from "../tasks/task-store.js";
import { WorkLayout } from "../tasks/workspace.js";
import { VideoStore } from "../videos/video-store.js";
import { registerProjectRoutes } from "./project-routes.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const NOW = new Date("2026-12-18T15:00:00Z");
const owner = { "x-owner": "yes" };
const helpers = { requireOwner: (request: { headers: Record<string, unknown> }) => request.headers["x-owner"] === "yes" };

async function setup() {
  const workDir = mkdtempSync(join(tmpdir(), "jarvis-project-routes-"));
  dirs.push(workDir);
  const store = new TaskStore(openMigratedDatabase(join(workDir, "work.db"), workMigrations));
  const service = new TaskService(store, new WorkLayout(workDir), { defaultBudgetUsd: 5, maxAttachmentBytes: 1024 });
  const app = Fastify();
  registerProjectRoutes(app, helpers, { sources: { tasks: store }, tasks: { service, store } });
  await app.ready();
  const task = store.create({ title: "Informe de ventas", request: "un pedido sintético", kind: "deliverable", budgetUsd: 5 }, NOW);
  const list = async () => (await app.inject({ method: "GET", url: "/api/projects", headers: owner })).json<ProjectsView>();
  const act = (id: string, action: string, payload?: object) => app.inject({ method: "POST", url: `/api/projects/tasks/${id}/${action}`, headers: owner, ...(payload ? { payload } : {}) });
  return { app, store, task, list, act };
}

describe("project routes", () => {
  it("answers only the owner", async () => {
    const { app, task } = await setup();
    expect((await app.inject({ method: "GET", url: "/api/projects" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: `/api/projects/tasks/${task.id}/stop` })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: `/api/projects/tasks/${task.id}/answer`, payload: { text: "x" } })).statusCode).toBe(401);
  });

  it("lists deliverables but not internal work or archived tasks, and answers 304 while nothing changed", async () => {
    const { app, store, task, list } = await setup();
    store.create({ title: "Publicación de Construir", request: "x", project: "jarvis", source: BUILD_CHAT_SOURCE, kind: "internal", budgetUsd: 0 }, NOW);
    const archived = store.create({ title: "Vieja", request: "x", kind: "deliverable", budgetUsd: 5 }, NOW);
    store.archive(archived.id, NOW);
    const view = await list();
    expect(view).toMatchObject({ runnerOnline: false, projects: [{ title: "Informe de ventas", state: "pending" }] });
    expect(view.projects).toHaveLength(1);

    const first = await app.inject({ method: "GET", url: "/api/projects", headers: owner });
    expect(first.headers["cache-control"]).toBe("private, no-cache");
    const again = await app.inject({ method: "GET", url: "/api/projects", headers: { ...owner, "if-none-match": String(first.headers.etag) } });
    expect(again.statusCode).toBe(304);
    store.update(task.id, { status: "running" }, NOW);
    expect((await app.inject({ method: "GET", url: "/api/projects", headers: { ...owner, "if-none-match": String(first.headers.etag) } })).statusCode).toBe(200);
  });

  it("stops a queued task, then resumes or cancels it", async () => {
    const { store, task, list, act } = await setup();
    expect((await act(task.id, "stop")).statusCode).toBe(200);
    expect(store.require(task.id).paused).toBe(true);
    expect((await list()).projects[0]).toMatchObject({ state: "paused", actions: ["resume", "cancel"] });
    expect((await act(task.id, "stop")).statusCode).toBe(409);
    expect((await act(task.id, "resume")).statusCode).toBe(200);
    expect(store.require(task.id).paused).toBe(false);
    await act(task.id, "stop");
    expect((await act(task.id, "cancel")).json()).toEqual({ ok: true, message: "Cancelé la tarea #1." });
    expect((await list()).projects[0]).toMatchObject({ state: "cancelled", actions: [] });
    expect((await act(task.id, "cancel")).statusCode).toBe(409);
  });

  it("refuses an action the project does not offer, approving or rejecting, and internal or unknown tasks", async () => {
    const { store, task, act } = await setup();
    const response = await act(task.id, "retry");
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ error: "not_allowed" });
    expect(store.require(task.id)).toMatchObject({ status: "queued", phase: "plan", paused: false });

    const approvalId = store.createApproval(task.id, "deploy", "Desplegar a staging", NOW);
    store.update(task.id, { status: "awaiting_owner", phase: "execute", blocker: { kind: "approval", message: "Desplegar a staging", approvalId } }, NOW);
    for (const action of ["approve", "reject", "delete"]) expect((await act(task.id, action, { approvalId })).statusCode).toBe(400);
    expect(store.approvals(task.id)).toMatchObject([{ status: "pending" }]);
    expect(store.require(task.id).status).toBe("awaiting_owner");

    const internal = store.create({ title: "fix: x", request: "x", project: "jarvis", source: BUILD_CHAT_SOURCE, kind: "internal", budgetUsd: 0 }, NOW);
    expect((await act(internal.id, "stop")).statusCode).toBe(404);
    expect((await act("00000000-0000-4000-8000-000000000000", "stop")).statusCode).toBe(404);
  });

  it("retries a failed task from the phase that failed, keeping the plan, and puts one blocked by an error back in the queue", async () => {
    const { store, task, act } = await setup();
    const spec = { goal: "x", deliverables: [], acceptanceCriteria: [{ id: "C1", text: "x", verification: "x" }], assumptions: [], blockingQuestions: [], externalEffects: [] };
    store.update(task.id, { status: "failed", phase: "review", iteration: 1, spec, blocker: { kind: "error", message: "timeout: tiempo" }, finishedAt: NOW.toISOString() }, NOW);
    expect((await act(task.id, "retry")).statusCode).toBe(200);
    expect(store.require(task.id)).toMatchObject({ status: "queued", phase: "review", iteration: 1, spec, blocker: undefined });

    store.update(task.id, { status: "awaiting_owner", phase: "execute", blocker: { kind: "error", message: "El agente agotó los turnos permitidos sin terminar." } }, NOW);
    expect((await act(task.id, "retry")).statusCode).toBe(200);
    expect(store.require(task.id)).toMatchObject({ status: "queued", phase: "execute" });
  });

  it("takes the owner's answer to the question a task waits on, and only then", async () => {
    const { store, task, list, act } = await setup();
    expect((await act(task.id, "answer", { text: "Solo noviembre" })).statusCode).toBe(409);
    store.update(task.id, { status: "awaiting_owner", blocker: { kind: "question", message: "¿Qué meses entran?" } }, NOW);
    expect((await list()).projects[0]).toMatchObject({ state: "waiting", question: "¿Qué meses entran?", actions: ["cancel"] });
    expect((await act(task.id, "answer", { text: "   " })).statusCode).toBe(400);
    expect((await act(task.id, "answer", { text: "Solo noviembre" })).json()).toEqual({ ok: true, message: "Listo: sigue con tu respuesta." });
    expect(store.require(task.id)).toMatchObject({ status: "queued", phase: "plan", blocker: undefined, pendingFeedback: ["Solo noviembre"] });
    expect((await list()).projects[0]).toMatchObject({ state: "pending" });
    expect((await list()).projects[0]?.question).toBeUndefined();
  });

  it("lists videos on a server without delegated tasks, and offers no task actions there", async () => {
    const videos = new VideoStore(openMigratedDatabase(":memory:"));
    const app = Fastify();
    registerProjectRoutes(app, helpers, { sources: { videos } });
    await app.ready();
    const view = (await app.inject({ method: "GET", url: "/api/projects", headers: owner })).json<ProjectsView>();
    expect(view).toEqual({ runnerOnline: true, projects: [] });
    expect((await app.inject({ method: "POST", url: "/api/projects/tasks/00000000-0000-4000-8000-000000000000/stop", headers: owner })).statusCode).toBe(404);
  });
});
