import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RouteHelpers } from "../app.js";
import { NeonClient } from "./neon/neon-client.js";
import { ProviderError } from "./provider-api.js";
import { R2Client, validR2Account, type R2Account } from "./r2/r2-client.js";
import type { ServiceAccountStore } from "./service-accounts.js";

const ROUTE_LIMIT = { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } };
const NeonBody = z.object({ key: z.string().trim().min(20).max(300).regex(/^\S+$/) });
const R2Body = z.object({ accountId: z.string().trim().refine(validR2Account), token: z.string().trim().min(20).max(300).regex(/^\S+$/) });
const ProviderParams = z.object({ provider: z.enum(["neon", "r2"]) });

export interface ProductProviders {
  neon: NeonClient;
  r2: R2Client;
  /** The organization key of the studio's Neon account, when it is connected. */
  neonKey(): string | undefined;
  /** The studio's Cloudflare account and its key, when they are connected. */
  r2Account(): R2Account | undefined;
  registerRoutes(app: FastifyInstance, helpers: RouteHelpers): void;
}

/**
 * The studio's accounts at Neon and Cloudflare R2, where each customer's product gets a database and a
 * bucket of its own. Their keys are pasted once in Configuración, checked against the provider and kept
 * encrypted; nothing answers them back.
 */
export function createProductProviders(accounts: ServiceAccountStore | undefined, fetchFn: typeof fetch = fetch): ProductProviders {
  const neon = new NeonClient(fetchFn);
  const r2 = new R2Client(fetchFn);
  const state = () => ({
    available: Boolean(accounts),
    neon: accounts?.get("neon")?.account ?? null,
    r2: accounts?.get("r2")?.account ?? null,
  });
  const refused = (error: unknown) => (error instanceof ProviderError && error.reason !== "unavailable" ? { code: 400, error: "invalid_key" } : { code: 502, error: "unavailable" });

  const registerRoutes = (app: FastifyInstance, helpers: RouteHelpers) => {
    app.get("/api/product-providers", async (request, reply) => {
      if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
      return state();
    });

    app.post("/api/product-providers/neon", ROUTE_LIMIT, async (request, reply) => {
      if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
      if (!accounts) return reply.code(503).send({ error: "not_configured" });
      const body = NeonBody.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "invalid_key" });
      try {
        const organization = await neon.organization(body.data.key);
        accounts.connect({ provider: "neon", account: organization, token: body.data.key }, new Date());
        return state();
      } catch (error) {
        const { code, error: reason } = refused(error);
        return reply.code(code).send({ error: reason });
      }
    });

    app.post("/api/product-providers/r2", ROUTE_LIMIT, async (request, reply) => {
      if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
      if (!accounts) return reply.code(503).send({ error: "not_configured" });
      const body = R2Body.safeParse(request.body);
      if (!body.success) return reply.code(400).send({ error: "invalid_key" });
      try {
        await r2.verify(body.data);
        accounts.connect({ provider: "r2", account: body.data.accountId, token: body.data.token }, new Date());
        return state();
      } catch (error) {
        const { code, error: reason } = refused(error);
        return reply.code(code).send({ error: reason });
      }
    });

    app.post("/api/product-providers/:provider/disconnect", ROUTE_LIMIT, async (request, reply) => {
      if (!helpers.requireOwner(request)) return reply.code(401).send({ error: "unauthorized" });
      const params = ProviderParams.safeParse(request.params);
      if (!params.success || !accounts) return reply.code(404).send({ error: "not_found" });
      accounts.disconnect(params.data.provider);
      return state();
    });
  };

  return {
    neon,
    r2,
    neonKey: () => accounts?.token("neon"),
    r2Account: () => {
      const accountId = accounts?.get("r2")?.account;
      const token = accounts?.token("r2");
      return accountId && token ? { accountId, token } : undefined;
    },
    registerRoutes,
  };
}
