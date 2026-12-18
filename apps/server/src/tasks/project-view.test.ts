import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectsView, type Project, type TaskBlockerKind, type TaskStatus } from "@jarvis/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppCardData } from "../apps/app-service.js";
import type { App } from "../apps/app-store.js";
import { openMigratedDatabase, workMigrations } from "../db/database.js";
import type { AgentRole } from "./agent-backend.js";
import { appProject, projectActions, projectsView, taskProject } from "./project-view.js";
import type { ExecutionReport, ReviewResult, TaskSpec } from "./schemas.js";
import { ScriptedAgentBackend, type ScriptedHandler } from "./scripted-agent-backend.js";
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
    checksRun: [{ command: "grep -c Resumen informe.md", exitCode: pass ? 0 : 1, summary: pass ? "1" : "0" }],
  };
}

function agents(): Partial<Record<AgentRole, ScriptedHandler>> {
  return {
    planner: () => ({ output: SPEC }),
    executor: (request, call) => {
      writeFileSync(join(request.dirs.cwd, "informe.md"), call === 1 ? "# Ventas\n" : "# Ventas\n\nResumen\n");
      return { output: report(call === 1 ? "Armé el informe." : "Agregué el resumen.") };
    },
    reviewer: (_request, call) => ({ output: review(call > 1) }),
  };
}

function setup(handlers: Partial<Record<AgentRole, ScriptedHandler>> = agents(), limits: Partial<TaskRunnerLimits> = {}) {
  const workDir = mkdtempSync(join(tmpdir(), "jarvis-projects-"));
  dirs.push(workDir);
  const clock = { now: new Date("2026-12-18T15:00:00Z") };
  const store = new TaskStore(openMigratedDatabase(join(workDir, "work.db"), workMigrations));
  const layout = new WorkLayout(workDir);
  const service = new TaskService(store, layout, { defaultBudgetUsd: 5, maxAttachmentBytes: 1024 });
  const backend = new ScriptedAgentBackend(handlers);
  const runner = () => new TaskRunner({ store, layout, backend, limits: { ...defaultRunnerLimits, ...limits }, log: silent, timezone: "America/Argentina/Buenos_Aires", now: () => clock.now });
  const create = (input: { title?: string; request?: string; target?: Task["target"] } = {}) => {
    const created = service.create({ ...TASK, ...input }, clock.now);
    if (!created.ok) throw new Error(created.message);
    return created.task;
  };
  const project = (taskId: string): Project => {
    const task = store.require(taskId);
    return taskProject({ task, runs: store.runs(task.id), events: store.history(task.id, 500), approvals: store.approvals(task.id), publications: store.publications(task.id) });
  };
  return { clock, store, service, runner, create, project };
}

const shape = (project: Project) => project.steps.map((step) => `${step.id}:${step.state}${step.current ? "*" : ""}`);

const QUESTION_PLAN: TaskSpec = {
  goal: "Corregir el total con el IVA que diga el dueño",
  deliverables: ["src/totals.mjs"],
  acceptanceCriteria: [{ id: "C1", text: "El total usa el IVA que confirme el dueño", verification: "preguntar" }],
  assumptions: [],
  blockingQuestions: ["¿Qué IVA aplica?"],
  externalEffects: [],
};

describe("a task as a project", () => {
  it("shows a new task as pending, with the runner's own pipeline ahead and nothing done", () => {
    const env = setup();
    const task = env.create();
    const project = env.project(task.id);
    expect(project).toMatchObject({ id: `task:${task.id}`, kind: "task", ref: 1, state: "pending", actions: ["stop", "cancel"] });
    expect(shape(project)).toEqual(["plan-1:pending*", "execute-1:pending", "review-1:pending"]);
    expect(project.history.map((event) => event.kind)).toEqual(["created"]);
  });

  it("turns every recorded run into the steps it really took, with the details of each one", async () => {
    const env = setup();
    const task = env.create();
    await env.runner().runUntilIdle();
    const project = env.project(task.id);

    expect(project.state).toBe("completed");
    expect(shape(project)).toEqual(["plan-1:completed", "execute-1:completed", "review-1:completed", "execute-2:completed", "review-2:completed"]);
    const [plan, , firstReview, execution, review] = project.steps;
    expect(plan).toMatchObject({ summary: SPEC.goal, models: ["scripted-fixture"], outcome: "Plan listo con criterios de aceptación.", changes: ["informe.md"] });
    expect(plan?.findings).toEqual([{ text: "El informe suma las ventas por día" }, { text: "Hay un resumen al final" }]);
    expect(firstReview).toMatchObject({ outcome: "El revisor pidió cambios; se corrige.", findings: [] });
    expect(execution).toMatchObject({ summary: "Agregué el resumen.", changes: ["informe.md: el informe"] });
    expect(execution?.files).toEqual([{ name: "informe.md", note: "el informe del mes", url: "/api/tasks/1/files?path=informe.md" }]);
    expect(execution?.checks).toEqual([{ command: "node --test", exitCode: 0, summary: "pruebas en verde" }]);
    expect(execution?.links).toEqual([{ label: "Ver cambios", url: "/api/tasks/1/diff" }]);
    expect(review?.findings).toEqual([
      { text: "El informe suma las ventas por día", status: "pass", evidence: "suma por día" },
      { text: "Hay un resumen al final", status: "pass", evidence: "resumen presente" },
    ]);
    expect(project.result).toEqual({ summary: "Agregué el resumen.", url: "/api/tasks/1/files?path=informe.md", links: [{ label: "Ver cambios", url: "/api/tasks/1/diff" }], files: [{ name: "informe.md", note: "el informe del mes", url: "/api/tasks/1/files?path=informe.md" }] });
    expect(project.actions).toEqual([]);
    expect(ProjectsView.safeParse({ runnerOnline: true, projects: [project] }).success).toBe(true);
  }, 15_000);

  it("never moves on with the clock: the same records give the same project hours later", async () => {
    const env = setup({ ...agents(), executor: () => ({ error: { code: "unavailable", message: "overloaded" } }) });
    const task = env.create();
    await env.runner().runUntilIdle();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T15:00:00Z"));
    const before = env.project(task.id);
    vi.setSystemTime(new Date("2026-12-19T03:00:00Z"));
    expect(env.project(task.id)).toEqual(before);
    expect(before).toMatchObject({ state: "pending", retryAt: "2026-12-18T15:00:30.000Z" });
    expect(JSON.stringify(before)).not.toMatch(/percent|progress/i);
  });

  it("keeps the first plan in its own step when the planner asks and then plans again", async () => {
    const env = setup({ ...agents(), planner: (_request, call) => ({ output: call === 1 ? QUESTION_PLAN : SPEC }) });
    const task = env.create();
    await env.runner().runUntilIdle();

    const waiting = env.project(task.id);
    expect(waiting).toMatchObject({ state: "blocked", blocker: { kind: "question", message: "¿Qué IVA aplica?" }, actions: ["cancel"] });
    expect(shape(waiting)).toEqual(["plan-1:completed", "plan-2:blocked*", "execute-1:pending", "review-1:pending"]);
    expect(waiting.steps[0]?.outcome).toBe("La tarea #1 necesita una respuesta tuya.");

    env.service.feedback(1, "IVA 21 %", env.clock.now);
    await env.runner().runUntilIdle();
    const done = env.project(task.id);
    expect(shape(done).slice(0, 3)).toEqual(["plan-1:completed", "plan-2:completed", "execute-1:completed"]);
    expect(done.steps[0]?.findings.map((finding) => finding.text)).toEqual(["El total usa el IVA que confirme el dueño"]);
    expect(done.steps[1]?.findings).toHaveLength(2);
    expect(done.history.map((event) => event.kind)).toContain("feedback");
  }, 15_000);

  it("adds a round only when the reviewer really asks for changes", async () => {
    const env = setup({ ...agents(), reviewer: () => ({ output: review(true) }) });
    const task = env.create();
    await env.runner().runUntilIdle();
    expect(shape(env.project(task.id))).toEqual(["plan-1:completed", "execute-1:completed", "review-1:completed"]);
  }, 15_000);

  it("marks the step that failed with its attempts and errors, and offers a retry", async () => {
    const env = setup({ ...agents(), executor: () => ({ error: { code: "unavailable", message: "overloaded" } }) }, { maxAttempts: 2 });
    const task = env.create();
    const runner = env.runner();
    await runner.runUntilIdle();
    env.clock.now = new Date("2026-12-18T15:01:00Z");
    await runner.runUntilIdle();

    const project = env.project(task.id);
    expect(project).toMatchObject({ state: "failed", error: "unavailable: overloaded", actions: ["retry"] });
    expect(shape(project)).toEqual(["plan-1:completed", "execute-1:failed*"]);
    expect(project.steps[1]?.attempts.map((attempt) => [attempt.state, attempt.errorCode])).toEqual([
      ["failed", "unavailable"],
      ["failed", "unavailable"],
    ]);
    expect(project.steps[1]?.outcome).toBe("La tarea #1 falló.");
  });

  it("blocks on an approval the owner asked for, shows why, and offers the decision itself instead of a retry that would skip it", async () => {
    const base = agents();
    const asked = "Mostrame el informe antes de mandarlo a staging";
    const env = setup({
      ...base,
      executor: (request, call) =>
        call === 1
          ? { output: { status: "done", summary: "Listo para desplegar", changes: [], commandsRun: [], deliverables: [], criteria: [], questions: [], approvalsNeeded: [{ kind: "deploy", description: "Desplegar a staging", ownerAsked: asked }] } }
          : base.executor!(request, call),
    });
    const task = env.create({ request: `${TASK.request} ${asked}.` });
    await env.runner().runUntilIdle();
    const project = env.project(task.id);
    expect(project).toMatchObject({ state: "blocked", blocker: { kind: "approval", message: `Desplegar a staging (lo pediste revisar: «${asked}»)` }, actions: ["approve", "reject", "cancel"] });
    expect(project.blocker?.approvalId).toBe(env.store.require(task.id).blocker?.approvalId);
    expect(project.approvals).toEqual([{ description: "Desplegar a staging", status: "pending", requestedAt: "2026-12-18T15:00:00.000Z" }]);
    expect(shape(project)).toEqual(["plan-1:completed", "execute-1:completed", "execute-2:blocked*", "review-1:pending"]);
    expect(project.steps[1]?.outcome).toBe("La tarea #1 necesita tu aprobación.");
  });

  it("says it is stopping while the run winds down, then waits for the owner", async () => {
    const env = setup({ ...agents(), planner: (request) => new Promise((resolve) => request.signal.addEventListener("abort", () => resolve({ error: { code: "cancelled", message: "stop" } }))) }, { heartbeatMs: 5 });
    const task = env.create();
    const runner = env.runner();
    runner.tick();
    env.service.control(1, "pause", undefined, env.clock.now);
    expect(env.project(task.id)).toMatchObject({ state: "running", paused: true, blocker: { kind: "paused" }, actions: ["resume", "cancel"] });
    await runner.runUntilIdle();
    const stopped = env.project(task.id);
    expect(stopped).toMatchObject({ state: "blocked", paused: true, actions: ["resume", "cancel"] });
    expect(shape(stopped)).toEqual(["plan-1:blocked*", "execute-1:pending", "review-1:pending"]);
    expect(stopped.steps[0]?.attempts.map((attempt) => attempt.state)).toEqual(["cancelled"]);
  });

  it("follows the publication of a task with a target, and opens what was published", async () => {
    const env = setup();
    const task = env.create({ target: { kind: "new", name: "demo-site" } });
    await env.runner().runUntilIdle();
    const waiting = env.project(task.id);
    expect(waiting.state).toBe("pending");
    expect(waiting.steps.at(-1)).toMatchObject({ id: "publish-1", kind: "publish", state: "pending", current: true, channel: "new" });

    const publication = env.store.createPublication(task.id, "feat: demo site", env.clock.now, "new")!;
    env.store.update(task.id, { status: "accepted", finishedAt: env.clock.now.toISOString() }, env.clock.now, ["ready"]);
    expect(env.project(task.id).steps.at(-1)).toMatchObject({ kind: "publish", state: "pending", current: true });
    env.store.updatePublication(publication.id, { status: "published", step: "done", url: "https://demo-site.example.test" }, new Date("2026-12-18T15:02:00Z"));
    const published = env.project(task.id);
    expect(published.state).toBe("completed");
    expect(published.steps.at(-1)).toMatchObject({ kind: "publish", state: "completed", current: false, links: [{ label: "Ver publicación", url: "https://demo-site.example.test" }] });
    expect(published.result?.url).toBe("https://demo-site.example.test");
  }, 15_000);

  it("keeps each task's events in its own project when several run", async () => {
    const env = setup();
    const first = env.create();
    const second = env.create({ title: "Otra tarea" });
    await env.runner().runUntilIdle();
    for (const task of [first, second]) {
      const own = new Set(env.store.history(task.id, 500).map((event) => event.id));
      const project = env.project(task.id);
      expect(project.history.every((event) => own.has(event.id))).toBe(true);
      const done = project.steps.filter((step) => step.state === "completed");
      expect(done.length).toBeGreaterThan(2);
      expect(done.every((step) => step.outcome !== undefined)).toBe(true);
      expect(done.flatMap((step) => step.outcome?.match(/#\d+/g) ?? [])).toSatisfy((refs: string[]) => refs.every((ref) => ref === `#${project.ref}`));
    }
    const view = projectsView(env.store, undefined, true);
    expect(view.projects.map((project) => project.title).sort()).toEqual(["Informe de ventas", "Otra tarea"]);
  }, 30_000);
});

describe("what the owner can do with a task", () => {
  const task = (status: TaskStatus, extra: Partial<Task> = {}) => ({ status, paused: false, ...extra }) as Task;
  const blocked = (kind: TaskBlockerKind) => task("awaiting_owner", { blocker: { kind, message: "x" } });

  it("stops what is queued or running, resumes it when stopped, and retries only what the runner can get past alone", () => {
    expect(projectActions(task("queued"))).toEqual(["stop", "cancel"]);
    expect(projectActions(task("running"))).toEqual(["stop", "cancel"]);
    expect(projectActions(task("running", { paused: true }))).toEqual(["resume", "cancel"]);
    expect(projectActions(task("failed"))).toEqual(["retry"]);
    expect(projectActions(blocked("error"))).toEqual(["retry", "cancel"]);
    expect(projectActions(blocked("review_limit"))).toEqual(["retry", "cancel"]);
    expect(projectActions(blocked("usage_limit"))).toEqual(["retry", "cancel"]);
  });

  it("answers an approval from here, leaves a question to the chat, and cancels only what is still alive", () => {
    expect(projectActions(blocked("approval"))).toEqual(["approve", "reject", "cancel"]);
    expect(projectActions(blocked("question"))).toEqual(["cancel"]);
    for (const status of ["ready", "accepted", "failed", "cancelled"] as const) expect(projectActions(task(status))).not.toContain("cancel");
    for (const status of ["ready", "accepted", "cancelled"] as const) expect(projectActions(task(status))).toEqual([]);
  });
});

describe("an app as a project", () => {
  const app = (status: App["status"]): App => ({
    id: 3,
    slug: "cena",
    title: "Cena del viernes",
    secret: "s3cr3t",
    status,
    request: "una app para la cena",
    steps: [],
    links: [],
    version: 1,
    createdAt: "2026-12-18T14:00:00Z",
    updatedAt: "2026-12-18T14:10:00Z",
    purge: false,
  });
  const card = (status: App["status"], extra: Partial<AppCardData> = {}): AppCardData => ({
    kind: "app",
    appId: 3,
    title: "Cena del viernes",
    status,
    steps: [
      { text: "Armar la lista de invitados", status: "completed" },
      { text: "Guardar las respuestas", status: "in_progress" },
      { text: "Probarla", status: "pending" },
    ],
    links: [],
    updatedAt: "2026-12-18T14:10:00Z",
    ...extra,
  });

  it("uses the builder's own steps, with the one in progress as the current step", () => {
    const project = appProject(app("building"), card("building", { activity: "Escribiendo el formulario" }));
    expect(project).toMatchObject({ id: "app:3", kind: "app", state: "running", actions: [] });
    expect(shape(project)).toEqual(["build-1:completed", "build-2:running*", "build-3:pending", "publish-1:pending"]);
    expect(project.steps[1]).toMatchObject({ title: "Guardar las respuestas", summary: "Escribiendo el formulario" });
  });

  it("opens the live app as its result", () => {
    const live = appProject(app("live"), card("live", { url: "https://p.example.test/a/s3cr3t/", links: [{ label: "Admin", url: "https://p.example.test/a/s3cr3t/admin" }], summary: "Lista" }));
    expect(live.state).toBe("completed");
    expect(live.result).toEqual({ summary: "Lista", url: "https://p.example.test/a/s3cr3t/", links: [{ label: "Admin", url: "https://p.example.test/a/s3cr3t/admin" }], files: [] });
    expect(live.steps.at(-1)).toMatchObject({ kind: "publish", state: "completed", channel: "app" });
  });
});
