import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import type { Publications } from "./publications.js";

const Target = z.object({ kind: z.enum(["page", "app", "link", "task"]), id: z.string().min(1).max(100) });
const KeepBody = z.object({ keep: z.boolean() });

/** Owner-only: what is online on the public domain, keeping it and deleting it for good. */
export function registerPublicationRoutes(app: FastifyInstance, helpers: RouteHelpers, publications: Publications): void {
  app.get("/api/publications", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return { items: publications.list(new Date()) };
  });

  app.post("/api/publications/:kind/:id/keep", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const target = Target.safeParse(request.params);
    const body = KeepBody.safeParse(request.body);
    if (!target.success || !body.success) return reply.code(400).send({ error: "invalid_input" });
    return publications.keep(target.data.kind, target.data.id, body.data.keep, new Date()) ? { ok: true } : reply.code(404).send({ error: "not_found" });
  });

  app.delete("/api/publications/:kind/:id", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const target = Target.safeParse(request.params);
    if (!target.success) return reply.code(400).send({ error: "invalid_input" });
    return publications.remove(target.data.kind, target.data.id, new Date()) ? { ok: true } : reply.code(404).send({ error: "not_found" });
  });
}
