import type { FastifyInstance } from "fastify";
import type { RouteHelpers } from "../app.js";
import { AzureSettingsInput } from "./azure-pipelines.js";
import { AzureConnectBody, type AzureLink } from "./azure-link.js";

/** `/api/ios/azure`: whether Azure Pipelines is connected, and the form that connects it without touching the server's files. */
export function registerAzureRoutes(app: FastifyInstance, helpers: RouteHelpers, link: AzureLink) {
  app.get("/api/ios/azure", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    return link.summary();
  });

  app.post("/api/ios/azure", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    const raw = AzureConnectBody.safeParse(request.body);
    const body = raw.success ? AzureSettingsInput.safeParse({ ...raw.data, pat: raw.data.token }) : undefined;
    if (!body?.success) return reply.code(400).send({ error: "invalid" });
    const result = await link.connect(body.data);
    if (result === "not_configured") return reply.code(503).send({ error: result });
    if (result === "invalid_key") return reply.code(400).send({ error: result });
    if (result === "unavailable") return reply.code(502).send({ error: result });
    return link.summary();
  });

  app.post("/api/ios/azure/disconnect", async (request, reply) => {
    if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
    link.disconnect();
    return link.summary();
  });
}
