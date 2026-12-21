import { randomUUID } from "node:crypto";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { bearerToken } from "../devices/device-gateway.js";
import type { DeviceScope, DeviceStore } from "../devices/device-store.js";
import type { ProjectsView } from "@jarvis/contracts";
import type { BuildActivityContent } from "../push/live-activities.js";
import { phonePanel } from "../push/phone-panel.js";
import { phoneProjects } from "../push/phone-projects.js";
import type { WorkItem } from "../push/work-glance.js";
import type { TransferStore } from "../transfers/transfer-store.js";
import { SHARE_ACTIONS, type ShareAction, type ShareInbox } from "./share-inbox.js";
import { linksIn } from "./shared-links.js";

/** The name of the token the iPhone app keeps for its extensions; a new one replaces the old. */
export const PHONE_APP_NAME = "App del iPhone";
/** What the app's token is for: sending what the owner shares, the widgets' glance at Construir, and stopping Construir from its Live Activity. */
export const PHONE_SCOPES: DeviceScope[] = ["capture", "glance", "build"];

const PHONE_RATE_LIMIT = { max: 30, timeWindow: "1 minute" };

const ShareBody = z.object({
  action: z.enum(SHARE_ACTIONS),
  uploads: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,100}$/)).max(20).default([]),
  text: z.string().trim().max(20_000).optional(),
  note: z.string().trim().max(2_000).optional(),
  /** The open conversation the owner picked; the latest active one when absent or no longer open. */
  conversationId: z.uuid().optional(),
  /** The files are still going up in the background, so the server waits for them. */
  uploading: z.boolean().optional(),
});

/** Actions that are nothing but the owner's own words, so they need them. */
const NEEDS_WORDS: ReadonlySet<ShareAction> = new Set(["reply", "ask"]);

export interface PhoneRoutesDeps {
  devices: DeviceStore;
  transfers: TransferStore;
  /** Where what the owner shares is kept and worked on (`share-inbox.ts`). */
  shares: ShareInbox;
  /** Construir as its Live Activity shows it, when this server runs Construir. */
  glance?(): BuildActivityContent;
  /** What Proyectos lists, for the projects widget. */
  projects?(): ProjectsView;
  /** Stops Construir, as its «Detener» does in the web. */
  stopBuild?(): void;
  /** The long processes working now or just ended, for their Live Activities. */
  work?(): WorkItem[];
  now?(): Date;
}

/**
 * The phone gateway (`docs/iphone/architecture.md`): the app gets a scoped token with the owner's
 * session, and its share extension sends what the owner shares with that token. Saving leaves the
 * files in Archivos, «Descargar» queues the link's video, and every other action is a turn of the owner
 * over content that is never an order. Requests are kept before they are answered (`ShareInbox`).
 */
export function registerPhoneRoutes(app: FastifyInstance, helpers: RouteHelpers, deps: PhoneRoutesDeps): void {
  const now = () => deps.now?.() ?? new Date();
  const capturer = (request: FastifyRequest) => deps.devices.authorize(bearerToken(request), "capture", now());

  app.post("/api/phone/token", { config: { rateLimit: PHONE_RATE_LIMIT } }, async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    deps.devices.revokeNamed(PHONE_APP_NAME, now());
    const { token } = deps.devices.create(PHONE_APP_NAME, now(), PHONE_SCOPES);
    return reply.code(201).send({ token });
  });

  app.get("/api/phone/check", { config: { rateLimit: PHONE_RATE_LIMIT } }, async (request, reply) => {
    const device = deps.devices.authenticate(bearerToken(request), now());
    const current = device?.scopes && PHONE_SCOPES.every((scope) => device.scopes?.includes(scope));
    return current ? reply.code(204).send() : reply.code(401).send({ error: "unauthorized" });
  });

  app.get("/api/phone/glance", { config: { rateLimit: PHONE_RATE_LIMIT } }, async (request, reply) => {
    if (!deps.devices.authorize(bearerToken(request), "glance", now())) return reply.code(401).send({ error: "unauthorized" });
    const build = deps.glance?.();
    return { build: build ?? null, panel: phonePanel(build, deps.work?.() ?? []), at: now().toISOString() };
  });

  app.get("/api/phone/work", { config: { rateLimit: PHONE_RATE_LIMIT } }, async (request, reply) => {
    if (!deps.devices.authorize(bearerToken(request), "glance", now())) return reply.code(401).send({ error: "unauthorized" });
    return { items: deps.work?.() ?? [], at: now().toISOString() };
  });

  app.get("/api/phone/projects", { config: { rateLimit: PHONE_RATE_LIMIT } }, async (request, reply) => {
    if (!deps.devices.authorize(bearerToken(request), "glance", now())) return reply.code(401).send({ error: "unauthorized" });
    if (!deps.projects) return reply.code(404).send({ error: "no_projects" });
    return { ...phoneProjects(deps.projects(), now()), at: now().toISOString() };
  });

  app.post("/api/phone/build/stop", { config: { rateLimit: PHONE_RATE_LIMIT } }, async (request, reply) => {
    if (!deps.devices.authorize(bearerToken(request), "build", now())) return reply.code(401).send({ error: "unauthorized" });
    if (!deps.stopBuild) return reply.code(404).send({ error: "no_build" });
    deps.stopBuild();
    return reply.code(202).send({ stopped: true });
  });

  app.get("/api/phone/conversations", { config: { rateLimit: PHONE_RATE_LIMIT } }, async (request, reply) => {
    if (!capturer(request)) return reply.code(401).send({ error: "unauthorized" });
    return { items: deps.shares.conversations() };
  });

  app.post("/api/phone/capture", { config: { rateLimit: PHONE_RATE_LIMIT } }, async (request, reply) => {
    if (!capturer(request)) return reply.code(401).send({ error: "unauthorized" });
    const body = ShareBody.safeParse(request.body);
    if (!body.success || (NEEDS_WORDS.has(body.data.action) && !body.data.note)) return reply.code(400).send({ error: "bad_request" });
    const header = request.headers["idempotency-key"];
    const key = typeof header === "string" && header ? header.slice(0, 100) : randomUUID();
    const known = deps.shares.answered(key);
    if (known) return reply.code(202).send(known);

    const share = body.data;
    if (share.action === "download" && linksIn(share.text ?? "").length === 0) return reply.code(400).send({ error: "no_link" });
    if (!share.uploading && share.uploads.some((id) => !deps.transfers.phoneUpload(id, now()))) return reply.code(404).send({ error: "upload_not_found" });
    if (share.uploads.length === 0 && !share.text && !share.note) return reply.code(400).send({ error: "nothing_shared" });
    return reply.code(202).send(deps.shares.accept({ key, ...share }));
  });
}
