import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { ProjectError, type RepoProjects } from "../projects/repo-projects.js";
import type { TaskService } from "./task-service.js";
import type { Publication, Task } from "./task-store.js";

/** Tasks the owner's studio (Ovante) ordered: they are followed there, never in JARVIS's chat or Proyectos. */
export const OVANTE_SOURCE = "ovante";

const MAX_OPEN = 3;
const Order = z.object({
  ref: z.string().min(8).max(80),
  title: z.string().trim().min(3).max(120),
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/),
  request: z.string().trim().min(20).max(120_000),
  attachmentIds: z.array(z.uuid()).max(60).default([]),
});
const Upload = z.object({ name: z.string().min(1).max(200) });
const Feedback = z.object({ message: z.string().trim().min(1).max(4000) });
const IdParams = z.object({ id: z.uuid() });

export interface ProductState {
  status: "working" | "question" | "failed" | "done";
  stage: string;
  /** From 0 to 1, by the step the work is on: nothing is estimated inside a step. */
  progress: number;
  question?: string;
  error?: string;
  summary?: string;
  url?: string;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

function authorized(request: FastifyRequest, key: string): boolean {
  const given = /^Bearer (.{16,200})$/.exec(request.headers.authorization ?? "")?.[1];
  return given !== undefined && timingSafeEqual(digest(given), digest(key));
}

function working(task: Task): Pick<ProductState, "stage" | "progress"> {
  const fixing = task.iteration > 0;
  if (task.status === "ready" || task.status === "accepted") return { stage: "Publicando", progress: 0.9 };
  if (task.phase === "review") return fixing && task.iteration > 1 ? { stage: "Revisando las correcciones", progress: 0.85 } : { stage: "Revisando", progress: 0.7 };
  if (task.phase === "execute") return fixing ? { stage: "Corrigiendo", progress: 0.75 } : { stage: "Construyendo", progress: 0.3 };
  return task.status === "running" ? { stage: "Planeando", progress: 0.1 } : { stage: "En cola", progress: 0.03 };
}

/** What Ovante shows of a product being built, from the stored state of its task. */
export function productState(task: Task, publication?: Publication): ProductState {
  const step = working(task);
  const summary = task.report?.summary ? { summary: task.report.summary.slice(0, 2000) } : {};
  if (publication?.status === "published") return { status: "done", stage: "Listo", progress: 1, ...summary, ...(publication.url ? { url: publication.url } : {}) };
  if (publication?.status === "failed") return { status: "failed", ...step, ...summary, error: publication.message ?? "No se pudo publicar." };
  if (task.status === "failed" || task.status === "cancelled") return { status: "failed", ...step, error: task.blocker?.message ?? (task.status === "cancelled" ? "Se canceló." : "No se pudo terminar.") };
  if (task.status === "awaiting_owner" && task.blocker && task.blocker.kind !== "usage_limit") {
    return task.blocker.kind === "question" || task.blocker.kind === "approval" ? { status: "question", ...step, question: task.blocker.message.slice(0, 2000) } : { status: "failed", ...step, error: task.blocker.message.slice(0, 2000) };
  }
  return { status: "working", ...step, ...summary };
}

/**
 * Products the owner's studio (Ovante) orders for its customers, with the key it already holds for
 * the video studio: a new project that the agents build and the server publishes as any reviewed task.
 */
export function registerExternalProductRoutes(app: FastifyInstance, tasks: TaskService, projects: RepoProjects, key: string, maxUploadBytes: number): void {
  if (key.length < 16) throw new Error("OVANTE_VIDEO_KEY must have at least 16 characters");
  const limit = { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };
  const owned = (request: FastifyRequest): Task | undefined => {
    const params = IdParams.safeParse(request.params);
    const task = params.success ? tasks.byId(params.data.id) : undefined;
    return task?.source === OVANTE_SOURCE ? task : undefined;
  };

  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: maxUploadBytes }, (_request, body, done) => done(null, body));

    scope.post("/api/external/products/files", limit, async (request, reply) => {
      if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
      const query = Upload.safeParse(request.query);
      if (!query.success || !Buffer.isBuffer(request.body)) return reply.code(400).send({ error: "bad_request" });
      const mediaType = (request.headers["content-type"] ?? "application/octet-stream").split(";")[0] ?? "application/octet-stream";
      const attachment = tasks.saveAttachment({ name: query.data.name, mediaType, data: request.body }, new Date());
      if (!attachment) return reply.code(413).send({ error: "invalid_size" });
      return reply.code(201).send({ id: attachment.id });
    });
  });

  app.post("/api/external/products", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const order = Order.safeParse(request.body);
    if (!order.success) return reply.code(400).send({ error: "bad_request" });
    if (tasks.list("active", 200).filter((task) => task.source === OVANTE_SOURCE).length >= MAX_OPEN) return reply.code(429).send({ error: "busy" });
    const { ref, name, ...fields } = order.data;
    try {
      const target = await projects.newProject(name);
      const outcome = tasks.create({ ...fields, target, kind: "internal", source: OVANTE_SOURCE, externalRef: ref }, new Date());
      if (!outcome.ok) return reply.code(400).send({ error: outcome.code, message: outcome.message });
      return reply.code(201).send({ id: outcome.task.id });
    } catch (error) {
      if (!(error instanceof ProjectError)) throw error;
      return reply.code(error.code === "invalid_input" ? 409 : 502).send({ error: error.code, message: error.message });
    }
  });

  app.get("/api/external/products/:id", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    if (!task) return reply.code(404).send({ error: "not_found" });
    return productState(task, tasks.publication(task));
  });

  app.post("/api/external/products/:id/feedback", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    const feedback = Feedback.safeParse(request.body);
    if (!task || !feedback.success) return reply.code(task ? 400 : 404).send({ error: task ? "bad_request" : "not_found" });
    const now = new Date();
    const outcome = tasks.publication(task)?.status === "failed" ? tasks.decide(task.id, "ship_new", undefined, now) : tasks.feedback(task.ref, feedback.data.message, now);
    return outcome.ok ? reply.code(202).send({ ok: true }) : reply.code(409).send({ error: outcome.code, message: outcome.message });
  });
}
