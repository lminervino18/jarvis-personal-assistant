import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import type { AppService } from "./app-service.js";

const IdParams = z.object({ id: z.coerce.number().int().positive() });

/** Owner-only: the live card of an app, which the chat polls while the app is built or published. */
export function registerAppRoutes(app: FastifyInstance, helpers: RouteHelpers, apps: AppService): void {
  app.get("/api/apps/:id", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const params = IdParams.safeParse(request.params);
    const card = params.success ? apps.cardById(params.data.id) : undefined;
    return card ?? reply.code(404).send({ error: "not_found" });
  });
}
