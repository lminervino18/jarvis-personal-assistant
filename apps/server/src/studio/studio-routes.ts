import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import type { StudioStore } from "./studio-store.js";

const IdParams = z.object({ id: z.uuid() });
const ActionParams = z.object({ id: z.uuid(), action: z.enum(["cancel", "retry", "approve"]) });
const ActionQuery = z.object({ version: z.coerce.number().int().positive() });

/** Owner-only access to the studio's live card and the card's cancel, retry and approve buttons. */
export function registerStudioRoutes(app: FastifyInstance, helpers: RouteHelpers, studio: StudioStore): void {
  app.get("/api/studio/:id", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const card = params.success ? studio.card(params.data.id) : undefined;
    return card ?? reply.code(404).send({ error: "not_found" });
  });

  app.post("/api/studio/:id/:action", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = ActionParams.safeParse(request.params);
    const query = ActionQuery.safeParse(request.query);
    const version = params.success ? studio.version(params.data.id) : undefined;
    if (!params.success || !query.success || !version) return reply.code(404).send({ error: "not_found" });
    if (query.data.version !== version.version) return reply.code(409).send({ error: "Hay una versión más nueva de este video.", card: studio.card(params.data.id) });
    const now = new Date();
    const { id, action } = params.data;
    const done = action === "cancel" ? studio.cancel(id, version.version, now) : action === "retry" ? studio.retry(id, version.version, now) : version.held ? studio.release(id, version.version, now) : studio.approve(id, version.version, now);
    if (!done) return reply.code(409).send({ error: "No se puede en este estado.", card: studio.card(id) });
    return studio.card(id);
  });
}
