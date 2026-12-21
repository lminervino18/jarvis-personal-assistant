import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import type { SecretMeta, SecretSlot } from "./secret-slots.js";

const ROUTE_LIMIT = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };

const Body = z.object({
  sessionId: z.string().min(1).max(80),
  messageId: z.number().int().positive(),
  value: z.string().trim().min(8).max(500).regex(/^\S+$/),
});

export type SecretResult = "ok" | "invalid" | "unavailable" | "not_configured";

export interface PendingSecret {
  slot: string;
  meta?: SecretMeta;
}

export interface SecretDeps {
  /** The slot (and any non-secret target metadata) a request in that session still waits for. */
  pending(sessionId: string, messageId: number): PendingSecret | undefined;
  /** Puts the value where its slot says; the value goes nowhere else. */
  apply: Record<SecretSlot, (value: string, meta?: SecretMeta) => Promise<SecretResult>>;
  /** Tells the session it was saved, without the value. */
  answer(sessionId: string, messageId: number, text: string): void;
}

/** `POST /api/build/secret`: the owner pastes a secret a session asked for; it goes to the server, never into the conversation. */
export function registerSecretRoutes(app: FastifyInstance, helpers: RouteHelpers, deps: SecretDeps) {
  app.post("/api/build/secret", ROUTE_LIMIT, async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const body = Body.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "invalid" });
    const req = deps.pending(body.data.sessionId, body.data.messageId);
    const apply = req ? (deps.apply as Record<string, ((value: string, meta?: SecretMeta) => Promise<SecretResult>) | undefined>)[req.slot] : undefined;
    if (!req || !apply) return reply.code(409).send({ error: "not_pending" });
    const result = await apply(body.data.value, req.meta);
    if (result === "not_configured") return reply.code(503).send({ error: result });
    if (result === "invalid") return reply.code(400).send({ error: result });
    if (result === "unavailable") return reply.code(502).send({ error: result });
    deps.answer(body.data.sessionId, body.data.messageId, `Cargué el secreto «${req.slot}» en el servidor. El valor no pasó por la conversación.`);
    return { ok: true };
  });
}
