import { createHash } from "node:crypto";
import { ProjectAction, ProjectAnswer } from "@jarvis/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { openQuestion, projectActions } from "../tasks/task-project.js";
import type { TaskService } from "../tasks/task-service.js";
import type { Task, TaskStore } from "../tasks/task-store.js";
import { projectsView, type ProjectSources } from "./projects-view.js";

const TaskParams = z.object({ id: z.uuid() });
const ActionParams = TaskParams.extend({ action: ProjectAction });

const CONTROLS = { stop: "pause", resume: "resume", retry: "retry", cancel: "cancel" } as const;

export interface ProjectRouteDeps {
  sources: ProjectSources;
  /** Delegated jobs, when this server runs them: the only projects the owner acts on from here. */
  tasks?: { service: TaskService; store: TaskStore };
}

/**
 * Owner-only: what JARVIS is making for the owner, and stopping, resuming, retrying or cancelling a
 * delegated job, or answering the question it waits on. An unchanged list answers 304, so a screen
 * that checks while something moves costs little.
 */
export function registerProjectRoutes(app: FastifyInstance, { requireOwner }: RouteHelpers, deps: ProjectRouteDeps): void {
  app.get("/api/projects", async (request, reply) => {
    if (!requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const runnerOnline = deps.tasks ? deps.tasks.service.runnerAlive(new Date()) : true;
    const body = JSON.stringify(projectsView(deps.sources, runnerOnline));
    const tag = `"${createHash("sha1").update(body).digest("base64url")}"`;
    reply.header("ETag", tag).header("Cache-Control", "private, no-cache");
    if (request.headers["if-none-match"] === tag) return reply.code(304).send();
    return reply.type("application/json; charset=utf-8").send(body);
  });

  const deliverable = (id: string): Task | undefined => {
    const task = deps.tasks?.store.get(id);
    return task?.kind === "deliverable" ? task : undefined;
  };

  app.post("/api/projects/tasks/:id/answer", async (request, reply) => {
    if (!requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = TaskParams.safeParse(request.params);
    const body = ProjectAnswer.safeParse(request.body ?? {});
    if (!params.success || !body.success) return reply.code(400).send({ error: "invalid_input" });
    const task = deliverable(params.data.id);
    if (!task || !deps.tasks) return reply.code(404).send({ error: "not_found" });
    if (!openQuestion(task)) return reply.code(409).send({ error: "not_allowed", message: "Ese proyecto no espera una respuesta ahora." });
    const outcome = deps.tasks.service.answer(task.id, body.data.text, new Date());
    if (!outcome.ok) return reply.code(409).send({ error: "not_allowed", message: outcome.message });
    return { ok: true, message: outcome.message };
  });

  app.post("/api/projects/tasks/:id/:action", async (request, reply) => {
    if (!requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = ActionParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid_input" });
    const task = deliverable(params.data.id);
    if (!task || !deps.tasks) return reply.code(404).send({ error: "not_found" });
    if (!projectActions(task).includes(params.data.action)) return reply.code(409).send({ error: "not_allowed", message: "Ese proyecto no admite esa acción ahora." });
    const control = params.data.action === "retry" && task.status === "awaiting_owner" ? "resume" : CONTROLS[params.data.action];
    const outcome = deps.tasks.service.control(task.ref, control, undefined, new Date());
    if (!outcome.ok) return reply.code(409).send({ error: "not_allowed", message: outcome.message });
    return { ok: true, message: outcome.message };
  });
}
