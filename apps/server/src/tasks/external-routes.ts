import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { designLibraryFiles } from "../design/library-files.js";
import { ProviderError } from "../integrations/provider-api.js";
import { AccessError, type ProductAccess } from "../projects/product-access.js";
import type { ProductResources } from "../projects/product-resources.js";
import { ProjectError, type RepoProjects } from "../projects/repo-projects.js";
import type { TaskService } from "./task-service.js";
import { previousLive } from "./task-store.js";
import type { AuditShot, Publication, Task } from "./task-store.js";

/** Tasks the owner's studio (Ovante) ordered: they are followed there, never in JARVIS's chat or Proyectos. */
export const OVANTE_SOURCE = "ovante";

const MAX_OPEN = 3;
const Order = z.object({
  ref: z.string().min(8).max(80),
  title: z.string().trim().min(3).max(120),
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/),
  domain: z.string().regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,5}[a-z]{2,24}$/).optional(),
  demo: z.boolean().optional(),
  owner: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/).optional(),
  request: z.string().trim().min(20).max(120_000),
  attachmentIds: z.array(z.uuid()).max(60).default([]),
});
const Upload = z.object({ name: z.string().min(1).max(200) });
const Feedback = z.object({ message: z.string().trim().min(1).max(4000), attachmentIds: z.array(z.uuid()).max(60).default([]) });
const OwnDomain = z.object({ domain: z.string().regex(/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){1,5}[a-z]{2,24}$/) });
const Invite = z.object({ email: z.string().trim().email().max(200), name: z.string().trim().min(1).max(120), role: z.enum(["admin", "editor"]), stage: z.enum(["preview", "production"]).default("production") });
const IdParams = z.object({ id: z.uuid() });
const ShotParams = IdParams.extend({ file: z.string().regex(/^[a-z0-9-]{1,60}\.png$/) });
/** A customer's photos, logos and manuals travel whole: more than a task's ordinary attachment. */
export const PRODUCT_FILE_BYTES = 40 * 1024 * 1024;

export interface ProductState {
  /** `review`: a version waits at `url` for Ovante's approval. `done`: `url` is the published site. */
  status: "working" | "question" | "review" | "failed" | "done";
  stage: string;
  /** From 0 to 1, by the step the work is on: nothing is estimated inside a step. */
  progress: number;
  question?: string;
  error?: string;
  summary?: string;
  url?: string;
  /** The site in production, also while a later change is being built or reviewed. */
  liveUrl?: string;
  repo?: string;
  /** Production can go back to the version it had before the current one. */
  restorable?: boolean;
  /** What the browser audit of the version under review still found, or why it could not look. */
  audit?: { problems: string[]; skipped?: string };
  /** The captures the audit took of the version under review, served at `…/shots/<file>`. */
  shots?: AuditShot[];
}

const digest = (value: string) => createHash("sha256").update(value).digest();

function authorized(request: FastifyRequest, key: string): boolean {
  const given = /^Bearer (.{16,200})$/.exec(request.headers.authorization ?? "")?.[1];
  return given !== undefined && timingSafeEqual(digest(given), digest(key));
}

function working(task: Task): Pick<ProductState, "stage" | "progress"> {
  const fixing = task.iteration > 0;
  if (task.status === "ready") return { stage: "Preparando la versión de revisión", progress: 0.88 };
  if (task.phase === "review") return fixing && task.iteration > 1 ? { stage: "Revisando las correcciones", progress: 0.85 } : { stage: "Revisando", progress: 0.7 };
  if (task.phase === "execute") return fixing ? { stage: "Corrigiendo", progress: 0.75 } : { stage: "Construyendo", progress: 0.3 };
  return task.status === "running" ? { stage: "Planeando", progress: 0.1 } : { stage: "En cola", progress: 0.03 };
}

function shipping(last: Publication): Pick<ProductState, "status" | "stage" | "progress" | "url" | "error" | "audit" | "shots"> {
  const preview = last.stage === "preview";
  const url = last.url ? { url: last.url } : {};
  if (last.status === "failed") return { status: "failed", stage: "No se pudo publicar", progress: preview ? 0.88 : 0.95, error: last.message ?? "No se pudo publicar." };
  if (last.status !== "published") return { status: "working", ...(preview ? { stage: "Preparando la versión de revisión", progress: 0.88 } : { stage: "Publicando", progress: 0.95 }) };
  if (!preview) return { status: "done", stage: "Publicado", progress: 1, ...url };
  const audit = last.audit;
  if (!audit || audit.status === "pending" || (audit.status === "done" && audit.returned)) return { status: "working", stage: "Auditando cómo se ve", progress: 0.89 };
  const found = audit.status === "done" ? { problems: audit.problems } : { problems: [], skipped: audit.reason };
  const shots = audit.status === "done" && audit.shots?.length ? { shots: audit.shots } : {};
  return { status: "review", stage: "Lista para revisar", progress: 0.9, ...url, ...(found.problems.length > 0 || found.skipped ? { audit: found } : {}), ...shots };
}

/** What the product is: the goal the planner set, since the executor's report only tells its last round. */
function described(task: Task): string | undefined {
  return (task.spec?.goal ?? task.report?.summary)?.slice(0, 2000);
}

/** What Ovante shows of a product, from the stored state of its task and of its publications (oldest first). */
export function productState(task: Task, publications: readonly Publication[] = []): ProductState {
  const step = working(task);
  const live = publications.findLast((publication) => publication.status === "published" && publication.stage !== "preview");
  const repo = publications.findLast((publication) => publication.repo)?.repo;
  const summary = described(task);
  const known = {
    ...(summary ? { summary } : {}),
    ...(live?.url ? { liveUrl: live.url } : {}),
    ...(repo ? { repo } : {}),
    ...(task.status === "accepted" && previousLive(publications) ? { restorable: true } : {}),
  };
  const last = publications.at(-1);
  if (task.status === "accepted" && last) return { ...shipping(last), ...known };
  if (task.status === "failed" || task.status === "cancelled") return { status: "failed", ...step, ...known, error: task.blocker?.message ?? (task.status === "cancelled" ? "Se canceló." : "No se pudo terminar.") };
  if (task.status === "awaiting_owner" && task.blocker && task.blocker.kind !== "usage_limit") {
    const message = task.blocker.message.slice(0, 2000);
    return task.blocker.kind === "question" || task.blocker.kind === "approval" ? { status: "question", ...step, ...known, question: message } : { status: "failed", ...step, ...known, error: message };
  }
  return { status: "working", ...step, ...known };
}

/**
 * Products the owner's studio (Ovante) orders for its customers, with the key it already holds for
 * the video studio: a new project that the agents build and the server leaves as a review version.
 * It reaches production, at the host the order named, when Ovante approves it; a change asked later
 * is built on the same repository and waits for approval again while production stays as it was.
 * Every order also carries JARVIS's art direction library, so the product is designed with it.
 */
export function registerExternalProductRoutes(app: FastifyInstance, tasks: TaskService, projects: RepoProjects, key: string, access?: Pick<ProductAccess, "invite" | "export" | "state">, resources?: Pick<ProductResources, "usage">): void {
  if (key.length < 16) throw new Error("OVANTE_VIDEO_KEY must have at least 16 characters");
  const limit = { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } };
  const owned = (request: FastifyRequest): Task | undefined => {
    const params = IdParams.safeParse(request.params);
    const task = params.success ? tasks.byId(params.data.id) : undefined;
    return task?.source === OVANTE_SOURCE ? task : undefined;
  };

  void app.register(async (scope) => {
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser("*", { parseAs: "buffer", bodyLimit: PRODUCT_FILE_BYTES }, (_request, body, done) => done(null, body));

    scope.post("/api/external/products/files", limit, async (request, reply) => {
      if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
      const query = Upload.safeParse(request.query);
      if (!query.success || !Buffer.isBuffer(request.body)) return reply.code(400).send({ error: "bad_request" });
      const mediaType = (request.headers["content-type"] ?? "application/octet-stream").split(";")[0] ?? "application/octet-stream";
      const attachment = tasks.saveAttachment({ name: query.data.name, mediaType, data: request.body }, new Date(), PRODUCT_FILE_BYTES);
      if (!attachment) return reply.code(413).send({ error: "invalid_size" });
      return reply.code(201).send({ id: attachment.id });
    });
  });

  app.post("/api/external/products", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const order = Order.safeParse(request.body);
    if (!order.success) return reply.code(400).send({ error: "bad_request" });
    if (tasks.list("active", 200).filter((task) => task.source === OVANTE_SOURCE).length >= MAX_OPEN) return reply.code(429).send({ error: "busy" });
    const { ref, name, domain, demo, owner, attachmentIds, ...fields } = order.data;
    try {
      const target = { ...(await projects.newProject(name, owner)), ...(domain ? { domain } : {}), ...(demo ? { demo } : {}) };
      const now = new Date();
      const library = designLibraryFiles().flatMap((file) => tasks.saveAttachment({ name: file.name, mediaType: file.name.endsWith(".json") ? "application/json" : "text/markdown", data: file.data }, now)?.id ?? []);
      const outcome = tasks.create({ ...fields, attachmentIds: [...attachmentIds, ...library], target, kind: "internal", source: OVANTE_SOURCE, externalRef: ref }, now);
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
    return productState(task, tasks.publications(task));
  });

  app.get("/api/external/products/:id/shots/:file", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const params = ShotParams.safeParse(request.params);
    const task = owned(request);
    const shot = task && params.success ? tasks.auditShot(task.id, params.data.file) : undefined;
    if (!shot) return reply.code(404).send({ error: "not_found" });
    return reply.type("image/png").header("Cache-Control", "private, max-age=86400").send(shot);
  });

  app.post("/api/external/products/:id/approve", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    if (!task) return reply.code(404).send({ error: "not_found" });
    const outcome = tasks.shipStage(task.id, "production", new Date());
    return outcome.ok ? reply.code(202).send({ ok: true }) : reply.code(409).send({ error: outcome.code, message: outcome.message });
  });

  app.post("/api/external/products/:id/republish", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    if (!task) return reply.code(404).send({ error: "not_found" });
    const failed = tasks.publication(task);
    if (failed?.status !== "failed") return reply.code(409).send({ error: "not_failed", message: "La última publicación de ese producto no falló." });
    const outcome = tasks.shipStage(task.id, failed.stage ?? "preview", new Date());
    return outcome.ok ? reply.code(202).send({ ok: true }) : reply.code(409).send({ error: outcome.code, message: outcome.message });
  });

  app.post("/api/external/products/:id/restore", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    if (!task) return reply.code(404).send({ error: "not_found" });
    const outcome = await tasks.restorePrevious(task.id, new Date());
    return outcome.ok ? reply.code(202).send({ ok: true }) : reply.code(409).send({ error: outcome.code, message: outcome.message });
  });

  app.post("/api/external/products/:id/retire", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    if (!task) return reply.code(404).send({ error: "not_found" });
    const outcome = await tasks.retire(task.id, new Date());
    return outcome.ok ? { ok: true } : reply.code(409).send({ error: outcome.code, message: outcome.message });
  });

  app.get("/api/external/products/:id/export", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    if (!task) return reply.code(404).send({ error: "not_found" });
    const site = tasks.publications(task).findLast((publication) => publication.status === "published" && publication.url && publication.stage === "production")?.url;
    if (!access || !site || task.target?.kind !== "new") return reply.code(409).send({ error: "invalid_state", message: "Solo se exporta el contenido de un producto publicado con panel." });
    try {
      return await reply.type("application/json; charset=utf-8").send(await access.export(task.target.name, site));
    } catch (error) {
      if (!(error instanceof AccessError)) throw error;
      return reply.code(409).send({ error: "invalid_state", message: error.message });
    }
  });

  for (const [action, suspended] of [["suspend", true], ["resume", false]] as const) {
    app.post(`/api/external/products/:id/${action}`, limit, async (request, reply) => {
      if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
      const task = owned(request);
      if (!task) return reply.code(404).send({ error: "not_found" });
      const outcome = await tasks.suspend(task.id, suspended, new Date());
      return outcome.ok ? { ok: true } : reply.code(409).send({ error: outcome.code, message: outcome.message });
    });
  }

  app.get("/api/external/products/:id/usage", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    if (!task) return reply.code(404).send({ error: "not_found" });
    if (!resources || task.target?.kind !== "new") return {};
    try {
      return await resources.usage(task.target.name);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      return reply.code(502).send({ error: "provider", message: `${error.provider} no respondió cuánto usa este producto.` });
    }
  });

  app.get("/api/external/products/:id/state", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    if (!task) return reply.code(404).send({ error: "not_found" });
    const site = tasks.publications(task).findLast((publication) => publication.status === "published" && publication.url && publication.stage === "production")?.url;
    if (!access || !site || task.target?.kind !== "new") return {};
    try {
      return (await access.state(task.target.name, site)) ?? {};
    } catch (error) {
      if (!(error instanceof AccessError)) throw error;
      return reply.code(502).send({ error: "product", message: error.message });
    }
  });

  app.post("/api/external/products/:id/domain", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    const asked = OwnDomain.safeParse(request.body);
    if (!task || !asked.success) return reply.code(task ? 400 : 404).send({ error: task ? "bad_request" : "not_found" });
    const hosts = await tasks.ownDomain(task.id, asked.data.domain);
    return typeof hosts === "string" ? reply.code(409).send({ error: "invalid_state", message: hosts }) : { hosts };
  });

  app.post("/api/external/products/:id/invite", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    const asked = Invite.safeParse(request.body);
    if (!task || !asked.success) return reply.code(task ? 400 : 404).send({ error: task ? "bad_request" : "not_found" });
    const { stage, ...person } = asked.data;
    const site = tasks.publications(task).findLast((publication) => publication.status === "published" && publication.url && (publication.stage === "preview") === (stage === "preview"))?.url;
    if (!access || !site || task.target?.kind !== "new") return reply.code(409).send({ error: "invalid_state", message: "Ese producto no tiene esa versión publicada con un panel." });
    try {
      return { url: await access.invite(task.target.name, site, person) };
    } catch (error) {
      if (!(error instanceof AccessError)) throw error;
      return reply.code(409).send({ error: "invalid_state", message: error.message });
    }
  });

  app.post("/api/external/products/:id/feedback", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const task = owned(request);
    const feedback = Feedback.safeParse(request.body);
    if (!task || !feedback.success) return reply.code(task ? 400 : 404).send({ error: task ? "bad_request" : "not_found" });
    const outcome = tasks.feedback(task.ref, feedback.data.message, new Date(), feedback.data.attachmentIds);
    return outcome.ok ? reply.code(202).send({ ok: true }) : reply.code(409).send({ error: outcome.code, message: outcome.message });
  });
}
