import { createHash } from "node:crypto";
import { ProjectAction } from "@jarvis/contracts";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { projectActions, projectsView, type AppSource } from "./project-view.js";
import type { TaskService } from "./task-service.js";
import type { TaskStore } from "./task-store.js";

const ActionParams = z.object({ id: z.uuid(), action: ProjectAction });

const CONTROLS = { stop: "pause", resume: "resume", retry: "retry" } as const;

export interface ProjectRouteDeps {
  service: TaskService;
  store: TaskStore;
  apps?: AppSource;
}

/**
 * Owner-only: the projects JARVIS runs in the background, and stopping, resuming or retrying a
 * task from Proyectos. An unchanged list answers 304, so a screen that checks often costs little.
 */
export function registerProjectRoutes(app: FastifyInstance, { requireOwner }: RouteHelpers, deps: ProjectRouteDeps): void {
  app.get("/api/projects", async (request, reply) => {
    if (!requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const body = JSON.stringify(projectsView(deps.store, deps.apps, deps.service.runnerAlive(new Date())));
    const tag = `"${createHash("sha1").update(body).digest("base64url")}"`;
    reply.header("ETag", tag).header("Cache-Control", "private, no-cache");
    if (request.headers["if-none-match"] === tag) return reply.code(304).send();
    return reply.type("application/json; charset=utf-8").send(body);
  });

  app.post("/api/projects/tasks/:id/:action", async (request, reply) => {
    if (!requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = ActionParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "invalid_input" });
    const task = deps.store.get(params.data.id);
    if (!task) return reply.code(404).send({ error: "not_found" });
    if (!projectActions(task).includes(params.data.action)) return reply.code(409).send({ error: "not_allowed", message: "Ese proyecto no admite esa acción ahora." });
    const control = params.data.action === "retry" && task.status === "awaiting_owner" ? "resume" : CONTROLS[params.data.action];
    const outcome = deps.service.control(task.ref, control, undefined, new Date());
    if (!outcome.ok) return reply.code(409).send({ error: "not_allowed", message: outcome.message });
    return { ok: true, message: outcome.message };
  });
}
