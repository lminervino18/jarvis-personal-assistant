import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Project as ProjectSchema, type Project, type TaskBlockerKind, type TaskStatus } from "@jarvis/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import type { AgentRole } from "./agent-backend.js";
import type { ExecutionReport, ReviewResult, TaskSpec } from "./schemas.js";
import { ScriptedAgentBackend, type ScriptedHandler } from "./scripted-agent-backend.js";
import { openQuestion, projectActions, taskProject } from "./task-project.js";
import { defaultRunnerLimits, TaskRunner, type TaskRunnerLimits } from "./task-runner.js";
import { TaskService } from "./task-service.js";
import { TaskStore, type Task } from "./task-store.js";
import { WorkLayout } from "./workspace.js";

const silent = { info: () => {}, warn: () => {}, error: () => {} };
const dirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const TASK = { title: "Informe de ventas", request: "Armá el informe de ventas del mes con su resumen." };

const SPEC: TaskSpec = {
  goal: "Un informe de ventas del mes con su resumen",
  deliverables: ["informe.md"],
  acceptanceCriteria: [
    { id: "C1", text: "El informe suma las ventas por día", verification: "leer informe.md" },
    { id: "C2", text: "Hay un resumen al final", verification: "leer informe.md" },
  ],
  assumptions: [],
  blockingQuestions: [],
  externalEffects: [],
};

function report(summary: string): ExecutionReport {
  return {
    status: "done",
    summary,
    changes: [{ path: "informe.md", description: "el informe" }],
    commandsRun: [{ command: "node --test", exitCode: 0, summary: "pruebas en verde" }],
    deliverables: [{ path: "informe.md", description: "el informe del mes" }],
    criteria: [],
    questions: [],
    approvalsNeeded: [],
  };
}

function review(pass: boolean): ReviewResult {
  return {
    verdict: pass ? "approve" : "changes",
    summary: pass ? "Los dos criterios pasan." : "Falta el resumen.",
    criteria: [
      { id: "C1", status: "pass", evidence: "suma por día" },
      { id: "C2", status: pass ? "pass" : "fail", evidence: pass ? "resumen presente" : "no hay resumen" },
    ],
    requiredChanges: pass ? [] : ["C2: agregar el resumen"],
    checksRun: [],
  };
}

function agents(): Partial<Record<AgentRole, ScriptedHandler>> {
  return {
    planner: () => ({ output: SPEC }),
    executor: (request, call) => {
      writeFileSync(join(request.dirs.cwd, "informe.md"), call === 1 ? "# Ventas\n" : "# Ventas\n\nResumen\n");
      return { output: report(call === 1 ? "Armé el informe del mes. Sumé las ventas por día." : "Agregué el resumen al informe.") };
    },
    reviewer: (_request, call) => ({ output: review(call > 1) }),
  };
}

function setup(handlers: Partial<Record<AgentRole, ScriptedHandler>> = agents(), limits: Partial<TaskRunnerLimits> = {}) {
  const workDir = mkdtempSync(join(tmpdir(), "jarvis-task-project-"));
  dirs.push(workDir);
  const clock = { now: new Date("2026-12-18T15:00:00Z") };
  const store = new TaskStore(openMigratedDatabase(join(workDir, "work.db"), workMigrations));
  const service = new TaskService(store, new WorkLayout(workDir), { defaultBudgetUsd: 5, maxAttachmentBytes: 1024 });
  const backend = new ScriptedAgentBackend(handlers);
  const runner = () => new TaskRunner({ store, layout: new WorkLayout(workDir), backend, limits: { ...defaultRunnerLimits, ...limits }, log: silent, timezone: "America/Argentina/Buenos_Aires", now: () => clock.now });
  const create = (input: { title?: string; request?: string; target?: Task["target"] } = {}) => {
    const created = service.create({ ...TASK, ...input }, clock.now);
    if (!created.ok) throw new Error(created.message);
    return created.task;
  };
  const project = (taskId: string): Project => {
    const task = store.require(taskId);
    return taskProject(task, store.publication(task.id), task.notBefore ? store.runs(task.id).at(-1)?.errorCode : undefined);
  };
  return { clock, store, service, runner, create, project };
}

const shape = (project: Project) => project.steps.map((step) => `${step.label}:${step.state}`);

describe("a deliverable task as a project", () => {
  it("starts in the queue on its first step, with the runner's stages ahead in plain words", () => {
    const env = setup();
    const project = env.project(env.create().id);
    expect(project).toMatchObject({ kind: "task", title: "Informe de ventas", state: "pending", activity: "En cola.", results: [], actions: ["stop"] });
    expect(shape(project)).toEqual(["Planear el trabajo:current", "Hacer el trabajo:next", "Revisar el resultado:next"]);
    expect(ProjectSchema.safeParse(project).success).toBe(true);
  });

  it("ends with every step done, the first sentence of what it did and the result to open, without paths or commands on screen", async () => {
    const env = setup();
    const task = env.create();
    await env.runner().runUntilIdle();
    const project = env.project(task.id);
    expect(project).toMatchObject({ state: "completed", activity: "Agregué el resumen al informe.", actions: [] });
    expect(shape(project)).toEqual(["Planear el trabajo:done", "Hacer el trabajo:done", "Revisar el resultado:done"]);
    expect(project.results).toEqual([{ label: "Ver resultado", url: "/api/tasks/1/files?path=informe.md" }]);
    const shown = JSON.stringify({ ...project, results: project.results.map((result) => result.label) });
    expect(shown).not.toMatch(/informe\.md|node --test|claude|scripted|commit|\{.*"path"/i);
  }, 15_000);

  it("says what each stage is doing while it runs, and when it fixes what the review marked", async () => {
    const env = setup();
    const task = env.create();
    const running = (phase: Task["phase"], review?: ReviewResult) => {
      env.store.update(task.id, { status: "running", phase, ...(review ? { review } : {}) }, env.clock.now);
      return env.project(task.id);
    };
    expect(running("plan")).toMatchObject({ state: "running", activity: "Está planeando cómo hacerlo." });
    expect(running("execute").activity).toBe("Está haciendo el trabajo.");
    expect(shape(running("review"))).toEqual(["Planear el trabajo:done", "Hacer el trabajo:done", "Revisar el resultado:current"]);
    expect(running("review").activity).toBe("Un revisor independiente está comprobando el resultado.");
    expect(running("execute", review(false)).activity).toBe("Está corrigiendo lo que marcó la revisión.");
  });

  it("never moves on with the clock, and tells a usage-limit wait from a retry after a failed attempt", async () => {
    const env = setup({ ...agents(), executor: () => ({ error: { code: "unavailable", message: "overloaded" } }) });
    const task = env.create();
    await env.runner().runUntilIdle();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T15:00:00Z"));
    const before = env.project(task.id);
    vi.setSystemTime(new Date("2026-12-19T03:00:00Z"));
    expect(env.project(task.id)).toEqual(before);
    expect(before).toMatchObject({ state: "pending", retryAt: "2026-12-18T15:00:30.000Z", activity: "Falló un intento; lo vuelve a intentar." });
    expect(JSON.stringify(before)).not.toMatch(/percent|progress|%/i);

    const limited = taskProject(env.store.require(task.id), undefined, "usage_limit");
    expect(limited.activity).toBe("Se agotó el uso del plan de Claude por ahora.");
  });

  it("marks the step that failed, says why in words and offers a retry that really requeues it", async () => {
    const env = setup({ ...agents(), executor: () => ({ error: { code: "unavailable", message: "overloaded" } }) }, { maxAttempts: 2 });
    const task = env.create();
    const runner = env.runner();
    await runner.runUntilIdle();
    env.clock.now = new Date("2026-12-18T15:01:00Z");
    await runner.runUntilIdle();
    const project = env.project(task.id);
    expect(project).toMatchObject({ state: "failed", activity: "Claude no estuvo disponible en ninguno de los intentos.", actions: ["retry"] });
    expect(shape(project)).toEqual(["Planear el trabajo:done", "Hacer el trabajo:failed", "Revisar el resultado:next"]);
    expect(env.service.control(task.ref, "retry", undefined, env.clock.now).ok).toBe(true);
    expect(env.project(task.id)).toMatchObject({ state: "pending", actions: ["stop"] });
  });

  it("turns a planner question into a question the owner answers from here, and goes on with his words", async () => {
    const env = setup({ ...agents(), planner: (_request, call) => ({ output: call === 1 ? { ...SPEC, blockingQuestions: ["¿Qué meses entran?"] } : SPEC }) });
    const task = env.create();
    await env.runner().runUntilIdle();
    const waiting = env.project(task.id);
    expect(waiting).toMatchObject({ state: "waiting", question: "¿Qué meses entran?", activity: "Necesita que le contestes una pregunta.", actions: ["cancel"] });
    expect(waiting.actions).not.toContain("approve");

    expect(env.service.answer(task.id, "Solo noviembre", env.clock.now)).toMatchObject({ ok: true, message: "Listo: sigue con tu respuesta." });
    expect(env.store.require(task.id)).toMatchObject({ status: "queued", phase: "plan", pendingFeedback: ["Solo noviembre"] });
    await env.runner().runUntilIdle();
    expect(env.project(task.id).state).toBe("completed");
  }, 15_000);

  it("asks for the confirmation the owner himself asked for as a question, and passes his answer to the executor", async () => {
    const base = agents();
    const asked = "Mostrame el informe antes de mandarlo a la contadora";
    const env = setup({
      ...base,
      executor: (request, call) =>
        call === 1
          ? { output: { ...report("Listo para mandar"), approvalsNeeded: [{ kind: "send", description: "Mandar el informe a la contadora", ownerAsked: asked }] } }
          : base.executor!(request, call),
    });
    const task = env.create({ request: `${TASK.request} ${asked}.` });
    await env.runner().runUntilIdle();
    const waiting = env.project(task.id);
    expect(waiting).toMatchObject({ state: "waiting", actions: ["cancel"], activity: "Antes de seguir quiere tu respuesta, como pediste." });
    expect(waiting.question).toBe(`¿Sigo con esto? Mandar el informe a la contadora (lo pediste revisar: «${asked}»)`);

    expect(env.service.answer(task.id, "Sí, mandalo", env.clock.now).ok).toBe(true);
    expect(env.store.require(task.id).pendingFeedback.at(-1)).toBe(`Sobre «Mandar el informe a la contadora (lo pediste revisar: «${asked}»)», el dueño respondió: Sí, mandalo`);
    expect(env.service.answer(task.id, "otra vez", env.clock.now).ok).toBe(false);
  });

  it("stops while the run winds down, then waits to be resumed", async () => {
    const env = setup({ ...agents(), planner: (request) => new Promise((resolve) => request.signal.addEventListener("abort", () => resolve({ error: { code: "cancelled", message: "stop" } }))) }, { heartbeatMs: 5 });
    const task = env.create();
    const runner = env.runner();
    runner.tick();
    env.service.control(1, "pause", undefined, env.clock.now);
    expect(env.project(task.id)).toMatchObject({ state: "paused", activity: "Se está deteniendo.", actions: ["resume", "cancel"] });
    await runner.runUntilIdle();
    const stopped = env.project(task.id);
    expect(stopped).toMatchObject({ state: "paused", activity: "La detuviste; sigue desde donde quedó cuando la reanudes." });
    expect(shape(stopped)[0]).toBe("Planear el trabajo:stopped");
  });

  it("follows the publication of a new site and opens it once it is online", async () => {
    const env = setup();
    const task = env.create({ target: { kind: "new", name: "demo-site" } });
    await env.runner().runUntilIdle();
    const ready = env.project(task.id);
    expect(ready).toMatchObject({ state: "pending", activity: "Lista; se publica sola en un momento." });
    expect(shape(ready).at(-1)).toBe("Publicar el resultado:current");

    const publication = env.store.createPublication(task.id, "feat: demo site", env.clock.now, "new")!;
    env.store.updatePublication(publication.id, { status: "running", step: "push" }, env.clock.now);
    expect(env.project(task.id)).toMatchObject({ state: "running", activity: "Está publicando el resultado." });
    env.store.updatePublication(publication.id, { status: "published", step: "done", url: "https://demo-site.example.test" }, new Date("2026-12-18T15:02:00Z"));
    const published = env.project(task.id);
    expect(published).toMatchObject({ state: "completed", finishedAt: "2026-12-18T15:02:00.000Z", results: [{ label: "Abrir el sitio", url: "https://demo-site.example.test" }] });
    expect(shape(published).every((step) => step.endsWith(":done"))).toBe(true);
  }, 15_000);

  it("keeps a failed publication apart from a finished delivery", () => {
    const env = setup();
    const task = env.create({ target: { kind: "github", repo: "owner/web", base: "main" } });
    env.store.update(task.id, { status: "ready", phase: null, finishedAt: env.clock.now.toISOString() }, env.clock.now);
    const publication = env.store.createPublication(task.id, "feat: x", env.clock.now, "pr")!;
    env.store.updatePublication(publication.id, { status: "failed", message: "GitHub rechazó el push." }, env.clock.now);
    expect(env.project(task.id)).toMatchObject({ state: "failed", activity: "No se pudo publicar: GitHub rechazó el push.", results: [] });
  });
});

describe("what the owner can do with a deliverable task", () => {
  const task = (status: TaskStatus, extra: Partial<Task> = {}) => ({ status, paused: false, ...extra }) as Task;
  const blocked = (kind: TaskBlockerKind) => task("awaiting_owner", { blocker: { kind, message: "x" } });

  it("stops what moves, resumes or cancels what he stopped, and retries only what the runner can get past alone", () => {
    expect(projectActions(task("queued"))).toEqual(["stop"]);
    expect(projectActions(task("running"))).toEqual(["stop"]);
    expect(projectActions(task("running", { paused: true }))).toEqual(["resume", "cancel"]);
    expect(projectActions(task("failed"))).toEqual(["retry"]);
    for (const kind of ["error", "review_limit", "usage_limit", "budget"] as const) expect(projectActions(blocked(kind))).toEqual(["retry", "cancel"]);
  });

  it("never offers approving or rejecting: a question or a confirmation is answered in words", () => {
    for (const kind of ["question", "approval"] as const) {
      expect(projectActions(blocked(kind))).toEqual(["cancel"]);
      expect(openQuestion(blocked(kind))).toBeTruthy();
    }
    expect(openQuestion(blocked("error"))).toBeUndefined();
    for (const status of ["ready", "accepted", "cancelled"] as const) expect(projectActions(task(status))).toEqual([]);
  });
});
