import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { LoginEvent, type LoginStore } from "./login-store.js";

const Params = z.object({ id: z.string().regex(/^[a-f0-9]{24}$/) });

/**
 * Owner-only routes behind the page where he logs into a site for the agents: the request, the picture of the
 * remote browser (kept by the agent runner) and what he taps or types. Nothing here reads the saved sessions.
 */
export function registerBrowserRoutes(app: FastifyInstance, helpers: RouteHelpers, store: LoginStore): void {
  const find = (request: Parameters<RouteHelpers["requireOwner"]>[0], params: unknown) => {
    if (!helpers.requireOwner(request)) return "unauthorized" as const;
    const parsed = Params.safeParse(params);
    return (parsed.success ? store.get(parsed.data.id) : undefined) ?? ("missing" as const);
  };

  app.get("/api/browser/logins/:id", async (request, reply) => {
    const login = find(request, request.params);
    if (login === "unauthorized") return reply.code(401).send({ error: "unauthorized" });
    if (login === "missing") return reply.code(404).send({ error: "not_found" });
    return { id: login.id, site: login.site, url: login.url, reason: login.reason, status: login.status };
  });

  app.post("/api/browser/logins/:id/open", async (request, reply) => {
    const login = find(request, request.params);
    if (login === "unauthorized") return reply.code(401).send({ error: "unauthorized" });
    if (login === "missing") return reply.code(404).send({ error: "not_found" });
    if (login.status === "pending") store.update(login.id, { status: "open" });
    return { status: login.status === "pending" ? "open" : login.status };
  });

  app.get("/api/browser/logins/:id/frame", async (request, reply) => {
    const login = find(request, request.params);
    if (login === "unauthorized") return reply.code(401).send({ error: "unauthorized" });
    if (login === "missing") return reply.code(404).send({ error: "not_found" });
    const frame = store.frame(login.id);
    if (!frame) return reply.code(204).send();
    return reply.header("Content-Type", "image/jpeg").header("Cache-Control", "no-store").send(frame);
  });

  app.post("/api/browser/logins/:id/events", async (request, reply) => {
    const login = find(request, request.params);
    if (login === "unauthorized") return reply.code(401).send({ error: "unauthorized" });
    if (login === "missing") return reply.code(404).send({ error: "not_found" });
    const event = LoginEvent.safeParse(request.body);
    if (!event.success || login.status !== "open") return reply.code(400).send({ error: "bad_request" });
    store.appendEvent(login.id, event.data);
    return { ok: true };
  });
}
