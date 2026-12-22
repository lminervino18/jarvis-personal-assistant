import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { StudioRequest } from "@jarvis/contracts";
import { z } from "zod";
import { parsePublicUrl } from "../web/safe-fetch.js";
import type { AttachmentStore } from "../attachments/attachment-store.js";
import type { StudioStore } from "./studio-store.js";

const MAX_OPEN = 3;
const SOURCE = "Ovante";
const OPEN = new Set(["queued", "planning", "draft", "voice", "render", "mix", "verify"]);
const Order = StudioRequest.pick({ request: true, format: true, durationSeconds: true, apps: true });
const IdParams = z.object({ id: z.uuid() });

const digest = (value: string) => createHash("sha256").update(value).digest();

function authorized(request: FastifyRequest, key: string): boolean {
  const given = /^Bearer (.{16,200})$/.exec(request.headers.authorization ?? "")?.[1];
  return given !== undefined && timingSafeEqual(digest(given), digest(key));
}

/** The studio's videos on request of another system of the owner (Ovante's Marketing), with its own key and no access to anything else. */
export function registerExternalStudioRoutes(app: FastifyInstance, studio: StudioStore, attachments: AttachmentStore, key: string): void {
  if (key.length < 16) throw new Error("OVANTE_VIDEO_KEY must have at least 16 characters");
  const limit = { config: { rateLimit: { max: 60, timeWindow: "1 minute" } } };

  app.post("/api/external/studio", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const order = Order.safeParse(request.body);
    if (!order.success) return reply.code(400).send({ error: "bad_request" });
    if (order.data.apps?.some((app) => !parsePublicUrl(app.url))) return reply.code(400).send({ error: "bad_app_url" });
    if (studio.list(200).filter((item) => item.ownerName === SOURCE && OPEN.has(item.status)).length >= MAX_OPEN) return reply.code(429).send({ error: "busy" });
    const full = StudioRequest.parse({ ...order.data, useBrand: false, reviewFirst: false });
    const version = studio.create({ request: full, review: false }, full.request.slice(0, 60), SOURCE, new Date());
    return reply.code(201).send({ id: version.studioId });
  });

  app.get("/api/external/studio/:id", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const version = params.success && studio.get(params.data.id)?.ownerName === SOURCE ? studio.version(params.data.id) : undefined;
    if (!params.success || !version) return reply.code(404).send({ error: "not_found" });
    const ready = studio.latestReady(params.data.id);
    return { status: version.status, stage: version.stage, progress: version.progress, ...(version.error ? { error: version.error } : {}), ...(ready ? { title: ready.plan?.title ?? studio.get(params.data.id)?.title, durationMs: ready.durationMs } : {}) };
  });

  app.get("/api/external/studio/:id/video", limit, async (request, reply) => {
    if (!authorized(request, key)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const fileId = params.success && studio.get(params.data.id)?.ownerName === SOURCE ? studio.latestReady(params.data.id)?.files.full : undefined;
    const stored = fileId ? attachments.read(fileId) : undefined;
    if (!stored) return reply.code(404).send({ error: "not_found" });
    return reply.header("Content-Type", "video/mp4").header("Cache-Control", "no-store").send(stored.data);
  });
}
